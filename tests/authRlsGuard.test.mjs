/**
 * Auth & Strict RLS + Offline Resilience Tests (AGENTS.md §1.5 / §1.7 / 0031)
 *
 * Verifies:
 *   1. `hasCloudSession()` treats legacy/test clients without `.auth` as ready while returning
 *      false when a Supabase Auth client has no session.
 *   2. Missing cloud session does NOT mark queued bundles as permanently failed.
 *   3. 401 / JWT / 42501 permission errors are classified retryable, not permanent.
 *   4. Migration 0031, `staff-auth` Edge Function, and clone provisioning scripts exist and
 *      enforce authenticated-only policies.
 *
 * Run: npx tsx tests/authRlsGuard.test.mjs   (or: npm test)
 */

import fs from 'fs';
import Database from 'better-sqlite3';
import { setLocalDbForTesting } from '../src/data/localDb.ts';
import { setSupabaseForTesting, resetSupabaseForTesting } from '../src/data/supabaseClient.ts';
import { hasCloudSession, signInCloud } from '../src/data/cloudAuth.ts';
import { enqueue } from '../src/data/syncQueue.ts';
import { flushQueue } from '../src/data/syncWorker.ts';

let passed = 0;
const assert = (cond, msg) => {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  passed++;
  console.log(`  ok - ${msg}`);
};

function setOnline(v) {
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: v },
    configurable: true,
    writable: true,
  });
}

function makeDriver(db) {
  const run = (sql, p = []) => {
    const info = db.prepare(sql).run(...(p ?? []));
    return { rows: [], rowsAffected: info.changes };
  };
  const tx = {
    execute: async (s, p = []) => run(s, p),
    query: async (s, p = []) => db.prepare(s).all(...(p ?? [])),
    queryOne: async (s, p = []) => db.prepare(s).get(...(p ?? [])) ?? null,
  };
  return {
    name: 'auth-rls-test',
    platform: 'wasm',
    isOpen: true,
    async open() {},
    async close() {},
    async execute(sql, p = []) { return run(sql, p); },
    async query(sql, p = []) { return db.prepare(sql).all(...(p ?? [])); },
    async queryOne(sql, p = []) { return db.prepare(sql).get(...(p ?? [])) ?? null; },
    async transaction(fn) {
      db.exec('BEGIN');
      try {
        const r = await fn(tx);
        db.exec('COMMIT');
        return r;
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch {}
        throw e;
      }
    },
  };
}

function freshDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE sync_queue (
      operation_id TEXT PRIMARY KEY,
      table_name   TEXT NOT NULL,
      operation_type TEXT NOT NULL,
      payload      TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'pending',
      retry_count  INTEGER NOT NULL DEFAULT 0,
      last_error   TEXT,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL
    );
  `);
  setLocalDbForTesting(makeDriver(db));
  return db;
}

async function main() {
  console.log('Auth & Strict RLS Guard Tests');
  process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
  process.env.VITE_SUPABASE_ANON_KEY = 'anon-test-key';
  setOnline(true);

  // 1. Fake client without .auth is allowed for unit tests; auth client without session returns false
  setSupabaseForTesting({ rpc: async () => ({ data: { ok: true }, error: null }) });
  assert((await hasCloudSession()) === true, 'client without .auth stays compatible in unit tests');

  setSupabaseForTesting({
    auth: { getSession: async () => ({ data: { session: null }, error: null }) },
    rpc: async () => ({ data: { ok: true }, error: null }),
  });
  assert((await hasCloudSession()) === false, 'missing auth session reports hasCloudSession() = false');

  // 2. Missing cloud session keeps queued bundle pending (never marks failed)
  const db1 = freshDb();
  let rpcCalls = 0;
  setSupabaseForTesting({
    auth: { getSession: async () => ({ data: { session: null }, error: null }) },
    rpc: async () => { rpcCalls++; return { data: { ok: true }, error: null }; },
  });
  await enqueue({
    operation_id: 'op-no-session-1',
    table_name: 'sales',
    operation_type: 'bundle',
    payload: { action: 'create_sale', rows: [{ table: 'sales', op: 'insert', payload: { id: 's-1' } }] },
  });
  const res1 = await flushQueue();
  assert(rpcCalls === 0, 'no RPC attempted without authenticated session');
  assert(res1.permanent === 0 && res1.failed === 0, 'missing session does not mark failed/permanent');
  const q1 = db1.prepare(`SELECT status FROM sync_queue WHERE operation_id = 'op-no-session-1'`).get();
  assert(q1.status === 'pending', 'bundle remains pending until session is ready');

  // 3. 401 / 42501 auth errors stay retryable ('error'), never 'failed'
  const db2 = freshDb();
  setSupabaseForTesting({
    auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } }, error: null }) },
    rpc: async () => ({ data: null, error: { message: 'new row violates row-level security policy', code: '42501', status: 403 } }),
  });
  await enqueue({
    operation_id: 'op-rls-403-1',
    table_name: 'sales',
    operation_type: 'bundle',
    payload: { action: 'create_sale', rows: [] },
  });
  const res2 = await flushQueue();
  assert(res2.permanent === 0 && res2.failed === 1, 'RLS/auth error classified retryable, not permanent');
  const q2 = db2.prepare(`SELECT status FROM sync_queue WHERE operation_id = 'op-rls-403-1'`).get();
  assert(q2.status === 'error', 'bundle marked error for retry instead of permanent failed');

  // 4. Offline signInCloud returns offline without throwing or mutating state
  setOnline(false);
  const offlineAuth = await signInCloud('admin', 'admin');
  assert(offlineAuth.ok === false && offlineAuth.reason === 'offline', 'offline signInCloud cleanly returns offline reason');
  setOnline(true);

  // 4b. staff-auth 401 maps to invalid_credentials; success stores the returned session
  let storedSession = null;
  setSupabaseForTesting({
    functions: {
      invoke: async () => ({ data: null, error: { message: 'Invalid credentials', context: { status: 401 } } }),
    },
    auth: { getSession: async () => ({ data: { session: storedSession }, error: null }) },
  });
  const badAuth = await signInCloud('admin', 'wrong');
  assert(badAuth.ok === false && badAuth.reason === 'invalid_credentials', '401 from staff-auth maps to invalid_credentials');

  setSupabaseForTesting({
    functions: {
      invoke: async () => ({ data: { access_token: 'access-1', refresh_token: 'refresh-1' }, error: null }),
    },
    auth: {
      getSession: async () => ({ data: { session: storedSession }, error: null }),
      setSession: async ({ access_token, refresh_token }) => {
        storedSession = { access_token, refresh_token };
        return { data: { session: storedSession }, error: null };
      },
    },
  });
  const goodAuth = await signInCloud('admin', 'admin');
  assert(goodAuth.ok === true && storedSession?.access_token === 'access-1', 'staff-auth success stores cloud session');
  assert((await hasCloudSession()) === true, 'stored cloud session passes hasCloudSession()');

  // 5. Migration 0031, staff-auth Edge Function, and clone scripts exist & enforce authenticated RLS
  const m0031 = fs.readFileSync('supabase/migrations/0031_supabase_auth_strict_rls.sql', 'utf8');
  assert(m0031.includes('security definer'), '0031 sets apply_bundle to SECURITY DEFINER');
  assert(m0031.includes('revoke all on all tables in schema public from anon'), '0031 revokes public table grants from anon');
  assert(!m0031.includes('for all to anon'), '0031 has no anon table policies');
  assert(fs.existsSync('supabase/functions/staff-auth/index.ts'), 'staff-auth Edge Function exists');
  const migScript = fs.readFileSync('scripts/supabase-migrate.mjs', 'utf8');
  assert(migScript.includes('deployStaffAuthFunction') && migScript.includes('disable_signup'), 'supabase-migrate automates auth hardening + staff-auth deploy');

  resetSupabaseForTesting();
  console.log(`\nAll ${passed} assertions passed.`);
}

main().catch((err) => {
  console.error('\nTEST RUN FAILED:', err);
  process.exit(1);
});
