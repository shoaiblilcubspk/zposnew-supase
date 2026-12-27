/**
 * Background sync worker — pushes the local sync_queue to Supabase (device → server).
 *
 * - Runs on an interval and on reconnect (online event) and at app boot.
 * - Atomic bundles (§1.5.4): each bundle is pushed as ONE `apply_bundle` RPC that runs in a
 *   single Postgres transaction and is idempotent on bundle_operations.operation_id — a replay
 *   returns the original result, never a duplicate or partial write.
 * - On success -> mark 'synced'. On a RETRYABLE error (network / 5xx / transient SQLSTATE) ->
 *   mark 'error' + exponential backoff; the SAME bundle (same operation_id) is retried on the
 *   next tick, never split. On a PERMANENT error (400 / constraint / bad payload) -> mark
 *   'failed' and surface it in Settings → Cloud Sync. No partial cloud rows are left behind.
 * - Uses the ANON client + authenticated session only (Rule 6). No service-role key here.
 */

import { getSupabase } from './supabaseClient';
import { hasCloudSession, ensureCloudSession } from './cloudAuth';
import {
  getPending, markSynced, markError, markFailed, pruneSynced, countPending,
  requeueRecoverable, isDuplicateKeyError, MAX_RECOVERABLE_RETRIES, type SyncQueueRow,
} from './syncQueue';
import { runExclusiveTransaction } from './localDb';
import { repairLegacyQueueIds } from './queueIdRepair';

/** One server-assigned renumber (see apply_bundle sequence-renumber, migration 0025). */
export interface RenumberEntry {
  table: string;
  id: string;
  column: string;
  old: string;
  new: string;
}

/**
 * Apply server-authoritative sequence renumbering to the local mirror. When two offline
 * devices picked the same optimistic number (e.g. invoice INV-1016), apply_bundle re-allocates
 * a free number server-side and returns it here; we silently patch the local row so this device
 * converges — no duplicate, no error, no data loss (AGENTS.md §1.7 cross-device safety).
 */
async function applyRenumbers(renumbered: RenumberEntry[]): Promise<void> {
  const valid = (renumbered || []).filter(r => r && r.table && r.id && r.column && typeof r.new === 'string');
  if (valid.length === 0) return;

  await runExclusiveTransaction(async (tx) => {
    for (const r of valid) {
      // table/column come from the server registry (not user input); id/new are bound params.
      await tx.execute(`UPDATE ${r.table} SET ${r.column} = ? WHERE id = ?`, [r.new, r.id]);
    }
  });

  // Zero-refresh reactivity (§2.10): let stores/receipts patch the in-memory record.
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('sequence-renumbered', { detail: valid }));
    window.dispatchEvent(new CustomEvent('sales-updated'));
  }
}

const BASE_INTERVAL_MS = 5_000;
const MAX_BACKOFF_MS = 5 * 60_000;

let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
let inFlightPromise: Promise<FlushResult> | null = null;

export interface FlushResult {
  synced: number;
  failed: number;
  permanent: number;
}

/** A push error we could not resolve; `permanent` decides retry vs. park-as-failed. */
class SyncError extends Error {
  permanent: boolean;
  constructor(message: string, permanent: boolean) {
    super(message);
    this.name = 'SyncError';
    this.permanent = permanent;
  }
}

/**
 * Classify a Supabase/PostgREST error. Permanent errors never succeed on retry (constraint
 * violations, bad payload, undefined function/column). Transient ones (no code = network,
 * or SQLSTATE classes 08/40/53/57/58) are worth retrying with backoff.
 *
 * EXCEPTION — duplicate-key / auto-number collisions (SQLSTATE 23505): these are treated as
 * RETRYABLE, not permanent (AGENTS.md §1.7.7). The server `apply_bundle` renumbers a registered
 * sequence column on collision, so re-pushing the SAME bundle (same operation_id) now succeeds
 * with a fresh number — no user action, no permanent Failed. A retry cap in flushQueue stops a
 * genuine, non-sequence duplicate from looping forever.
 */
function toSyncError(err: unknown): SyncError {
  const e = err as { message?: string; code?: string; status?: number } | null;
  const message = e?.message ?? String(err);
  const code = typeof e?.code === 'string' ? e.code : '';
  const status = Number(e?.status ?? 0);
  // Auth/session failures (expired JWT, revoked grant, RLS/privilege denial) are NEVER parked
  // as permanent: the local bundle stays queued with the same operation_id and drains once a
  // cloud session is restored (zero offline data loss; strict-RLS migration safety).
  if (
    status === 401 || status === 403 ||
    code === 'PGRST301' || code === 'PGRST302' || code === '42501' ||
    /jwt|permission denied|not authorized|invalid api key|unauthorized|auth session/i.test(message)
  ) {
    return new SyncError(message, false);
  }
  // Auto-number collision -> recoverable via server-side renumber on the next push.
  if (code === '23505' || isDuplicateKeyError(message)) return new SyncError(message, false);
  if (!code) return new SyncError(message, false); // no SQLSTATE -> treat as network/transient
  const cls = code.slice(0, 2);
  const retryableClasses = ['08', '40', '53', '57', '58'];
  return new SyncError(message, !retryableClasses.includes(cls));
}

function backoffFor(retryCount: number): number {
  return Math.min(BASE_INTERVAL_MS * 2 ** retryCount, MAX_BACKOFF_MS);
}

function isOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}

