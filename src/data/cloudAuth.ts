/**
 * Cloud Auth bridge — Supabase Auth session for strict RLS, with zero offline impact.
 *
 * - Local staff login (SQLite `staff_users` PBKDF2 hash) is UNCHANGED and still works fully
 *   offline. This module only acquires the Supabase Auth `authenticated` session that cloud
 *   push/pull (apply_bundle + SELECT pulls + storage) now requires.
 * - Session acquisition: call the `staff-auth` Edge Function with username/password (the
 *   server verifies the synced cloud `staff_users.password_hash` and returns a session), then
 *   store it in the singleton Supabase client via `auth.setSession` (persisted + auto-refreshed).
 * - Failure NEVER blocks local login or local writes: it returns a typed result, leaves the
 *   local sync queue intact, and the UI surfaces "Cloud sign-in" in sync status.
 */

import { getSupabase, isSupabaseConfigured } from './supabaseClient';

export type CloudSignInFailureReason =
  | 'not_configured'
  | 'offline'
  | 'invalid_credentials'
  | 'rate_limited'
  | 'unavailable';

export type CloudSignInResult =
  | { ok: true }
  | { ok: false; reason: CloudSignInFailureReason; message: string };

interface AuthLike {
  getSession?: () => Promise<{ data?: { session?: { access_token?: string; user?: any } | null }; error?: any }>;
  setSession?: (tokens: { access_token: string; refresh_token: string }) => Promise<{ data?: any; error?: any }>;
  signOut?: (opts?: { scope?: 'global' | 'local' | 'others' }) => Promise<{ error?: any }>;
}

function authOf(client: any): AuthLike | undefined {
  return client && client.auth && typeof client.auth === 'object' ? (client.auth as AuthLike) : undefined;
}

function isOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}

async function parseFunctionError(error: any): Promise<{ status: number; message: string }> {
  let status = Number((error as any)?.context?.status ?? (error as any)?.status ?? 0);
  let message = typeof error?.message === 'string' ? error.message : 'Cloud sign-in unavailable';
  try {
    const ctx = (error as any)?.context;
    if (ctx && typeof ctx.json === 'function') {
      const body = await ctx.json();
      if (body?.error || body?.message) message = String(body.error ?? body.message);
    } else if (ctx && typeof ctx.text === 'function') {
      const text = await ctx.text();
      try {
        const body = JSON.parse(text);
        if (body?.error || body?.message) message = String(body.error ?? body.message);
      } catch {
        if (text) message = text;
      }
    }
  } catch {
    /* keep generic message */
  }
  if (!status && /too many attempts/i.test(message)) status = 429;
  return { status, message };
}

/**
 * Acquire (or refresh) the Supabase Auth session from staff credentials.
 * Safe to call after local login and as the fresh-device bootstrap path.
 */
export async function signInCloud(username: string, password: string): Promise<CloudSignInResult> {
  const cleanUsername = (username ?? '').trim();
  if (!cleanUsername || !password) {
    return { ok: false, reason: 'invalid_credentials', message: 'Invalid credentials.' };
  }
  if (!isSupabaseConfigured()) {
    return { ok: false, reason: 'not_configured', message: 'Supabase is not configured.' };
  }
  if (!isOnline()) {
    return { ok: false, reason: 'offline', message: 'Offline — cloud sign-in will be available when online.' };
  }

  const supabase = getSupabase() as any;
  if (!supabase || typeof supabase.functions?.invoke !== 'function') {
    return { ok: false, reason: 'unavailable', message: 'Cloud sign-in unavailable.' };
  }

  try {
    const { data, error } = await supabase.functions.invoke('staff-auth', {
      body: { username: cleanUsername, password },
    });
    if (error) {
      const { status, message } = await parseFunctionError(error);
      if (status === 401) {
        return { ok: false, reason: 'invalid_credentials', message: 'Invalid credentials. Please check your username and password.' };
      }
      if (status === 429) {
        return { ok: false, reason: 'rate_limited', message: message || 'Too many attempts. Please wait 30s.' };
      }
      return { ok: false, reason: 'unavailable', message: message || 'Cloud sign-in unavailable.' };
    }

    let body: any = data;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch { body = null; }
    }
    body = body?.data ?? body;
    const accessToken = body?.access_token;
    const refreshToken = body?.refresh_token;
    if (typeof accessToken !== 'string' || typeof refreshToken !== 'string') {
      return { ok: false, reason: 'unavailable', message: 'Cloud sign-in returned no session.' };
    }

    const auth = authOf(supabase);
    if (!auth || typeof auth.setSession !== 'function') {
      return { ok: false, reason: 'unavailable', message: 'Cloud auth storage unavailable.' };
    }
    const { error: setError } = await auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
    if (setError) {
      return { ok: false, reason: 'unavailable', message: setError.message || 'Could not store cloud session.' };
    }
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Cloud sign-in unavailable.';
    return { ok: false, reason: 'unavailable', message };
  }
}

/**
 * True when the singleton Supabase client currently holds an authenticated session.
 * Test fakes without an auth API are treated as signed-in so unit tests exercise sync normally.
 */
export async function hasCloudSession(): Promise<boolean> {
  const supabase = getSupabase() as any;
  const auth = authOf(supabase);
  if (!auth || typeof auth.getSession !== 'function') return true;
  try {
    const { data, error } = await auth.getSession();
    if (error) return false;
    return Boolean(data?.session?.access_token);
  } catch {
    return false;
  }
}

/** Current cloud session email / user id (diagnostics only). */
export async function getCloudSessionInfo(): Promise<{ userId: string; email: string } | null> {
  const supabase = getSupabase() as any;
  const auth = authOf(supabase);
  if (!auth || typeof auth.getSession !== 'function') return null;
  try {
    const { data } = await auth.getSession();
    const session = data?.session;
    if (!session?.access_token) return null;
    return {
      userId: String(session.user?.id ?? ''),
      email: String(session.user?.email ?? ''),
    };
  } catch {
    return null;
  }
}

/** Clear ONLY this device's persisted cloud session (never revoke other devices' sessions). */
export async function clearCloudSession(): Promise<void> {
  const supabase = getSupabase() as any;
  const auth = authOf(supabase);
  if (!auth || typeof auth.signOut !== 'function') return;
  try {
    await auth.signOut({ scope: 'local' });
  } catch {
    /* offline/local clear best-effort */
  }
}
