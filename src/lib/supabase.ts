import { getSupabase, clearCloudSession } from '../data';

export const supabase = getSupabase();

/**
 * Server-side admin user operations go through the `staff-auth` Edge Function or
 * atomic sync bundles — never client-side service-role keys or legacy admin-users calls.
 */
export async function adminUserAction(action: string, payload: any): Promise<any> {
  const { data, error } = await supabase.functions.invoke('staff-auth', {
    body: { action, payload },
  });
  if (error) {
    let detail = error.message || 'Admin user action failed';
    try {
      const body = await (error as any).context?.json?.();
      if (body?.error) detail = body.error;
    } catch { /* keep generic message */ }
    throw new Error(detail);
  }
  let body: any = data;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { /* leave as-is */ }
  }
  return body?.data ?? body;
}

export function restoreRefreshToken(): boolean {
  return false;
}

export function isRefreshTokenBackedUp(): boolean {
  return false;
}

export function enableFullAuthInit(): void {
  void clearCloudSession();
}
