
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.tsx';
import './index.css';
import { initPwaAutoReload } from './lib/pwa/autoReload';
import { initClickOriginSystem } from './shared/ui/clickOrigin';
// Local-first PWA: a precache service worker (VitePWA autoUpdate) owns the app shell so the app
// opens instantly and works fully offline. Do NOT wipe service workers / CacheStorage here — that
// would destroy the offline shell on every boot. Business data still lives in local SQLite + the
// Supabase sync layer (the SW only caches static assets, never DB data).
// When a NEW service worker takes control (a shipped update), reload once so the running tab
// picks up the new bundle instead of serving stale UI (AGENTS.md §2.11).
initPwaAutoReload();
initClickOriginSystem();

// Strict rule: every runtime error must be recorded in console (never swallowed silently).
if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    console.error('[global-error]', event.error || event.message, event.filename || '', event.lineno || '');
  });
  window.addEventListener('unhandledrejection', (event) => {
    console.error('[unhandled-rejection]', event.reason);
  });
}

createRoot(document.getElementById('root')!).render(
  <BrowserRouter future={{ v7_relativeSplatPath: true, v7_startTransition: true }}>
    <App />
  </BrowserRouter>
);
