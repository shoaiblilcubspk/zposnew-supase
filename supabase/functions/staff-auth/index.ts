/**
 * staff-auth Edge Function — cloud session bridge for app-level staff login.
 *
 * The POS authenticates staff OFFLINE against the local SQLite mirror (`staff_users.password_hash`,
 * PBKDF2-SHA256 100k). Strict RLS needs a real Supabase Auth (`authenticated`) JWT for cloud
 * push/pull. This function verifies the SAME staff password against the cloud `staff_users`
 * mirror (service role, server-side only) and returns a Supabase Auth session:
 *
 *   1. Resolve an active staff row by username / email / full name (same as local login).
 *   2. Verify the password against `staff_users.password_hash` (PBKDF2 + legacy fallbacks).
 *   3. Provision a Supabase Auth user mapped 1:1 to the staff id:
 *        email    = staff-<staff_id>@staff.zpos.local
 *        password = HMAC-SHA256(SUPABASE_SERVICE_ROLE_KEY, "zaynahs-pos:staff-auth:<staff_id>")
 *      The derived password is deterministic, >6 chars, and NEVER known to any client; only this
 *      server-side function can obtain a session for the auth user. Local password changes take
 *      effect immediately because step 2 always reads the current cloud `staff_users` row.
 *   4. Return access_token + refresh_token; the client calls supabase.auth.setSession().
 *
 * No service-role key ever reaches the client. Deployed with verify_jwt=false (callers are not
 * authenticated yet) and signups are disabled via Management API by the provisioning scripts.
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const enc = new TextEncoder();

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...extra },
  });
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sha256Hex(message: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(message));
  return bytesToHex(new Uint8Array(buf));
}

async function pbkdf2Hex(password: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), { name: 'PBKDF2' }, false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: 100_000, hash: 'SHA-256' },
    key,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

/** Mirrors src/lib/auth/pinCrypto.ts verifyPin() so every existing local hash keeps working. */
async function verifyStaffPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  if (!password || !stored) return false;
  const parts = stored.split(':');
  const salt = parts[0];
  const expectedHash = parts[1];
  const expectedFallback = parts[2];
  if (!salt || !expectedHash) return false;

  // 1. Fast SHA-256 fallback stored as the 3rd part.
  if (expectedFallback) {
    const computed = await sha256Hex(`PIN_SECURE_V1:${salt}:${password}`);
    if (timingSafeEqual(computed, expectedFallback)) return true;
  }

  // 2. Primary PBKDF2-SHA256 (100k, 32 bytes).
  try {
    if (timingSafeEqual(await pbkdf2Hex(password, salt), expectedHash)) return true;
  } catch { /* fall through */ }

  // 3. Legacy SHA-256 variants.
  if (timingSafeEqual(await sha256Hex(`PIN_SECURE_V1:${salt}:${password}`), expectedHash)) return true;
  if (timingSafeEqual(await sha256Hex(`PBKDF2_FALLBACK:${salt}:${password}`), expectedHash)) return true;

  return false;
}

async function deriveCloudPassword(serviceKey: string, staffId: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(serviceKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`zaynahs-pos:staff-auth:${staffId}`));
  return bytesToHex(new Uint8Array(sig));
}

interface StaffRow {
  id: string;
  username: string;
  full_name?: string | null;
  email?: string | null;
  password_hash: string;
}

interface AuthSession {
  access_token: string;
  refresh_token: string;
  token_type?: string;
  expires_in?: number;
  expires_at?: number;
}

// Best-effort per-isolate brute-force throttle (mirrors local 5-attempt / 30s lockout).
const attempts = new Map<string, { count: number; until: number }>();
const MAX_ATTEMPTS = 5;
const LOCK_MS = 30_000;

function isLocked(key: string): boolean {
  const entry = attempts.get(key);
  if (!entry) return false;
  if (entry.until > Date.now()) return true;
  if (entry.until && entry.until <= Date.now()) attempts.delete(key);
  return false;
}

function recordFailure(key: string): void {
  const now = Date.now();
  const prev = attempts.get(key);
  const count = (prev && prev.until <= now ? 0 : prev?.count ?? 0) + 1;
  attempts.set(key, {
    count,
    until: count >= MAX_ATTEMPTS ? now + LOCK_MS : 0,
  });
}

