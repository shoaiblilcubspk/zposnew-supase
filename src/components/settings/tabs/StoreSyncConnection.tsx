import React, { useEffect, useState } from 'react';
import { getSupabase } from '../../../data';

interface SyncConfig {
  estore_url: string | null;
  estore_secret: string | null;
  pos_sync_secret: string | null;
  enabled: boolean;
}

function randomSecret(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Settings-based pairing with the e-store.
 * POS exposes its Edge Function URL + secret (copy into e-store Settings),
 * and accepts the e-store URL + secret (copied from e-store Settings).
 * Secrets stay server-side in channel_sync_config (RPC only), never in local synced tables.
 */
export function StoreSyncConnection() {
  const [estoreUrl, setEstoreUrl] = useState('');
  const [estoreSecret, setEstoreSecret] = useState('');
  const [posSecret, setPosSecret] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [health, setHealth] = useState<Record<string, unknown> | null>(null);
  const [healthBusy, setHealthBusy] = useState(false);
  const [healthMsg, setHealthMsg] = useState<string | null>(null);

  const loadHealth = async () => {
    setHealthBusy(true);
    try {
      const { data, error } = await getSupabase().rpc('channel_sync_health_staff');
      if (error) throw error;
      setHealth((data as Record<string, unknown>) || null);
    } catch (e) {
      setHealthMsg(e instanceof Error ? e.message : 'Health fetch failed');
    } finally { setHealthBusy(false); }
  };

  const replayOutbox = async () => {
    setHealthBusy(true); setHealthMsg(null);
    try {
      const { data, error } = await getSupabase().rpc('channel_sync_outbox_replay_staff', { p_id: null });
      if (error) throw error;
      setHealthMsg(`Replayed ${String((data as { replayed?: number } | null)?.replayed ?? 0)} failed events`);
      await loadHealth();
    } catch (e) {
      setHealthMsg(e instanceof Error ? e.message : 'Replay failed');
    } finally { setHealthBusy(false); }
  };

  const runPush = async () => {
    setHealthBusy(true); setHealthMsg(null);
    try {
      const { error } = await getSupabase().functions.invoke('store-sync-push', { method: 'POST' });
      if (error) throw error;
      setHealthMsg('Push worker ran');
      await loadHealth();
    } catch (e) {
      setHealthMsg(e instanceof Error ? e.message : 'Push failed');
    } finally { setHealthBusy(false); }
  };

  useEffect(() => { void loadHealth(); }, []);

  const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined) || '';
  const posSyncUrl = supabaseUrl ? `${supabaseUrl.replace(/\/$/, '')}/functions/v1/store-sync` : '';

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { data, error } = await getSupabase().rpc('get_channel_sync_config');
        if (error) throw error;
        const cfg = (Array.isArray(data) ? data[0] : data) as Partial<SyncConfig> | null;
        if (!active) return;
        setEstoreUrl(cfg?.estore_url || '');
        setEstoreSecret(cfg?.estore_secret || '');
        setPosSecret(cfg?.pos_sync_secret || '');
        setEnabled(Boolean(cfg?.enabled));
      } catch (err) {
        if (active) {
          setMessage({
            type: 'error',
            text: err instanceof Error ? err.message : 'Could not load store sync config',
          });
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);

  const copy = async (label: string, value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      setMessage({ type: 'error', text: 'Copy failed — select and copy manually.' });
    }
  };

  const persist = async (overrides: Partial<SyncConfig> = {}) => {
    setBusy(true);
    setMessage(null);
    try {
      const { data, error } = await getSupabase().rpc('set_channel_sync_config', {
        p_estore_url: (overrides.estore_url ?? estoreUrl).trim(),
        p_estore_secret: (overrides.estore_secret ?? estoreSecret).trim(),
        p_pos_sync_secret: (overrides.pos_sync_secret ?? posSecret).trim(),
        p_enabled: overrides.enabled ?? enabled,
      });
      if (error) throw error;
      const cfg = (Array.isArray(data) ? data[0] : data) as Partial<SyncConfig> | null;
      if (cfg) {
        setEstoreUrl(cfg.estore_url || '');
        setEstoreSecret(cfg.estore_secret || '');
        setPosSecret(cfg.pos_sync_secret || '');
        setEnabled(Boolean(cfg.enabled));
      }
      setMessage({ type: 'ok', text: 'Store sync settings saved.' });
    } catch (err) {
      setEnabled(enabled);
      setMessage({
        type: 'error',
        text: err instanceof Error
          ? `${err.message} (cloud sign-in required for settings)` 
          : 'Save failed',
      });
    } finally {
      setBusy(false);
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    await persist();
  };

  const onToggleEnabled = (checked: boolean) => {
    if (busy || loading) return;
    setEnabled(checked);
    void persist({ enabled: checked });
  };

  return (
    <form onSubmit={save} className="mt-5 rounded-lg border border-white/[0.08] p-3.5 text-[12px]">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-[14px] font-semibold tracking-tight">Store Inventory Sync</h3>
        <label className="flex cursor-pointer items-center gap-1.5 text-[12px]">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => onToggleEnabled(e.target.checked)}
            disabled={loading || busy}
            className="cursor-pointer"
          />
          Enabled
        </label>
      </div>

      <div className="mb-3 rounded border border-white/[0.06] bg-white/[0.02] p-2.5 text-[11px] leading-relaxed">
        <div className="mb-1 font-semibold">Guide — kya kahan se copy karke kahan paste karna hai</div>
        <div>1) Neeche section 1 se <b>POS Sync URL</b> aur <b>POS Sync Secret</b> copy karein → e-store Admin → Shop Settings → POS Inventory Sync ke section 1 mein paste karein.</div>
        <div>2) e-store Shop Settings ke section 2 se <b>Store Sync URL</b> aur <b>Store Sync Secret</b> copy karein → neeche section 2 mein paste karein.</div>
        <div>3) Dono jagah <b>Enabled</b> ON karke Save karein.</div>
      </div>

      <div className="mb-3 rounded border border-white/[0.06] p-2.5">
        <div className="mb-1.5 font-medium">1. Copy POS connection into e-store → Shop Settings → POS Inventory Sync</div>
        <div className="mb-1.5 flex items-center gap-1.5">
          <input
            readOnly
            value={posSyncUrl}
            placeholder="VITE_SUPABASE_URL missing"
            className="h-7 flex-1 rounded border border-white/[0.12] bg-black/20 px-2 text-[11px] outline-none"
          />
          <button
            type="button"
            onClick={() => void copy('pos-url', posSyncUrl)}
            className="click-respond cursor-pointer rounded border border-white/[0.12] px-2 py-1 text-[11px] hover:bg-white/[0.06]"
          >
            {copied === 'pos-url' ? 'Copied' : 'Copy'}
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            value={posSecret}
            onChange={(e) => setPosSecret(e.target.value)}
            placeholder="POS sync secret (generate)"
            className="h-7 flex-1 rounded border border-white/[0.12] bg-black/20 px-2 font-mono text-[11px] outline-none"
          />
          <button
            type="button"
            onClick={() => setPosSecret(randomSecret())}
            className="click-respond cursor-pointer rounded border border-white/[0.12] px-2 py-1 text-[11px] hover:bg-white/[0.06]"
          >
            Generate
          </button>
          <button
            type="button"
            onClick={() => void copy('pos-secret', posSecret)}
            className="click-respond cursor-pointer rounded border border-white/[0.12] px-2 py-1 text-[11px] hover:bg-white/[0.06]"
          >
            {copied === 'pos-secret' ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>

      <div className="mb-2 rounded border border-white/[0.06] p-2.5">
        <div className="mb-1.5 font-medium">2. Paste e-store connection (copied from e-store Shop Settings)</div>
        <input
          value={estoreUrl}
          onChange={(e) => setEstoreUrl(e.target.value)}
          placeholder="https://store-domain.com/api/sync/pos-stock"
          className="mb-1.5 h-7 w-full rounded border border-white/[0.12] bg-black/20 px-2 text-[11px] outline-none"
        />
        <input
          value={estoreSecret}
          onChange={(e) => setEstoreSecret(e.target.value)}
          placeholder="Store sync secret"
          className="h-7 w-full rounded border border-white/[0.12] bg-black/20 px-2 font-mono text-[11px] outline-none"
        />
      </div>

      <div className="mb-2 rounded border border-white/[0.06] p-2.5">
        <div className="mb-1.5 flex items-center justify-between font-medium">
          <span>Sync health</span>
          <div className="flex gap-1.5">
            <button type="button" onClick={() => void loadHealth()} disabled={healthBusy}
              className="click-respond cursor-pointer rounded border border-white/[0.12] px-2 py-1 text-[11px] hover:bg-white/[0.06] disabled:opacity-50">
              {healthBusy ? '…' : 'Refresh'}
            </button>
            <button type="button" onClick={() => void runPush()} disabled={healthBusy}
              className="click-respond cursor-pointer rounded border border-white/[0.12] px-2 py-1 text-[11px] hover:bg-white/[0.06] disabled:opacity-50">
              Run sync now
            </button>
            <button type="button" onClick={() => void replayOutbox()} disabled={healthBusy}
              className="click-respond cursor-pointer rounded border border-white/[0.12] px-2 py-1 text-[11px] hover:bg-white/[0.06] disabled:opacity-50">
              Replay failed
            </button>
          </div>
        </div>
        {health && (
          <div className="grid grid-cols-2 gap-1 text-[11px] text-neutral-600 dark:text-neutral-300">
            <div>Pending: <b>{String(health.outbox_pending ?? 0)}</b></div>
            <div>Failed: <b>{String(health.outbox_failed ?? 0)}</b></div>
            <div>Products mapped: <b>{String(health.products_mapped ?? 0)}/{String(health.products_total ?? 0)}</b></div>
            <div>Variants mapped: <b>{String(health.variants_mapped ?? 0)}/{String(health.variants_total ?? 0)}</b></div>
            <div>Stock mismatch: <b>{String(health.stock_cache_mismatch ?? 0)}</b></div>
            <div>Variant mismatch: <b>{String(health.variant_cache_mismatch ?? 0)}</b></div>
          </div>
        )}
        {healthMsg && <div className="mt-1 text-[11px] text-neutral-500">{healthMsg}</div>}
      </div>

      {message && (
        <div className={`mb-2 rounded px-2 py-1.5 text-[11px] ${message.type === 'ok' ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300' : 'bg-red-500/10 text-red-600 dark:text-red-300'}`}>
          {message.text}
        </div>
      )}

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={loading || busy}
          className="click-respond cursor-pointer rounded border border-white/[0.12] px-2.5 py-1 text-[12px] hover:bg-white/[0.06] disabled:opacity-50"
        >
          {busy ? 'Saving…' : 'Save store sync'}
        </button>
      </div>
    </form>
  );
}
