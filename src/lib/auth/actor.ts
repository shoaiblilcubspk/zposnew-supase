import type { User } from '../../types/user';
import { useUsersStore } from '../../stores/usersStore';

/**
 * Single source of truth for "who performed this action", used by every write path
 * (sales, restock, adjust, purchase, void, refund) so the inventory/audit ledger always
 * records the REAL logged-in staff member — never a hardcoded "System" placeholder.
 *
 * Order: display name → username → email → 'System' (only when there is genuinely no
 * human actor, e.g. an automated baseline reset). Staff accounts often have an empty
 * `email`, which is why the old `profile?.email || 'System'` pattern wrongly wrote "System".
 */
export function resolveActorName(
  profile?: Pick<User, 'name' | 'username' | 'email'> | null
): string {
  const name = profile?.name?.trim();
  if (name) return name;
  const username = profile?.username?.trim();
  if (username) return username;
  const email = profile?.email?.trim();
  if (email) return email;
  return 'System';
}

export interface CurrentActor {
  /** Staff row id (UUID) — written to `*_id` actor columns for traceability. */
  id: string | null;
  /** Real display name (name → username → email). */
  name: string;
  role: string;
}

/**
 * Resolve the currently logged-in staff actor from the single users store.
 * Every write path (local bundle + cloud payload) must carry BOTH the actor id and
 * the real display name so audit rows can never show a placeholder.
 */
export function getCurrentActor(fallbackName?: string): CurrentActor {
  let user: User | null = null;
  try {
    user = useUsersStore.getState().currentUser;
  } catch {
    user = null;
  }
  if (!user) {
    return {
      id: null,
      name: (fallbackName && fallbackName.trim()) || 'System',
      role: 'cashier',
    };
  }
  const resolved = resolveActorName(user);
  return {
    id: user.id || null,
    name: resolved === 'System' && fallbackName?.trim() ? fallbackName.trim() : resolved,
    role: user.role || 'cashier',
  };
}
