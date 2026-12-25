/**
 * Supabase Auth + Strict RLS Guard & Offline Continuity Tests.
 *
 * Verifies:
 *   1. Strict RLS migration 0031 makes apply_bundle SECURITY DEFINER, revokes anon
 *      privileges/policies, locks infra tables to service_role, and restricts public
 *      business table reads to `authenticated`.
 *   2. Provisioning/migration scripts automate auth config + staff-auth Edge Function
 *      deployment for every clone with zero per-shop hardcoding.
 *   3. Sync worker treats auth/401/403/42501/PGRST301 errors as RETRYABLE (never parked as
 *      permanent failed bundles), preserving offline queue data.
 *   4. Missing/unauthenticated cloud session keeps bundles pending without burning retries.
 */

import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { setLocalDbForTesting } from '../src/data/localDb.ts';
import { setSupabaseForTesting } from '../src/data/supabaseClient.ts';
import { enqueue } from '../src/data/syncQueue.ts';
import { flushQueue } from '../src/data/syncWorker.ts';

const ROOT = process.cwd();
let passed = 0;
const assert = (cond, msg) => {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  passed++;
  console.log(`  ok - ${msg}`);
};

function setOnline(v) {
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: v }, configurable: true });
}

function makeDriver(db) {
  const run = (sql, p = []) => {
    const info = db.prepare(sql).run(...(p ?? []));
    return { rows: [], rowsAffected: info.changes };
  };
  const tx = {
    execute: async (sql, p = []) => run(sql, p),
    query: async (sql, p = []) => db.prepare(sql).all(...(p ?? [])),
    queryOne: async (sql, p = []) => db.prepare(sql).get(...(p ?? [])) ?? null,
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
        const res = await fn(tx);
        db.exec('COMMIT');
        return res;
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },
  };
}

function freshDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE sync_queue (
      operation_id TEXT PRIMARY KEY,
      table_name TEXT,
      operation_type TEXT,
      payload TEXT,
      status TEXT,
      retry_count INTEGER,
      last_error TEXT,
      created_at TEXT,
      updated_at TEXT
    );
  `);
  setLocalDbForTesting(makeDriver(db));
  return db;
}

async function testMigrationAndProvisioningContracts() {
  console.log('\n[1] Migration 0031 + Edge Function + clone automation contracts');
  const mig0031 = fs.readFileSync(path.join(ROOT, 'supabase/migrations/0031_supabase_auth_strict_rls.sql'), 'utf8');
  const edgeFn = fs.readFileSync(path.join(ROOT, 'supabase/functions/staff-auth/index.ts'), 'utf8');
  const migrateScript = fs.readFileSync(path.join(ROOT, 'scripts/supabase-migrate.mjs'), 'utf8');
  const masterSchema = fs.readFileSync(path.join(ROOT, 'supabase/MASTER_SCHEMA.sql'), 'utf8');

  assert(/security definer/i.test(mig0031), 'apply_bundle is SECURITY DEFINER in 0031');
  assert(/revoke all on schema public from anon/i.test(mig0031), 'public schema revoked from anon');
  assert(/revoke all on all tables in schema public from anon/i.test(mig0031), 'public tables revoked from anon');
  assert(/for select to authenticated/i.test(mig0031), 'authenticated SELECT policy enforced in 0031');
  assert(/service_role_read/i.test(mig0031), 'service_role policy enforced on infra tables');
  assert(/for all to anon/i.test(mig0031) === false, 'no permissive FOR ALL to anon in 0031');
  assert(/security definer/i.test(masterSchema), 'MASTER_SCHEMA.sql reflects SECURITY DEFINER apply_bundle');
  assert(/pbkdf2/i.test(edgeFn) && /auth\/v1\/admin\/users/i.test(edgeFn), 'staff-auth verifies PBKDF2 and provisions auth user');
  assert(!/tylhihxdenlpfncgcocj|totvogue/i.test(edgeFn), 'no per-shop hardcoded ref/name in staff-auth');
  assert(/deployStaffAuthFunction/i.test(migrateScript) && /ensureAuthConfig/i.test(migrateScript), 'migration runner automates auth config + staff-auth deploy');
}

async function testAuthErrorsRetryWithoutDataLoss() {
  console.log('\n[2] 401/403/42501 auth errors stay retryable (never parked as failed)');
  setOnline(true);
  const db = freshDb();
  setSupabaseForTesting({
    rpc: async () => ({ data: null, error: { message: 'JWT expired', code: 'PGRST301', status: 401 } }),
  });

  const opId = '11111111-1111-4111-8111-000000000099';
  await enqueue({
    operation_id: opId,
    table_name: 'sales',
    operation_type: 'bundle',
    payload: { action: 'create_sale', rows: [{ table: 'sales', op: 'insert', payload: { id: 's-99' } }] },
  });

  const out = await flushQueue();
  assert(out.permanent === 0, 'JWT/401 error never increments permanent failure count');
  assert(out.failed === 1, 'JWT/401 error counts as retryable failure');
  const qRow = db.prepare(`SELECT status, retry_count FROM sync_queue WHERE operation_id = ?`).get(opId);
  assert(qRow.status === 'error' && qRow.retry_count === 1, 'bundle stays queued for retry with retry_count=1');
}

async function testMissingCloudSessionLeavesQueueUntouched() {
  console.log('\n[3] Missing cloud session keeps local queue intact without burning retries');
  setOnline(true);
  const db = freshDb();
  setSupabaseForTesting({
    auth: { getSession: async () => ({ data: { session: null }, error: null }) },
    rpc: async () => { throw new Error('rpc must not run without cloud session'); },
  });

  const opId = '11111111-1111-4111-8111-000000000098';
  await enqueue({
    operation_id: opId,
    table_name: 'sales',
    operation_type: 'bundle',
    payload: { action: 'create_sale', rows: [{ table: 'sales', op: 'insert', payload: { id: 's-98' } }] },
  });

  const out = await flushQueue();
  assert(out.synced === 0 && out.permanent === 0 && out.failed === 0, 'flushQueue skips push cleanly when unauthenticated');
  const qRow = db.prepare(`SELECT status, retry_count FROM sync_queue WHERE operation_id = ?`).get(opId);
  assert(qRow.status === 'pending' && qRow.retry_count === 0, 'queued bundle remains pending with retry_count=0');
}

async function main() {
  console.log('Supabase Auth + Strict RLS Guard & Offline Continuity Tests');
  await testMigrationAndProvisioningContracts();
  await testAuthErrorsRetryWithoutDataLoss();
  await testMissingCloudSessionLeavesQueueUntouched();
  console.log(`\nAll ${passed} assertions passed.`);
}

main().catch((err) => { console.error('\nTEST RUN FAILED:', err); process.exit(1); });
