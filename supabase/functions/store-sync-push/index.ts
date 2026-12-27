// Processes POS -> e-store stock outbox and pushes absolute stock updates.
// Deploy with verify_jwt=true; called from an authenticated POS session (or cron with service key).
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-api-version',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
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

async function markFailed(ids: string[], errorText: string) {
  for (const id of ids) {
    const curRes = await rest(`channel_sync_outbox?id=eq.${id}&select=attempts`);
    const cur = curRes.ok ? await curRes.json() : [];
    const attempts = (Array.isArray(cur) ? Number(cur[0]?.attempts) || 0 : 0) + 1;
    await rest(`channel_sync_outbox?id=eq.${id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        attempts,
        last_error: errorText.slice(0, 300),
        status: attempts >= 5 ? 'failed' : 'pending',
      }),
    });
  }
}

async function markSent(ids: string[]) {
  if (ids.length === 0) return;
  await rest(`channel_sync_outbox?id=in.(${ids.join(',')})`, {
    method: 'PATCH',
    body: JSON.stringify({ status: 'sent', processed_at: new Date().toISOString(), last_error: null }),
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { status: 204, headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const cfgRes = await rest('channel_sync_config?id=eq.1&select=estore_url,estore_secret,enabled');
  const cfgRows = cfgRes.ok ? await cfgRes.json() : [];
  const cfg = Array.isArray(cfgRows) ? cfgRows[0] : null;
  if (!cfg?.enabled || !cfg?.estore_url || !cfg?.estore_secret) {
    return json({ ok: true, skipped: 'store sync not configured' });
  }

  let processed = 0;
  const errors: string[] = [];

  // 1) Catalog events -> e-store /api/sync/catalog
  const catRes = await rest('rpc/channel_catalog_outbox_batch', {
    method: 'POST',
    body: JSON.stringify({ p_limit: 50 }),
  });
  if (catRes.ok) {
    const catRows = await catRes.json();
    const catBatch = Array.isArray(catRows) ? catRows : [];
    if (catBatch.length > 0) {
      const catalogUrl = `${String(cfg.estore_url).replace(/\/api\/sync\/pos-stock\/?$/, '').replace(/\/+$/, '')}/api/sync/catalog`;
      const events = catBatch.map((r: { event_type: string; payload: Record<string, unknown> }) => {
        const payload = { ...(r.payload || {}), type: r.payload?.type || r.event_type };
        if ((payload.type === 'image_upsert' || payload.type === 'image_delete') && payload.storage_path && !payload.image_url) {
          payload.image_url = `${SUPABASE_URL}/storage/v1/object/public/product-images/${encodeURIComponent(String(payload.storage_path))}`;
        }
        return payload;
      });
      const catIds = catBatch.map((r: { outbox_id: string }) => r.outbox_id);
      const catPush = await fetch(catalogUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-sync-secret': cfg.estore_secret },
        body: JSON.stringify({ events }),
      });
      if (catPush.ok) {
        await markSent(catIds);
        processed += catBatch.length;
      } else {
        const text = await catPush.text();
        await markFailed(catIds, text);
        errors.push(`catalog: ${text.slice(0, 200)}`);
      }
    }
  } else {
    errors.push('catalog outbox read failed');
  }

  // 2) Order events -> e-store /api/sync/order
  const ordRes = await rest('rpc/channel_order_outbox_batch', {
    method: 'POST',
    body: JSON.stringify({ p_limit: 50 }),
  });
  if (ordRes.ok) {
    const ordRows = await ordRes.json();
    const ordBatch = Array.isArray(ordRows) ? ordRows : [];
    if (ordBatch.length > 0) {
      const orderUrl = `${String(cfg.estore_url).replace(/\/api\/sync\/pos-stock\/?$/, '').replace(/\/+$/, '')}/api/sync/order`;
      const events = ordBatch.map((r: { event_type: string; payload: Record<string, unknown> }) => ({
        ...(r.payload || {}),
        type: r.payload?.type || r.event_type,
      }));
      const ordIds = ordBatch.map((r: { outbox_id: string }) => r.outbox_id);
      const ordPush = await fetch(orderUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-sync-secret': cfg.estore_secret },
        body: JSON.stringify({ events }),
      });
      if (ordPush.ok) {
        await markSent(ordIds);
        processed += ordBatch.length;
      } else {
        const text = await ordPush.text();
        await markFailed(ordIds, text);
        errors.push(`order: ${text.slice(0, 200)}`);
      }
    }
  } else {
    errors.push('order outbox read failed');
  }

  // 3) Customer profile events -> e-store /api/sync/customer
  const custRes = await rest('rpc/channel_customer_outbox_batch', {
    method: 'POST',
    body: JSON.stringify({ p_limit: 50 }),
  });
  if (custRes.ok) {
    const custRows = await custRes.json();
    const custBatch = Array.isArray(custRows) ? custRows : [];
    if (custBatch.length > 0) {
      const baseUrl = String(cfg.estore_url).replace(/\/api\/sync\/pos-stock\/?$/, '').replace(/\/+$/, '');
      const events = custBatch.map((r: { event_type: string; payload: Record<string, unknown> }) => ({
        ...(r.payload || {}), type: r.payload?.type || r.event_type,
      }));
      const custIds = custBatch.map((r: { outbox_id: string }) => r.outbox_id);
      const custPush = await fetch(`${baseUrl}/api/sync/customer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-sync-secret': cfg.estore_secret },
        body: JSON.stringify({ events }),
      });
      if (custPush.ok) { await markSent(custIds); processed += custBatch.length; }
      else { const text = await custPush.text(); await markFailed(custIds, text); errors.push(`customer: ${text.slice(0, 200)}`); }
    }
  } else { errors.push('customer outbox read failed'); }

  // 4) Discount/coupon events -> e-store /api/sync/discount
  const discRes = await rest('rpc/channel_discount_outbox_batch', {
    method: 'POST', body: JSON.stringify({ p_limit: 50 }),
  });
  if (discRes.ok) {
    const discRows = await discRes.json();
    const discBatch = Array.isArray(discRows) ? discRows : [];
    if (discBatch.length > 0) {
      const baseUrl = String(cfg.estore_url).replace(/\/api\/sync\/pos-stock\/?$/, '').replace(/\/+$/, '');
      const events = discBatch.map((r: { event_type: string; payload: Record<string, unknown> }) => ({
        ...(r.payload || {}), type: r.payload?.type || r.event_type,
      }));
      const discIds = discBatch.map((r: { outbox_id: string }) => r.outbox_id);
      const discPush = await fetch(`${baseUrl}/api/sync/discount`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-sync-secret': cfg.estore_secret },
        body: JSON.stringify({ events }),
      });
      if (discPush.ok) { await markSent(discIds); processed += discBatch.length; }
      else { const text = await discPush.text(); await markFailed(discIds, text); errors.push(`discount: ${text.slice(0, 200)}`); }
    }
  } else { errors.push('discount outbox read failed'); }

  // 5) Stock events -> e-store pos-stock endpoint
  const batchRes = await rest('rpc/channel_outbox_batch', {
    method: 'POST',
    body: JSON.stringify({ p_limit: 50 }),
  });
  if (!batchRes.ok) return json({ error: 'Failed to read outbox', detail: errors.join('; ') }, 500);
  const batch = await batchRes.json();
  const rows = Array.isArray(batch) ? batch : [];
  if (rows.length === 0) {
    return errors.length ? json({ ok: false, processed, detail: errors.join('; ') }, 502) : json({ ok: true, processed });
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
    await markFailed(ids, text);
    errors.push(`stock: ${text.slice(0, 200)}`);
    return json({ error: 'Store push failed', processed, detail: errors.join('; ') }, 502);
  }

  await markSent(ids);
  processed += rows.length;
  return json({ ok: errors.length === 0, processed, ...(errors.length ? { detail: errors.join('; ') } : {}) }, errors.length ? 502 : 200);
});
