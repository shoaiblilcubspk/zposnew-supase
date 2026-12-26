/**
 * Hard Refresh → Full Cloud Convergence Guard (AGENTS.md §1.7.2 / §2.10 / §2.12)
 *
 * Verifies the header Hard Refresh no longer drops an incomplete cloud sync before reload:
 *   1. hardRefresh awaits forceSync with a generous timeout (no 600ms cutoff) before reload.
 *   2. forceSync pushes pending bundles, then force-pulls all tables, then hydrates stores.
 *   3. Pull orchestrator serializes pulls so fullResync isn't skipped during a background pull
 *      and re-hydrates Zustand stores after rows are pulled.
 *   4. flushQueue shares an in-flight run so concurrent callers await the same push completion.
 *   5. Header toast reflects whether cloud sync actually completed.
 *
 * Run: npx tsx tests/hardRefreshSync.test.mjs   (or: npm test)
 */

import fs from 'fs';

let passed = 0;
const assert = (cond, msg) => {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  passed++;
  console.log(`  ok - ${msg}`);
};

const read = (p) => fs.readFileSync(p, 'utf8');

const hardRefresh = read('src/lib/utils/hardRefresh.ts');
const dataLayerFlushCheck = () => {
  const src = read('src/data/dataLayer.ts');
  return src.includes('flushLocalDb') && src.includes('store re-hydration after pull');
};
assert(!hardRefresh.includes('setTimeout(resolve, 600)'), 'hardRefresh has no 600ms sync cutoff');
assert(
  hardRefresh.includes('runSyncWithTimeout') && hardRefresh.includes('await runSyncWithTimeout(forceSync)'),
  'hardRefresh awaits cloud sync before reload'
);
assert(
  hardRefresh.indexOf('await runSyncWithTimeout(forceSync)') < hardRefresh.indexOf('window.location.reload()'),
  'cloud sync completes before reload is triggered'
);
assert(
  hardRefresh.includes('await flushLocalDb()') && hardRefresh.includes('await flushDb()'),
  'pending local SQLite writes are flushed to IndexedDB/disk before reload (mobile PWA)'
);
assert(
  hardRefresh.indexOf('await flushLocalDb()') < hardRefresh.indexOf('window.location.reload()'),
  'local mirror flush happens before reload'
);
assert(
  dataLayerFlushCheck(),
  'pull orchestrator flushes local mirror after rows are pulled'
);
assert(
  !hardRefresh.includes('caches.delete') && !hardRefresh.includes('.unregister()'),
  'hardRefresh NEVER wipes CacheStorage or unregisters the offline PWA service worker'
);
assert(
  hardRefresh.includes('isOffline()') && hardRefresh.includes('navigator.onLine === false'),
  'hardRefresh detects offline state explicitly'
);
assert(
  hardRefresh.includes("if (isOffline())") &&
    hardRefresh.indexOf("if (isOffline())") < hardRefresh.indexOf('window.location.reload()'),
  'offline hard refresh returns before reload (never lands on browser ERR_INTERNET_DISCONNECTED page)'
);
assert(
  hardRefresh.includes('requestServiceWorkerUpdate') && hardRefresh.includes('reg.update()'),
  'online hard refresh asks the existing SW for a newer deployment without clearing its cache'
);
const chunkReloadSrc = read('src/lib/pwa/chunkReload.ts');
assert(
  chunkReloadSrc.includes("navigator.onLine === false") &&
    chunkReloadSrc.indexOf('navigator.onLine === false') < chunkReloadSrc.indexOf('window.location.reload()'),
  'stale-chunk reload never navigates while offline'
);
const autoReloadSrc = read('src/lib/pwa/autoReload.ts');
assert(
  autoReloadSrc.includes("navigator.onLine === false") &&
    autoReloadSrc.indexOf('navigator.onLine === false') < autoReloadSrc.indexOf('window.location.reload()'),
  'service-worker controllerchange reload is skipped while offline'
);
const viteConfig = read('vite.config.ts');
assert(
  viteConfig.includes("globPatterns: ['**/*.{js,css,html,wasm}']") &&
    viteConfig.includes("navigateFallback: '/index.html'") &&
    viteConfig.includes("cleanupOutdatedCaches: true"),
  'PWA precaches the full app shell (js/css/html/wasm) with offline navigation fallback'
);

const appCtx = read('src/context/SupabaseAppContext.tsx');
const forceSyncBody = appCtx.slice(appCtx.indexOf('const forceSync'), appCtx.indexOf('return (', appCtx.indexOf('const forceSync')));
assert(
  forceSyncBody.includes('await flushQueue()') &&
    forceSyncBody.includes('await fullResync()') &&
    forceSyncBody.indexOf('await flushQueue()') < forceSyncBody.indexOf('await fullResync()'),
  'forceSync pushes pending bundles then force-pulls cloud tables'
);
assert(
  forceSyncBody.includes('refreshAllStoresFromLocalDb()'),
  'forceSync re-hydrates Zustand stores from the local mirror'
);

const dataLayer = read('src/data/dataLayer.ts');
assert(
  dataLayer.includes('pullChain') && dataLayer.includes('enqueuePull'),
  'pull orchestrator serializes pulls through one promise chain'
);
assert(
  dataLayer.includes('refreshAllStoresFromLocalDb'),
  'pull orchestrator re-hydrates stores when new rows arrive'
);

const syncWorker = read('src/data/syncWorker.ts');
assert(
  syncWorker.includes('inFlightPromise') && !syncWorker.includes('if (inFlight)'),
  'flushQueue shares in-flight promise instead of returning early'
);

const headerActions = read('src/components/layout/HeaderActions.tsx');
assert(
  headerActions.includes("flag === 'ok'") && headerActions.includes('sonner.warning'),
  'hard refresh toast reports cloud sync success vs local-only refresh truthfully'
);

const storeSync = read('src/lib/sync/storeSync.ts');
assert(
  storeSync.includes('purchaseRecordsService') && storeSync.includes('setPurchaseRecords'),
  'store re-hydration includes purchase records'
);

// Global pull-to-refresh (every page) + automatic cloud-session restore before sync
const appContent = read('src/app/AppContent.tsx');
assert(
  appContent.includes('PullToRefresh') && appContent.includes('executeHardRefresh(forceSync)'),
  'AppContent mounts the shared PullToRefresh wired to executeHardRefresh(forceSync)'
);
assert(
  appContent.includes('<PullToRefresh') && appContent.indexOf('<PullToRefresh') < appContent.indexOf('<AppRoutes'),
  'PullToRefresh wraps AppRoutes so every page inherits pull-down hard refresh'
);
const pullToRefresh = read('src/shared/ui/PullToRefresh.tsx');
assert(
  pullToRefresh.includes('Pull down to refresh') && pullToRefresh.includes('Release to refresh & sync') && pullToRefresh.includes('Syncing with cloud'),
  'PullToRefresh exposes the standard neutral refresh states'
);
const uiRules = read('docs/UI_RULES.md');
assert(
  uiRules.includes('PullToRefresh.tsx') && uiRules.includes('EVERY PAGE, ALWAYS'),
  'UI_RULES documents the global pull-to-refresh mandate'
);
assert(
  forceSyncBody.includes('ensureCloudSession()'),
  'forceSync auto-restores the cloud session before push/pull'
);
const cloudAuthSrc = read('src/data/cloudAuth.ts');
assert(
  cloudAuthSrc.includes('ensureCloudSession') && cloudAuthSrc.includes('signInCloudFromLocalHash'),
  'cloudAuth exposes transparent cloud-session restore from the local staff hash'
);

console.log(`\nAll ${passed} assertions passed.`);
