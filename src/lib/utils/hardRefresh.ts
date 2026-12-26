/**
 * Hard Refresh Utility for All Supported Platforms
 * (macOS DMG, Windows EXE, Linux, Web Browser, Android APK, iOS IPA)
 *
 * Pushes pending bundles, force-pulls the cloud mirror, re-hydrates stores, flushes local
 * SQLite, then reloads the web shell — while NEVER destroying the offline PWA shell.
 *
 * OFFLINE SAFETY (AGENTS.md §2.4 — offline POS must never crash):
 * - The precache Service Worker + CacheStorage are NEVER cleared/unregistered here. They are
 *   the offline app shell; wiping them turned the next navigation/reload into the browser's
 *   "ERR_INTERNET_DISCONNECTED" offline page.
 * - When the device is offline, this never triggers a page navigation/reload; it refreshes the
 *   in-memory stores from local SQLite + flushes and shows a neutral local-only toast. The user
 *   stays inside the working POS.
 * - When online, it only asks the existing Service Worker to check for a new deployment
 *   (`registration.update()`), keeping the cache so going offline afterwards still works.
 */

import { flushLocalDb } from '../../data/localDb';
import { flushDb } from '../db';
import { sonner } from '../sonner';

const SYNC_TIMEOUT_MS = 30_000;

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

async function runSyncWithTimeout(forceSync: () => Promise<void>): Promise<'ok' | 'timeout'> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), SYNC_TIMEOUT_MS);
    });
    const result = await Promise.race([
      forceSync().then(() => 'ok' as const),
      timeout,
    ]);
    return result;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Ask the PWA service worker to check for a new deployment without touching its precache.
 * Bounded so a slow/hanging network can never block the refresh flow.
 */
async function requestServiceWorkerUpdate(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  if (isOffline()) return;
  try {
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ]);
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(
      registrations.map((reg) => reg.update().catch(() => undefined))
    );
  } catch {
    // Update check is best-effort; existing cached shell stays active.
  }
}

export async function executeHardRefresh(forceSync?: () => Promise<void>): Promise<void> {
  let syncResult: 'ok' | 'local' = 'local';
  try {
    // 1. Force push + complete cloud resync before reloading (no premature 600ms cutoff).
    if (forceSync) {
      try {
        const result = await runSyncWithTimeout(forceSync);
        if (result === 'ok') {
          syncResult = 'ok';
        } else {
          console.warn('[HardRefresh] cloud sync timed out; refreshing with local mirror.');
        }
      } catch (err) {
        console.warn('[HardRefresh] cloud sync skipped:', err);
      }
    }
  } catch (err) {
    console.error('[HardRefresh] Unexpected error during sync:', err);
  }

  // 2. Persist all pending SQLite writes (mobile PWA sql.js is debounced → IndexedDB).
  //    Without this the reload can read the pre-sync snapshot and inventory differs again.
  try {
    await flushLocalDb();
  } catch (err) {
    console.warn('[HardRefresh] local mirror flush error:', err);
  }
  try {
    await flushDb();
  } catch (err) {
    console.warn('[HardRefresh] legacy DB flush error:', err);
  }

  // 3. OFFLINE: never reload/navigate (would hit the browser's offline error page if anything
  //    is not intercepted). Stores were already re-hydrated from local SQLite by forceSync's
  //    offline error path; show truthful feedback and keep the POS running.
  if (isOffline()) {
    sonner.warning('Offline — refreshed from local data. Cloud sync resumes when online.');
    return;
  }

  // 4. ONLINE: keep Service Worker + CacheStorage intact (offline shell for later!). Only ask
  //    the SW to check for a newer deployment, then reload.
  await requestServiceWorkerUpdate();

  // 5. Mark the outcome so the reloaded app shows the truthful toast.
  try {
    sessionStorage.setItem('pos_hard_refresh_toast', syncResult);
  } catch {
    // ignore quota / restricted storage
  }

  // 6. Reload the web shell across all platforms.
  if (typeof window !== 'undefined') {
    window.location.reload();
  }
}
