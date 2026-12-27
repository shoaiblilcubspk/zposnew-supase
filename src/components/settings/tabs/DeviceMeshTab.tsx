/**
 * Cloud Sync settings tab — the live sync queue viewer (AGENTS.md §1.5.4).
 * Shows EVERY not-yet-synced action by name with its real status (queued / retrying / failed),
 * time, and error. Failed bundles get a Retry button. Data comes straight from the local
 * sync_queue — never faked. Successful pushes leave the queue (pruned), so a short/empty list
 * means everything is synced.
 */
import React from 'react';
import { StoreSyncConnection } from './StoreSyncConnection';
import {
  countPending, countFailed, getActiveQueue, retryFailed, discardFailed, flushQueue,
  getPullStatus, pullNow, fullResync, isSupabaseConfigured, hasCloudSession, signInCloud,
  type SyncQueueRow,
} from '../../../data';
import { useUsersStore } from '../../../stores';

const ACTION_LABELS: Record<string, string> = {
  create_sale: 'Sale created',
  void_sale: 'Sale voided',
  refund_sale: 'Sale refunded',
  edit_sale: 'Sale edited',
  add_payment: 'Customer payment',
  customer_refund: 'Customer refund',
  create_product: 'Product created',
  update_product: 'Product updated',
  stock_adjust: 'Stock adjusted',
  create_bundle_deal: 'Deal created',
  update_bundle_deal: 'Deal updated',
  supplier_bill: 'Supplier bill',
  supplier_payment: 'Supplier payment',
  delete_purchase_record: 'Purchase deleted',
  delete_expense: 'Expense deleted',
};

function labelFor(row: SyncQueueRow): string {
  let action = row.table_name;
  try {
    const p = JSON.parse(row.payload) as { action?: string };
    if (p.action) action = p.action;
  } catch { /* keep fallback */ }
  if (ACTION_LABELS[action]) return ACTION_LABELS[action];
  // Generic single-op fallbacks: insert_categories -> "Categories added", etc.
  const m = /^(insert|update|soft_delete)_(.+)$/.exec(action);
  if (m) {
    const verb = m[1] === 'insert' ? 'added' : m[1] === 'update' ? 'updated' : 'removed';
    return `${m[2].replace(/_/g, ' ')} ${verb}`;
  }
  return action;
}

function timeAgo(iso: string): string {
  const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const STATUS_UI: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Queued', cls: 'text-amber-600 dark:text-amber-400' },
  error: { label: 'Retrying', cls: 'text-amber-600 dark:text-amber-400' },
  failed: { label: 'Failed', cls: 'text-red-600 dark:text-red-400' },
};