async function pushRow(row: SyncQueueRow): Promise<{ renumbered?: RenumberEntry[] } | void> {
  const supabase = getSupabase();
  const payload = JSON.parse(row.payload) as Record<string, any>;

  if (row.operation_type === 'rpc') {
    const { error } = await supabase.rpc(payload.fn as string, payload.args ?? {});
    if (error) throw toSyncError(error);
    return;
  }

  // Atomic bundle (§1.5.4): push the WHOLE bundle as ONE idempotent Postgres transaction.
  // apply_bundle applies every row or none, and a replay (same operation_id) returns the
  // original stored result — so a retry can never duplicate or half-write.
  if (row.operation_type === 'bundle') {
    const { data, error } = await supabase.rpc('apply_bundle', {
      p_operation_id: row.operation_id,
      p_action: (payload.action as string) ?? row.table_name,
      p_rows: payload.rows ?? [],
    });
    if (error) throw toSyncError(error);
    const renumbered = (data && (data as any).renumbered) as RenumberEntry[] | undefined;
    return { renumbered: Array.isArray(renumbered) ? renumbered : undefined };
  }

  // Legacy per-row entries enqueued before the bundle write path shipped. Route them through
  // apply_bundle too so strict RLS keeps ONE server write path and old queues still drain.
  if (row.operation_type === 'delete') {
    const nowIso = new Date().toISOString();
    const tombstones = [{ deleted_at: nowIso }, { active: 0 }, { is_active: 0 }];
    let lastError: unknown = null;
    for (const tombstone of tombstones) {
      const { error } = await supabase.rpc('apply_bundle', {
        p_operation_id: row.operation_id,
        p_action: `delete_${row.table_name}`,
        p_rows: [{ table: row.table_name, op: 'update', payload: { id: payload.id, ...tombstone } }],
      });
      if (!error) return;
      lastError = error;
      // 42703 = column does not exist on this table -> try the next tombstone flag.
      if ((error as any).code !== '42703') break;
    }
    throw toSyncError(lastError);
  }

  const { data, error } = await supabase.rpc('apply_bundle', {
    p_operation_id: row.operation_id,
    p_action: `${row.operation_type}_${row.table_name}`,
    p_rows: [{
      table: row.table_name,
      op: row.operation_type === 'insert' ? 'insert' : 'update',
      payload,
    }],
  });
  if (error) throw toSyncError(error);
  const renumbered = (data && (data as any).renumbered) as RenumberEntry[] | undefined;
  return { renumbered: Array.isArray(renumbered) ? renumbered : undefined };
}

/**
 * Drain as many pending rows as possible right now. Safe to call repeatedly.
 * Concurrent callers (background tick + manual/hard refresh) share the SAME in-flight run
 * and await its completion, so a pull that follows a flush always sees the pushed changes.
 */
export function flushQueue(): Promise<FlushResult> {
  if (inFlightPromise) return inFlightPromise;
  if (!isOnline()) return Promise.resolve({ synced: 0, failed: 0, permanent: 0 });

  inFlightPromise = runFlush().finally(() => {
    inFlightPromise = null;
  });
  return inFlightPromise;
}

async function runFlush(): Promise<FlushResult> {
  let synced = 0;
  let failed = 0;
  let permanent = 0;

  // Self-heal legacy non-UUID PK bundles (`sup_pay_...` supplier payments) before draining
  // the queue — rewrites local row IDs + payloads atomically so they no longer park as 400s.
  try {
    await repairLegacyQueueIds();
  } catch (err) {
    console.warn('[syncWorker] legacy queue ID repair failed:', err);
  }

  // Strict RLS: without a Supabase Auth session nothing can be pushed. Keep every bundle
  // untouched (pending) instead of burning retries — sync resumes as soon as a session exists.
  if (!(await hasCloudSession()) && !(await ensureCloudSession())) {
    return { synced: 0, failed: 0, permanent: 0 };
  }

  // Self-heal: re-arm any bundle parked as `failed` only because of an auto-number
  // collision (§1.7.7). The server now renumbers on the next push, so these drain with
  // zero user action (no manual Retry/Discard). Bounded by MAX_RECOVERABLE_RETRIES.
  await requeueRecoverable();

  const pending = await getPending();
  for (const row of pending) {
    // Respect per-row backoff window based on retry_count.
    const dueAt = new Date(row.updated_at).getTime() + backoffFor(row.retry_count);
    if (row.status === 'error' && Date.now() < dueAt) continue;

    try {
      const res = await pushRow(row);
      await markSynced(row.operation_id);
      if (res && res.renumbered && res.renumbered.length > 0) {
        await applyRenumbers(res.renumbered);
      }
      synced++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isRecoverableDupe = isDuplicateKeyError(msg);
      if (err instanceof SyncError && err.permanent) {
        // Whole bundle rolled back server-side; park it for the user, never retry blindly.
        await markFailed(row.operation_id, msg);
        permanent++;
      } else if (isRecoverableDupe && row.retry_count + 1 >= MAX_RECOVERABLE_RETRIES) {
        // A duplicate-key that the server could not auto-renumber (e.g. a genuine, non-sequence
        // conflict) has exhausted its auto-recovery budget — park it for manual review.
        await markFailed(row.operation_id, msg);
        permanent++;
      } else {
        await markError(row.operation_id, msg);
        failed++;
      }
    }
  }
  if (synced > 0) await pruneSynced();

  return { synced, failed, permanent };
}

async function tick(): Promise<void> {
  if (!running) return;
  await flushQueue().catch((e) => console.error('[syncWorker] tick error', e));
  if (running) {
    timer = setTimeout(tick, BASE_INTERVAL_MS);
  }
}

/** Start the background worker. Idempotent. */
export function startSyncWorker(): void {
  if (running) return;
  running = true;

  if (typeof window !== 'undefined') {
    window.addEventListener('online', onReconnect);
  }
  // Kick immediately (drains any leftover pending rows from a prior session).
  tick();
}

export function stopSyncWorker(): void {
  running = false;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('online', onReconnect);
  }
}

function onReconnect(): void {
  flushQueue().catch(() => {});
}

export { countPending };
