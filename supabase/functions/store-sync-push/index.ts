// Processes POS -> e-store stock outbox and pushes absolute stock updates.
// Deploy with verify_jwt=true; called from an authenticated POS session (or cron with service key).
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function rest(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const cfgRes = await rest('channel_sync_config?id=eq.1&select=estore_url,estore_secret,enabled');
  const cfgRows = cfgRes.ok ? await cfgRes.json() : [];
  const cfg = Array.isArray(cfgRows) ? cfgRows[0] : null;
  if (!cfg?.enabled || !cfg?.estore_url || !cfg?.estore_secret) {
    return json({ ok: true, skipped: 'store sync not configured' });
  }

  const batchRes = await rest('rpc/channel_outbox_batch', {
    method: 'POST',
    body: JSON.stringify({ p_limit: 50 }),
  });
  if (!batchRes.ok) return json({ error: 'Failed to read outbox' }, 500);
  const batch = await batchRes.json();
  const rows = Array.isArray(batch) ? batch : [];
  if (rows.length === 0) {
    return json({ ok: true, processed: 0 });
  }

  const updates = rows
    .filter((r: { store_product_id?: string }) => Boolean(r.store_product_id))
    .map((r: { store_product_id: string; store_variant_id: string | null; stock: number }) => ({
      store_product_id: r.store_product_id,
      store_variant_id: r.store_variant_id,
      stock: Math.max(0, Number(r.stock) || 0),
    }));

  const pushRes = await fetch(cfg.estore_url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-sync-secret': cfg.estore_secret,
    },
    body: JSON.stringify({ updates }),
  });

  const ids = rows.map((r: { outbox_id: string }) => r.outbox_id);
  if (!pushRes.ok) {
    const text = await pushRes.text();
    for (const id of ids) {
      const curRes = await rest(`channel_sync_outbox?id=eq.${id}&select=attempts`);
      const cur = curRes.ok ? await curRes.json() : [];
      const attempts = (Array.isArray(cur) ? Number(cur[0]?.attempts) || 0 : 0) + 1;
      await rest(`channel_sync_outbox?id=eq.${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          attempts,
          last_error: text.slice(0, 300),
          status: attempts >= 5 ? 'failed' : 'pending',
        }),
      });
    }
    return json({ error: 'Store push failed', detail: text.slice(0, 300) }, 502);
  }

  await rest(`channel_sync_outbox?id=in.(${ids.join(',')})`, {
    method: 'PATCH',
    body: JSON.stringify({ status: 'sent', processed_at: new Date().toISOString(), last_error: null }),
  });

  return json({ ok: true, processed: rows.length });
});
