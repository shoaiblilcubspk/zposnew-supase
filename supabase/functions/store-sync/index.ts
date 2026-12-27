// POS <-> e-store stock sync endpoint (server-to-server, shared secret).
// Verifies x-sync-secret against public.channel_sync_config.pos_sync_secret,
// then applies an atomic online_order_stock_event RPC with service role.

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const CORS = {
  'Access-Control-Allow-Origin': 'null',
  'Access-Control-Allow-Headers': 'content-type, x-sync-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

async function digestHex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([digestHex(a), digestHex(b)]);
  return ha === hb;
}

async function digestHexBytes(buf: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function importRemoteImage(url: string): Promise<{ image_hash: string; storage_path: string; mime_type: string; file_size: number }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`image download failed (${res.status})`);
  const buf = await res.arrayBuffer();
  const hash = await digestHexBytes(buf);
  const rawMime = (res.headers.get('content-type') || 'image/webp').split(';')[0].trim().toLowerCase();
  const mime = ['image/webp', 'image/jpeg', 'image/png', 'image/gif', 'image/avif'].includes(rawMime) ? rawMime : 'image/webp';
  const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : mime === 'image/gif' ? 'gif' : mime === 'image/avif' ? 'avif' : 'webp';
  const path = `${hash}.${ext}`;
  const up = await fetch(`${SUPABASE_URL}/storage/v1/object/product-images/${path}`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': mime,
      'x-upsert': 'true',
    },
    body: buf,
  });
  if (!up.ok && up.status !== 409) {
    const text = await up.text();
    // Conflict means object already exists (content-addressed) — safe to continue.
    if (!text.toLowerCase().includes('already exists') && !text.toLowerCase().includes('duplicate')) {
      throw new Error(`storage upload failed (${up.status}): ${text.slice(0, 200)}`);
    }
  }
  return { image_hash: hash, storage_path: path, mime_type: mime, file_size: buf.byteLength };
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
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const cfgRes = await rest('channel_sync_config?id=eq.1&select=pos_sync_secret,enabled');
  const cfgRows = cfgRes.ok ? await cfgRes.json() : [];
  const cfg = Array.isArray(cfgRows) ? cfgRows[0] : null;
  if (!cfg?.enabled || !cfg?.pos_sync_secret) {
    return json({ error: 'POS store sync not configured' }, 503);
  }

  const got = req.headers.get('x-sync-secret') || '';
  if (!(await safeEqual(got, cfg.pos_sync_secret))) {
    return json({ error: 'Unauthorized' }, 401);
  }

  let body: {
    action?: string;
    order_id?: string;
    operation_id?: string;
    items?: unknown;
    events?: Array<Record<string, unknown>>;
    order?: Record<string, unknown>;
    action_event?: string;
  };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }
  if (body.action === 'catalog') {
    if (!Array.isArray(body.events)) return json({ error: 'events array required' }, 400);
    const rpcByType: Record<string, { fn: string; action?: string }> = {
      product_upsert: { fn: 'catalog_product_upsert' },
      product_delete: { fn: 'catalog_product_upsert', action: 'delete' },
      variant_upsert: { fn: 'catalog_variant_upsert' },
      variant_delete: { fn: 'catalog_variant_upsert', action: 'delete' },
      category_upsert: { fn: 'catalog_category_upsert' },
      category_delete: { fn: 'catalog_category_upsert', action: 'delete' },
      preset_upsert: { fn: 'catalog_preset_upsert' },
      preset_delete: { fn: 'catalog_preset_upsert', action: 'delete' },
      image_register: { fn: 'catalog_image_register' },
      customer_upsert: { fn: 'catalog_customer_upsert' },
      customer_delete: { fn: 'catalog_customer_upsert', action: 'delete' },
      discount_upsert: { fn: 'catalog_discount_upsert' },
      discount_delete: { fn: 'catalog_discount_upsert', action: 'delete' },
      credit_event: { fn: 'online_customer_credit_event' },
      discount_consume: { fn: 'catalog_discount_consume' },
      discount_release: { fn: 'catalog_discount_release' },
    };
    const results: Array<Record<string, unknown>> = [];
    for (const e of body.events) {
      const type = String(e?.type || '');
      const map = rpcByType[type];
      const op = String(e?.operation_id || '');
      if (!map) { results.push({ ok: false, type, error: 'unknown event type' }); continue; }
      if (!op) { results.push({ ok: false, type, error: 'operation_id required' }); continue; }
      const payload = { ...e, ...(map.action ? { action: map.action } : {}) };
      delete (payload as Record<string, unknown>).operation_id;
      if (type === 'image_register') {
        const srcUrl = String(payload.image_url || payload.store_url || '');
        if (!srcUrl) { results.push({ ok: false, type, error: 'image_url required' }); continue; }
        try {
          const imported = await importRemoteImage(srcUrl);
          payload.image_hash = imported.image_hash;
          payload.storage_path = imported.storage_path;
          payload.mime_type = imported.mime_type;
          payload.file_size = imported.file_size;
          payload.store_url = srcUrl;
        } catch (imgErr) {
          results.push({ ok: false, type, error: imgErr instanceof Error ? imgErr.message : 'image import failed' });
          continue;
        }
      }
      const rpcRes = await rest(`rpc/${map.fn}`, {
        method: 'POST',
        body: JSON.stringify({ p: payload, op }),
      });
      const text = await rpcRes.text();
      if (!rpcRes.ok) {
        results.push({ ok: false, type, error: text.slice(0, 400) });
      } else {
        try { results.push({ ok: true, type, result: JSON.parse(text) }); }
        catch { results.push({ ok: true, type }); }
      }
    }
    const ok = results.every((r) => r.ok);
    return json({ ok, results }, ok ? 200 : 409);
  }
  if (body.action === 'order_mirror') {
    const order = (body as { order?: Record<string, unknown> }).order;
    if (!order || typeof order !== 'object' || !body.operation_id) {
      return json({ error: 'order and operation_id required' }, 400);
    }
    const payload = { ...order, ...(body as { action_event?: string }).action_event === 'delete' ? { action: 'delete' } : {} };
    const rpcRes = await rest('rpc/online_order_mirror', {
      method: 'POST',
      body: JSON.stringify({ p: payload, op: body.operation_id }),
    });
    const text = await rpcRes.text();
    if (!rpcRes.ok) return json({ error: 'POS order mirror failed', detail: text.slice(0, 400) }, rpcRes.status === 409 ? 409 : 500);
    try { return json(JSON.parse(text)); } catch { return json({ ok: true }); }
  }
  if (body.action === 'set') {
    const stock = Number((body as { stock?: unknown }).stock);
    const storeProductId = (body as { store_product_id?: string }).store_product_id;
    if (!storeProductId || !body.operation_id || !Number.isFinite(stock) || stock < 0) {
      return json({ error: 'store_product_id, stock and operation_id required' }, 400);
    }
    const setRes = await rest('rpc/store_variant_stock_set', {
      method: 'POST',
      body: JSON.stringify({
        p_store_product_id: storeProductId,
        p_store_variant_id: (body as { store_variant_id?: string | null }).store_variant_id || null,
        p_stock: stock,
        p_operation_id: body.operation_id,
      }),
    });
    const setText = await setRes.text();
    if (!setRes.ok) return json({ error: 'POS stock set failed', detail: setText.slice(0, 400) }, 500);
    try { return json(JSON.parse(setText)); } catch { return json({ ok: true }); }
  }

  if (!body.order_id || !body.operation_id || !Array.isArray(body.items)) {
    return json({ error: 'order_id, operation_id and items are required' }, 400);
  }

  const rpcRes = await rest('rpc/online_order_stock_event', {
    method: 'POST',
    body: JSON.stringify({
      p_order_id: body.order_id,
      p_action: body.action || 'deduct',
      p_items: body.items,
      p_operation_id: body.operation_id,
    }),
  });
  const text = await rpcRes.text();
  if (!rpcRes.ok) {
    return json({ error: 'POS stock update failed', detail: text.slice(0, 400) }, rpcRes.status === 409 ? 409 : 500);
  }
  try {
    return json(JSON.parse(text));
  } catch {
    return json({ ok: true });
  }
});
