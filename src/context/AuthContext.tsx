import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { User } from '../types';
import { sonner } from '../lib/sonner';
import { initDb } from '../lib/db';
import { initDataLayer, flushQueue, pullNow, signInCloud, hasCloudSession, clearCloudSession } from '../data';
import { loginWithPin } from '../lib/auth/localAuthService';
import { useUsersStore } from '../stores/usersStore';

interface AuthContextType {
  user: any | null;
  profile: User | null;
  session: any | null;
  loading: boolean;
  isFirstLaunch: boolean;
  signInWithPin: (pin: string, userId?: string) => Promise<void>;
  signIn: (emailOrUsername: string, pinOrPassword: string) => Promise<void>;
  signUp: (email: string, password: string, name: string, username: string) => Promise<void>;
  signOut: () => Promise<void>;
  updateProfile: (updates: Partial<User>) => Promise<void>;
  updatePassword: (password: string) => Promise<void>;
  refreshProfile: () => Promise<void>;
  isRecoveringPassword: boolean;
  setIsRecoveringPassword: (value: boolean) => void;
  onBootstrapComplete: (user: User) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export { hashPasswordString } from '../lib/authUtils';

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [profile, setProfile] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [isRecoveringPassword, setIsRecoveringPassword] = useState(false);
  const setCurrentUser = useUsersStore((s) => s.setCurrentUser);

  const applyUserSession = useCallback((userObj: User | null) => {
    setProfile(userObj);
    setCurrentUser(userObj);
    if (userObj) {
      localStorage.setItem('pos_active_user_id', userObj.id);
      localStorage.setItem('pos_session_start', new Date().toISOString());
    } else {
      localStorage.removeItem('pos_active_user_id');
      localStorage.removeItem('pos_session_start');
    }
  }, [setCurrentUser]);

  // Bootstrapping local auth check on mount
  useEffect(() => {
    let mounted = true;

    async function initAuth() {
      try {
        await initDb();
        const { initLocalDb } = await import('../data/localDb');
        await initLocalDb();

        // Check if there was a saved session
        const savedUserId = localStorage.getItem('pos_active_user_id');
        if (savedUserId) {
          const { getUserById } = await import('../lib/services/users/userRepository');
          const restoredUser = await getUserById(savedUserId);
          applyUserSession(restoredUser && restoredUser.active ? restoredUser : null);

          // Release loading immediately — returning session boots in < 50ms!
          if (mounted) setLoading(false);

          // Bring up the Supabase-only data layer in background
          initDataLayer().catch((e) => {
            console.warn('[dataLayer] background init skipped:', (e as Error).message);
          });
        } else {
          // Fresh device / logged out: initialize data layer before unblocking UI
          try {
            await initDataLayer();
          } catch (e) {
            console.warn('[dataLayer] init skipped:', (e as Error).message);
          }
          if (mounted) setLoading(false);
        }
      } catch (err) {
        console.error('Local auth initialization error:', err);
        if (mounted) setLoading(false);
      }
    }

    initAuth();
    return () => {
      mounted = false;
    };
  }, [applyUserSession]);

  const signInWithPin = async (pin: string, identifierOrUserId?: string): Promise<void> => {
    setLoading(true);
    try {
      let authenticatedUser: User;
      try {
        authenticatedUser = await loginWithPin(pin, identifierOrUserId);
      } catch (localErr) {
        // Fresh device / un-synced staff row: if online, try cloud staff-auth first,
        // pull staff_users into the local mirror, and then log in locally.
        const cleanId = (identifierOrUserId ?? '').trim();
        if (!cleanId) throw localErr;
        const cloudRes = await signInCloud(cleanId, pin);
        if (!cloudRes.ok) throw localErr;
        await pullNow().catch(() => {});
        try {
          authenticatedUser = await loginWithPin(pin, cleanId);
        } catch {
          // Cloud verified the credential; local mirror hash may still be stale until pull completes.
          const { findLocalUserByIdentifier, cacheVerifiedPasswordLocally } = await import('../lib/auth/localAuthService');
          const found = await findLocalUserByIdentifier(cleanId);
          if (!found) throw localErr;
          await cacheVerifiedPasswordLocally(found.id, pin);
          authenticatedUser = found;
        }
      }

      applyUserSession(authenticatedUser);

      // Acquire/refresh Supabase Auth JWT in the background so local login stays instant
      // and offline-safe; once ready, flush any queued bundles and pull latest rows.
      const loginId = authenticatedUser.username || authenticatedUser.email || authenticatedUser.id;
      void (async () => {
        const res = await signInCloud(loginId, pin);
        if (res.ok) {
          await flushQueue().catch(() => {});
          await pullNow().catch(() => {});
        }
      })();
    } finally {
      setLoading(false);
    }
  };

  const signIn = async (emailOrUsername: string, pinOrPassword: string): Promise<void> => {
    return signInWithPin(pinOrPassword, emailOrUsername);
  };

  const signUp = async (
    _email: string,
    _password: string,
    _name: string,
    _username: string
  ): Promise<void> => {
    sonner.warning('User creation must be performed by an Admin in User Management.');
  };

  const signOut = async (): Promise<void> => {
    applyUserSession(null);
    await clearCloudSession();
    sonner.info('Signed out successfully.');
  };

  const updateProfile = async (updates: Partial<User>): Promise<void> => {
    if (!profile) return;
    const { updateUser } = await import('../lib/services/users/userRepository');
    const updated = await updateUser(profile.id, updates);
    applyUserSession(updated);
  };

  const updatePassword = async (newPin: string): Promise<void> => {
    if (!profile) return;
    const { resetUserPin } = await import('../lib/services/users/userRepository');
    await resetUserPin(profile.id, newPin);
    const loginId = profile.username || profile.email || profile.id;
    if (loginId) {
      // Push the new hash first (using the still-valid session) so the cloud verification
      // and the refreshed session both use the new password. Offline / no session: the local
      // hash is already updated and the bundle waits; cloud sync resumes after a signed-in push.
      await flushQueue().catch(() => {});
      if (await hasCloudSession()) {
        const res = await signInCloud(loginId, newPin).catch(() => null);
        if (res?.ok) await pullNow().catch(() => {});
      }
    }
    sonner.success('Password updated successfully.');
  };

  const refreshProfile = async (): Promise<void> => {
    if (!profile) return;
    const { getUserById } = await import('../lib/services/users/userRepository');
    const fresh = await getUserById(profile.id);
    if (fresh) applyUserSession(fresh);
  };

  const onBootstrapComplete = (adminUser: User) => {
    applyUserSession(adminUser);
  };

  return (
    <AuthContext.Provider
      value={{
        user: profile as any,
        profile,
        session: profile ? ({ user: profile } as any) : null,
        loading,
        isFirstLaunch: false,
        signInWithPin,
        signIn,
        signUp,
        signOut,
        updateProfile,
        updatePassword,
        refreshProfile,
        isRecoveringPassword,
        setIsRecoveringPassword,
        onBootstrapComplete,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
