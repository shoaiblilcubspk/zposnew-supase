/**
 * Sync orchestrator — the single entry the app calls at boot to bring cloud-direct sync up.
 *
 *   initDataLayer():
 *     1. init local mirror SQLite
 *     2. bootstrap pull if this device has never synced (fresh install)
 *     3. start the background push worker
 *     4. do an initial pull so the mirror is warm
 *
 * Pull runs on an interval + on reconnect + on window focus/visibility so a second device
 * converges quickly; push is event-driven via the queue worker. Pull status (last success +
 * in-flight) is tracked so the UI can show the TRUTH (not just the push queue).
 *
 * All pulls are serialized through one promise chain: a manual "Force full re-sync" or a
 * hard-refresh pull is never dropped just because a background incremental pull was running.
 * After a pull that changed local rows, in-memory Zustand stores are re-hydrated so other
 * devices' changes appear without a manual reload (AGENTS.md §2.10).
 */

import { initLocalDb, flushLocalDb } from './localDb';
import { repairLegacyQueueIds } from './queueIdRepair';
import { startSyncWorker, flushQueue } from './syncWorker';
import { pullAll, needsBootstrap, forceFullResync } from './pullSync';
import { getSupabase } from './supabaseClient';

const PULL_INTERVAL_MS = 15_000;

let pullTimer: ReturnType<typeof setInterval> | null = null;
let started = false;
let pullQueueDepth = 0;
let pullChain: Promise<unknown> = Promise.resolve();
let lastPullAt: number | null = null;
let lastPullOk = true;
let lastPullError: string | null = null;
let lastStorePushAt = 0;

/** Push pending POS stock changes to the paired e-store (best-effort, server-side worker). */
async function pushStoreOutbox(): Promise<void> {
  const now = Date.now();
  if (now - lastStorePushAt < 30_000) return;
  lastStorePushAt = now;
  try {
    await getSupabase().functions.invoke('store-sync-push', { method: 'POST' });
  } catch {
    /* function not deployed / sync not configured — ignore */
  }
}

export interface InitResult {
  bootstrapped: boolean;
  pulled: Record<string, number>;
}

export interface PullStatus {
  isPulling: boolean;
  lastPullAt: number | null;
  lastPullOk: boolean;
  lastPullError: string | null;
}

export function getPullStatus(): PullStatus {
  return {
    isPulling: pullQueueDepth > 0,
    lastPullAt,
    lastPullOk,
    lastPullError,
  };
}

/** Execute one pull, line up the status flags, and hydrate stores when rows changed. */
async function executePull(
  fn: () => Promise<Record<string, number>>
): Promise<Record<string, number>> {
  try {
    const result = await fn();
    lastPullAt = Date.now();
    lastPullOk = true;
    lastPullError = null;
    const pulledRows = Object.values(result ?? {}).reduce(
      (sum, n) => sum + (Number(n) || 0),
      0
    );
    if (pulledRows > 0) {
      try {
        const { refreshAllStoresFromLocalDb } = await import('../lib/sync/storeSync');
        await refreshAllStoresFromLocalDb();
      } catch (err) {
        console.warn('[dataLayer] store re-hydration after pull failed:', err);
      }
      // Mobile PWA (sql.js/WASM) persists debounced to IndexedDB. Flush the freshly pulled
      // rows immediately so a reload/background kill can never roll the mirror back.
      try {
        await flushLocalDb();
      } catch (err) {
        console.warn('[dataLayer] local mirror flush after pull failed:', err);
      }
    }
    void pushStoreOutbox();
    return result;
  } catch (err) {
    lastPullOk = false;
    lastPullError = err instanceof Error ? err.message : String(err);
    throw err;
  }
}

/** Queue a pull behind any in-flight pull. Rejects on failure (internal callers handle it). */
function enqueuePull(
  fn: () => Promise<Record<string, number>> = pullAll
): Promise<Record<string, number>> {
  pullQueueDepth++;
  const task = pullChain.then(() => executePull(fn)).finally(() => {
    pullQueueDepth--;
  });
  // Keep the chain alive even if this pull rejects so later pulls still run.
  pullChain = task.catch(() => undefined);
  return task;
}

/** Run a pull, serialized and status-tracked; failures are reflected in getPullStatus(). */
async function runPull(
  fn: () => Promise<Record<string, number>> = pullAll
): Promise<void> {
  try {
    await enqueuePull(fn);
  } catch {
    // Status flags already updated by executePull; background callers stay quiet.
  }
}

/** Manual pull (e.g. Cloud Sync "Sync now" / pull-on-focus). */
export async function pullNow(): Promise<void> {
  await runPull();
}

/** Drop cursors and re-pull everything (recovery); unsynced local bundles are preserved. */
export async function fullResync(): Promise<void> {
  await runPull(forceFullResync);
}

export async function initDataLayer(): Promise<InitResult> {
  await initLocalDb();

  // Repair any legacy non-UUID PK bundles parked from older builds before sync starts.
  try {
    const repaired = await repairLegacyQueueIds();
    if (repaired > 0) console.info(`[dataLayer] repaired ${repaired} legacy queued bundle(s)`);
  } catch (err) {
    console.warn('[dataLayer] legacy queue ID repair failed:', err);
  }

  const bootstrapped = await needsBootstrap();
  let pulled: Record<string, number> = {};

  if (bootstrapped) {
    // FRESH device: the local mirror is empty, so we must pull at least once before the UI has
    // anything to show. Time-box it so a slow/half-connected network can't hang first boot forever.
    try {
      const INITIAL_PULL_TIMEOUT_MS = 3500;
      pulled = await Promise.race([
        enqueuePull(pullAll),
        new Promise<Record<string, number>>((_, reject) =>
          setTimeout(() => reject(new Error('initial pull timed out')), INITIAL_PULL_TIMEOUT_MS)
        ),
      ]);
    } catch (e) {
      lastPullOk = false;
      lastPullError = (e as Error).message;
      console.warn('[dataLayer] bootstrap pull incomplete (offline/slow):', lastPullError);
    }
  } else {
    // RETURNING device: the local mirror already has data, so boot must NOT wait on the cloud
    // (local-first — instant reload). Kick the pull off in the background; the interval +
    // 'online'/focus handlers converge as soon as the network is usable.
    void runPull();
  }

  startSyncWorker();
  startPullLoop();
  started = true;

  return { bootstrapped, pulled };
}

function onVisible(): void {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
  void runPull();
}

function startPullLoop(): void {
  if (pullTimer) return;
  pullTimer = setInterval(() => { void runPull(); }, PULL_INTERVAL_MS);

  if (typeof window !== 'undefined') {
    window.addEventListener('online', onReconnect);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
  }
}

function onReconnect(): void {
  // On reconnect: push local changes first, then pull server changes.
  flushQueue().then(() => runPull()).catch(() => {});
}

export function stopDataLayer(): void {
  if (pullTimer) { clearInterval(pullTimer); pullTimer = null; }
  if (typeof window !== 'undefined') {
    window.removeEventListener('online', onReconnect);
    window.removeEventListener('focus', onVisible);
    document.removeEventListener('visibilitychange', onVisible);
  }
  started = false;
}

export function isDataLayerStarted(): boolean {
  return started;
}
