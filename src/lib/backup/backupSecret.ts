/**
 * Device-local backup encryption secret.
 * NEVER derive a backup password deterministically from a public identifier (shopId) — that
 * made encrypted backups trivially decryptable. When no caller password is supplied, use a
 * cryptographically-random per-device secret persisted in localStorage once.
 */

const SECRET_KEY = 'zpos_backup_device_secret_v1';

export function getDeviceBackupSecret(): string {
  try {
    if (typeof localStorage === 'undefined') throw new Error('no localStorage');
    const existing = localStorage.getItem(SECRET_KEY);
    if (existing && existing.length >= 32) return existing;
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const secret = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(SECRET_KEY, secret);
    return secret;
  } catch {
    throw new Error('A backup password is required on this device.');
  }
}
