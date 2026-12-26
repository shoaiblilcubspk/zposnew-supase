/**
 * Hard Refresh Utility for All Supported Platforms
 * (macOS DMG, Windows EXE, Linux, Web Browser, Android APK, iOS IPA)
 *
 * Safely clears web caches, unregisters service workers, forces a complete cloud sync
 * (push pending local bundles, then re-pull the cloud mirror) and reloads the native
 * view/browser without touching authoritative SQLite.
 *
 * The sync is awaited to completion (with a generous safety timeout) BEFORE reloading so the
 * reloaded app reads the freshly pulled data from the local mirror — a short timeout left the
 * pull incomplete and devices kept showing stale data after a header refresh.
 */

import { flushLocalDb } from '../../data/localDb';
import { flushDb } from '../db';

const SYNC_TIMEOUT_MS = 30_000;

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
          console.warn('[HardRefresh] cloud sync timed out; reloading with local mirror.');
        }
      } catch (err) {
        console.warn('[HardRefresh] cloud sync failed:', err);
      }
    }

    // 2. Clear CacheStorage (PWA / Webview / Electron caches)
    if (typeof window !== 'undefined' && 'caches' in window) {
      try {
        const cacheKeys = await window.caches.keys();
        await Promise.all(cacheKeys.map((key) => window.caches.delete(key)));
      } catch (err) {
        console.warn('[HardRefresh] CacheStorage clear error:', err);
      }
    }

    // 3. Unregister Service Workers to guarantee zero stale cache
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      try {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map((reg) => reg.unregister()));
      } catch (err) {
        console.warn('[HardRefresh] ServiceWorker unregister error:', err);
      }
    }
  } catch (err) {
    console.error('[HardRefresh] Unexpected error during cleanup:', err);
  } finally {
    // 4. Persist all pending SQLite writes (mobile PWA sql.js is debounced → IndexedDB).
    // Without this the reload can read the pre-sync snapshot and inventory differs again.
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

    // 5. Mark the outcome so the reloaded app shows the truthful toast.
    try {
      sessionStorage.setItem('pos_hard_refresh_toast', syncResult);
    } catch {
      // ignore quota / restricted storage
    }

    // 6. Force native / browser reload across all platforms
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  }
}