export function DeviceMeshTab() {
  const currentUser = useUsersStore((s) => s.currentUser);
  const [pending, setPending] = React.useState(0);
  const [failed, setFailed] = React.useState(0);
  const [items, setItems] = React.useState<SyncQueueRow[]>([]);
  const [online, setOnline] = React.useState<boolean>(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [busy, setBusy] = React.useState(false);
  const [pull, setPull] = React.useState(getPullStatus());
  const [cloudAuthed, setCloudAuthed] = React.useState(true);
  const [cloudPassword, setCloudPassword] = React.useState('');
  const [cloudAuthBusy, setCloudAuthBusy] = React.useState(false);
  const [cloudAuthMsg, setCloudAuthMsg] = React.useState<string | null>(null);

  const refresh = React.useCallback(async () => {
    const [p, f, list, authed] = await Promise.all([
      countPending(), countFailed(), getActiveQueue(), hasCloudSession(),
    ]);
    setPending(p); setFailed(f); setItems(list); setCloudAuthed(authed);
    setPull(getPullStatus());
    setOnline(typeof navigator === 'undefined' ? true : navigator.onLine);
  }, []);

  React.useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 3000);
    const on = () => void refresh();
    if (typeof window !== 'undefined') { window.addEventListener('online', on); window.addEventListener('offline', on); }
    return () => {
      clearInterval(id);
      if (typeof window !== 'undefined') { window.removeEventListener('online', on); window.removeEventListener('offline', on); }
    };
  }, [refresh]);

  const syncNow = async () => {
    setBusy(true);
    try { await flushQueue(); await pullNow(); await refresh(); } finally { setBusy(false); }
  };
  const doFullResync = async () => {
    setBusy(true);
    try { await fullResync(); await refresh(); } finally { setBusy(false); }
  };
  const retry = async (operationId: string) => {
    await retryFailed(operationId); await flushQueue(); await refresh();
  };
  const discard = async (operationId: string) => {
    await discardFailed(operationId); await refresh();
  };
  const connectCloudSession = async (e: React.FormEvent) => {
    e.preventDefault();
    const loginId = currentUser?.username || currentUser?.email || currentUser?.id || '';
    if (!loginId || !cloudPassword) return;
    setCloudAuthBusy(true);
    setCloudAuthMsg(null);
    try {
      const res = await signInCloud(loginId, cloudPassword);
      if (!res.ok) {
        setCloudAuthMsg(res.message);
        return;
      }
      setCloudPassword('');
      await flushQueue().catch(() => {});
      await pullNow().catch(() => {});
      await refresh();
    } finally {
      setCloudAuthBusy(false);
    }
  };

  const configured = isSupabaseConfigured();
  const lastPull = pull.lastPullAt
    ? `${Math.max(0, Math.floor((Date.now() - pull.lastPullAt) / 1000))}s ago`
    : 'never';

  return (
    <div className="p-4 text-neutral-800 dark:text-neutral-200">
      {!configured && (
        <div className="mb-3 rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-600 dark:text-red-400">
          Supabase is not configured in this build (<code className="font-mono">VITE_SUPABASE_URL</code> / <code className="font-mono">VITE_SUPABASE_ANON_KEY</code> missing). Add them in hosting Environment Variables and redeploy.
        </div>
      )}
      {configured && !cloudAuthed && (
        <form
          onSubmit={(e) => void connectCloudSession(e)}
          className="mb-3 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            Cloud sign-in required for push/pull{currentUser?.username ? ` (${currentUser.username})` : ''}. Local POS &amp; queue stay active.
            {cloudAuthMsg ? ` — ${cloudAuthMsg}` : ''}
          </span>
          <div className="flex items-center gap-1.5">
            <input
              type="password"
              value={cloudPassword}
              onChange={(e) => setCloudPassword(e.target.value)}
              placeholder="Password"
              className="h-7 w-32 rounded border border-white/[0.12] bg-black/20 px-2 text-[12px] text-white outline-none"
            />
            <button
              type="submit"
              disabled={cloudAuthBusy || !cloudPassword}
              className="rounded border border-white/[0.12] px-2.5 py-1 text-[12px] hover:bg-white/[0.06] disabled:opacity-50"
            >
              {cloudAuthBusy ? 'Signing in…' : 'Sign in cloud'}
            </button>
          </div>
        </form>
      )}

      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[15px] font-semibold tracking-tight">Cloud Sync</h3>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={syncNow}
            disabled={busy}
            className="rounded border border-white/[0.08] px-2.5 py-1 text-[12px] hover:bg-white/[0.04] disabled:opacity-50"
          >
            {busy ? 'Syncing…' : 'Sync now'}
          </button>
          <button
            type="button"
            onClick={doFullResync}
            disabled={busy}
            className="rounded border border-white/[0.08] px-2.5 py-1 text-[12px] text-neutral-500 hover:bg-white/[0.04] disabled:opacity-50"
            title="Drop pull cursors and re-pull everything from the cloud (unsynced local changes are kept)"
          >
            Force full re-sync
          </button>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-neutral-500 dark:text-neutral-400">
        <span className="inline-flex items-center gap-1.5">
          <span className={`w-1.5 h-1.5 rounded-full ${!configured ? 'bg-red-500' : online ? 'bg-emerald-500' : 'bg-neutral-400'}`} />
          {!configured ? 'Not configured' : online ? 'Online — auto-syncing' : 'Offline — queued, will auto-sync when back online'}
        </span>
        <span>Queued: <span className="text-neutral-700 dark:text-neutral-200">{pending}</span></span>
        <span>Failed: <span className={failed ? 'text-red-500' : 'text-neutral-700 dark:text-neutral-200'}>{failed}</span></span>
        <span>
          Last pull: <span className={pull.lastPullOk ? 'text-neutral-700 dark:text-neutral-200' : 'text-red-500'}>
            {pull.isPulling ? 'pulling…' : lastPull}{!pull.lastPullOk && ' (failed)'}
          </span>
        </span>
      </div>

      {!pull.lastPullOk && pull.lastPullError && (
        <div className="mt-1.5 text-[11px] text-red-500 font-mono truncate" title={pull.lastPullError}>
          Pull error: {pull.lastPullError}
        </div>
      )}

      <p className="mt-2 max-w-prose text-[12px] text-neutral-500">
        Every change is queued locally and pushed to Supabase automatically when online. This list
        shows actions not yet synced; a synced action leaves the queue. Nothing is faked.
      </p>

      <div className="mt-3 rounded border border-white/[0.08] divide-y divide-white/[0.06]">
        {items.length === 0 ? (
          <div className="p-4 text-[13px] text-neutral-500">All changes synced — the queue is empty.</div>
        ) : (
          items.map((row) => {
            const s = STATUS_UI[row.status] ?? { label: row.status, cls: 'text-neutral-500' };
            return (
              <div key={row.operation_id} className="flex items-start justify-between gap-3 p-2.5">
                <div className="min-w-0">
                  <div className="text-[13px] text-neutral-800 dark:text-neutral-100">{labelFor(row)}</div>
                  <div className="text-[11px] text-neutral-500">
                    <span className={s.cls}>{s.label}</span>
                    {row.retry_count > 0 && <span> · {row.retry_count} tr{row.retry_count === 1 ? 'y' : 'ies'}</span>}
                    <span> · {timeAgo(row.created_at)}</span>
                  </div>
                  {row.status === 'failed' && row.last_error && (
                    <div className="truncate text-[11px] text-red-500" title={row.last_error}>{row.last_error}</div>
                  )}
                </div>
                {row.status === 'failed' && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void retry(row.operation_id)}
                      className="rounded border border-white/[0.08] px-2 py-0.5 text-[11px] hover:bg-white/[0.04]"
                    >
                      Retry
                    </button>
                    <button
                      type="button"
                      onClick={() => void discard(row.operation_id)}
                      className="rounded border border-white/[0.08] px-2 py-0.5 text-[11px] text-red-500 hover:bg-red-500/10"
                      title="Remove this failed change from the queue"
                    >
                      Discard
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <StoreSyncConnection />
    </div>
  );
}
