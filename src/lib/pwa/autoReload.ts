/**
 * pwaAutoReload — guarantees a shipped update actually reaches the running client.
 *
 * VitePWA is configured `autoUpdate` + `skipWaiting` + `clientsClaim`, so a new
 * service worker installs and takes control on the next visit. But the ALREADY
 * loaded tab keeps running the OLD bundle until it reloads — which is exactly why
 * a fix that is live in source can still appear "not fixed" on an installed
 * PWA/app (e.g. the lock screen showing the old UI). Per AGENTS.md §2.11 stale
 * shells are prohibited: when a new SW takes control we reload the page ONCE
 * (guarded so it can never loop).
 */
import { tryChunkReload } from './chunkReload';

export function initPwaAutoReload(): void {
  if (typeof window === 'undefined') return;

  // Vite fires `vite:preloadError` when a dynamically-imported chunk fails to preload —
  // the classic "Importing a module script failed" after a deploy rotated the hashed files.
  // Self-heal with one guarded reload (see chunkReload) so the fresh manifest loads.
  window.addEventListener('vite:preloadError', (event) => {
    if (tryChunkReload()) event.preventDefault();
  });

  if (!('serviceWorker' in navigator)) return;

  // Was the page already controlled by a SW at load time? If yes, a later
  // controllerchange means an UPDATE replaced it → reload to pick up new assets.
  // If no (first-ever install), the first controllerchange is just the initial
  // claim — do NOT reload (that would be a pointless refresh on first load).
  const hadControllerAtLoad = Boolean(navigator.serviceWorker.controller);
  let reloading = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || !hadControllerAtLoad) return;
    // If we are offline, the currently loaded app is the authoritative offline shell — never
    // trigger a reload that could land on the browser's ERR_INTERNET_DISCONNECTED page.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    reloading = true;
    window.location.reload();
  });
}
