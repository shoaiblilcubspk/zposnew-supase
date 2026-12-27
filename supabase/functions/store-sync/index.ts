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
  };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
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