function clearFailures(key: string): void {
  attempts.delete(key);
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? serviceKey;
  if (!supabaseUrl || !serviceKey) return json({ error: 'Cloud sign-in unavailable' }, 500);

  let username = '';
  let password = '';
  let staffIdParam = '';
  let passwordHashParam = '';
  try {
    const body = await req.json();
    username = typeof body?.username === 'string' ? body.username.trim() : '';
    password = typeof body?.password === 'string' ? body.password : '';
    // Auto-restore path: an ALREADY logged-in device (local session restored from SQLite)
    // proves possession of its synced `staff_users.password_hash` instead of the plaintext.
    // The server compares it constant-time against the active cloud row.
    staffIdParam = typeof body?.staff_id === 'string' ? body.staff_id.trim() : '';
    passwordHashParam = typeof body?.password_hash === 'string' ? body.password_hash : '';
  } catch {
    return json({ error: 'Invalid request body' }, 400);
  }
  const usingHashProof = Boolean(staffIdParam && passwordHashParam);
  if (!usingHashProof && (!username || !password)) return json({ error: 'Invalid credentials' }, 401);

  const throttleKey = `${req.headers.get('x-forwarded-for') ?? 'local'}|${
    usingHashProof ? `staff:${staffIdParam.toLowerCase()}` : username.toLowerCase()
  }`;
  if (isLocked(throttleKey)) {
    return json({ error: 'Too many attempts. Please wait 30s.' }, 429, { 'Retry-After': '30' });
  }

  const serviceHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
  };

  try {
    // 1-2. Resolve the active staff row and verify the credential (server-side).
    let matched: StaffRow | null = null;

    if (usingHashProof) {
      // Synced-hash proof: the staff row must exist, be active, and its CURRENT cloud
      // password_hash must exactly match the hash held by the already-authenticated device.
      const res = await fetch(
        `${supabaseUrl}/rest/v1/staff_users?select=id,username,full_name,email,password_hash&id=eq.${encodeURIComponent(staffIdParam)}&is_active=eq.1`,
        { headers: serviceHeaders }
      );
      if (!res.ok) throw new Error(`staff lookup failed (${res.status})`);
      const rows = (await res.json()) as StaffRow[];
      const row = Array.isArray(rows) ? rows[0] : null;
      if (row?.password_hash && timingSafeEqual(String(row.password_hash), passwordHashParam)) {
        matched = row;
      }
    } else {
      // Resolve active staff candidates (same matching rules as localAuthService.loginWithPin).
      const clean = username.toLowerCase();
      const staffRes = await fetch(
        `${supabaseUrl}/rest/v1/staff_users?select=id,username,full_name,email,password_hash&is_active=eq.1`,
        { headers: serviceHeaders }
      );
      if (!staffRes.ok) throw new Error(`staff lookup failed (${staffRes.status})`);
      const staffRows = (await staffRes.json()) as StaffRow[];
      const candidates = staffRows.filter((row) => {
        const u = (row.username ?? '').trim().toLowerCase();
        const f = (row.full_name ?? '').trim().toLowerCase();
        const e = (row.email ?? '').trim().toLowerCase();
        return u === clean || f === clean || (e && e === clean);
      });

      // Verify password against the current cloud PBKDF2 hash (online-accurate).
      for (const row of candidates) {
        if (await verifyStaffPassword(password, row.password_hash)) {
          matched = row;
          break;
        }
      }
    }

    if (!matched) {
      recordFailure(throttleKey);
      await delay(350);
      return json({ error: 'Invalid credentials' }, 401);
    }

    // 3. Provision/refresh the mapped Supabase Auth user (deterministic server-only secret).
    const staffId = matched.id;
    const email = `staff-${String(staffId).toLowerCase()}@staff.zpos.local`;
    const cloudPassword = await deriveCloudPassword(serviceKey, staffId);

    const grant = async (): Promise<AuthSession | null> => {
      const res = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: { apikey: anonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: cloudPassword }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data?.access_token && data?.refresh_token ? (data as AuthSession) : null;
    };

    let session = await grant();

    if (!session) {
      const metadata = {
        staff_user_id: staffId,
        username: matched.username,
        full_name: matched.full_name ?? null,
      };
      const createRes = await fetch(`${supabaseUrl}/auth/v1/admin/users`, {
        method: 'POST',
        headers: { ...serviceHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          password: cloudPassword,
          email_confirm: true,
          user_metadata: metadata,
        }),
      });

      if (!createRes.ok) {
        // User may already exist (e.g. created under an older flow): find and reset its secret.
        let foundId: string | null = null;
        for (let page = 1; page <= 20 && !foundId; page++) {
          const listRes = await fetch(
            `${supabaseUrl}/auth/v1/admin/users?page=${page}&per_page=1000`,
            { headers: serviceHeaders }
          );
          if (!listRes.ok) break;
          const listBody = await listRes.json();
          const users: any[] = Array.isArray(listBody) ? listBody : (listBody?.users ?? []);
          if (users.length === 0) break;
          const match = users.find((u) => String(u?.email ?? '').toLowerCase() === email);
          if (match?.id) foundId = String(match.id);
          if (users.length < 1000) break;
        }
        if (!foundId) throw new Error(`auth user provisioning failed (${createRes.status})`);
        const updateRes = await fetch(`${supabaseUrl}/auth/v1/admin/users/${foundId}`, {
          method: 'PUT',
          headers: { ...serviceHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            password: cloudPassword,
            email_confirm: true,
            user_metadata: metadata,
          }),
        });
        if (!updateRes.ok) throw new Error(`auth user update failed (${updateRes.status})`);
      }

      session = await grant();
      if (!session) throw new Error('auth token grant failed');
    }

    clearFailures(throttleKey);
    return json({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      token_type: session.token_type ?? 'bearer',
      expires_in: session.expires_in,
      expires_at: session.expires_at,
    });
  } catch (err) {
    console.error('[staff-auth]', err instanceof Error ? err.message : String(err));
    return json({ error: 'Cloud sign-in unavailable' }, 503);
  }
});
