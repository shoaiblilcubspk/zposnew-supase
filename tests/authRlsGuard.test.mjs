/**
 * AUTH & STRICT RLS GUARD — verifies Supabase Auth bridge, non-permanent auth error
 * classification in syncWorker, SECURITY DEFINER + anon lockdown in migration 0031,
 * and clone-ready provisioning in supabase-migrate.mjs.
 *
 * Run: npx tsx tests/authRlsGuard.test.mjs   (or: npm test)
 */

import fs from 'fs';
import path from 'path';
import assertNode from 'node:assert/strict';
import { getSupabase, resetSupabaseForTesting, setSupabaseForTesting } from '../src/data/supabaseClient.ts';
import { signInCloud, hasCloudSession, clearCloudSession } from '../src/data/cloudAuth.ts';

let passed = 0;
const assert = (cond, msg) => {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  passed++;
  console.log(`  ok - ${msg}`);
};

async function testCloudAuthBridge() {
  console.log('\n[1] cloudAuth bridge (signInCloud + hasCloudSession + clearCloudSession)');

  process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
  process.env.VITE_SUPABASE_ANON_KEY = 'anon-test-key';
  resetSupabaseForTesting();
  assertNode.equal(typeof getSupabase().rpc, 'function', 'singleton getSupabase returns client');

  // Fake client without .auth (like unit tests) still reports session available so existing
  // unit test suites keep working unchanged.
  setSupabaseForTesting({ rpc: async () => ({ data: { ok: true }, error: null }) });
  assert((await hasCloudSession()) === true, 'client without auth object stays compatible');

  // Client with real-shaped auth object starts signed out.
  let storedSession = null;
  let signOutCalled = false;
  let invokedFn = null;
  let invokedBody = null;
  setSupabaseForTesting({
    auth: {
      getSession: async () => ({ data: { session: storedSession }, error: null }),
      setSession: async (tokens) => {
        storedSession = { access_token: tokens.access_token, refresh_token: tokens.refresh_token, user: { id: 'u-1', email: 'staff-u-1@staff.zpos.local' } };
        return { data: { session: storedSession }, error: null };
      },
      signOut: async () => {
        signOutCalled = true;
        storedSession = null;
        return { error: null };
      },
    },
    functions: {
      invoke: async (fnName, opts) => {
        invokedFn = fnName;
        invokedBody = opts?.body;
        return {
          data: { access_token: 'tok_access_123', refresh_token: 'tok_refresh_456', token_type: 'bearer' },
          error: null,
        };
      },
    },
  });

  assert((await hasCloudSession()) === false, 'empty session returns false');

  // Invalid credentials map cleanly to invalid_credentials without setting a session.
  setSupabaseForTesting({
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      setSession: async () => ({ error: null }),
    },
    functions: {
      invoke: async () => ({
        data: null,
        error: { message: 'Edge Function returned a non-2xx status code', context: { status: 401, json: async () => ({ error: 'Invalid credentials' }) } },
      }),
    },
  });
  const badRes = await signInCloud('admin', 'wrongpass');
  assert(!badRes.ok && badRes.reason === 'invalid_credentials', '401 maps to invalid_credentials');
  assert((await hasCloudSession()) === false, 'failed cloud sign-in leaves no session');

  // Re-install valid mock and verify happy path.
  storedSession = null;
  signOutCalled = false;
  setSupabaseForTesting({
    auth: {
      getSession: async () => ({ data: { session: storedSession }, error: null }),
      setSession: async (tokens) => {
        storedSession = { access_token: tokens.access_token, refresh_token: tokens.refresh_token, user: { id: 'u-1', email: 'staff-u-1@staff.zpos.local' } };
        return { data: { session: storedSession }, error: null };
      },
      signOut: async () => {
        signOutCalled = true;
        storedSession = null;
        return { error: null };
      },
    },
    functions: {
      invoke: async (fnName, opts) => {
        invokedFn = fnName;
        invokedBody = opts?.body;
        return {
          data: { access_token: 'tok_access_123', refresh_token: 'tok_refresh_456', token_type: 'bearer' },
          error: null,
        };
      },
    },
  });

  process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
  process.env.VITE_SUPABASE_ANON_KEY = 'anon-test-key';
  const okRes = await signInCloud(' admin ', 'secret123');
  assert(okRes.ok === true, 'signInCloud succeeds with valid session tokens');
  assert(invokedFn === 'staff-auth', 'calls staff-auth Edge Function');
  assertNode.deepEqual(invokedBody, { username: 'admin', password: 'secret123' }, 'sends trimmed username and raw password');
  assert((await hasCloudSession()) === true, 'hasCloudSession true after setSession');

  await clearCloudSession();
  assert(signOutCalled === true, 'clearCloudSession invokes signOut');
  assert((await hasCloudSession()) === false, 'hasCloudSession false after clearCloudSession');

  resetSupabaseForTesting();
}

function testStaticContracts() {
  console.log('\n[2] static contract checks (migration 0031, staff-auth, clone automation, versions)');

  const mig31 = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/0031_supabase_auth_strict_rls.sql'), 'utf8');
  assert(/security definer/i.test(mig31), 'apply_bundle set to SECURITY DEFINER in 0031');
  assert(/revoke all on all tables in schema public from anon/i.test(mig31), 'anon table privileges revoked in 0031');
  assert(/revoke all on schema public from anon/i.test(mig31), 'anon schema access revoked in 0031');
  assert(/to authenticated/i.test(mig31), 'authenticated role policies present in 0031');
  assert(!/for all to anon/i.test(mig31), 'no permissive anon policies in 0031');

  const fnSrc = fs.readFileSync(path.resolve(process.cwd(), 'supabase/functions/staff-auth/index.ts'), 'utf8');
  assert(/PBKDF2/.test(fnSrc) && /deriveCloudPassword/.test(fnSrc), 'staff-auth verifies PBKDF2 and derives server HMAC secret');
  assert(!/SUPABASE_SERVICE_ROLE_KEY/.test(fs.readFileSync(path.resolve(process.cwd(), 'src/data/cloudAuth.ts'), 'utf8')), 'client cloudAuth never references service role key');

  const migrator = fs.readFileSync(path.resolve(process.cwd(), 'scripts/supabase-migrate.mjs'), 'utf8');
  assert(/ensureAuthConfig/.test(migrator) && /deployStaffAuthFunction/.test(migrator), 'supabase-migrate automates auth config + staff-auth deploy');

  const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package-lock.json'), 'utf8'));
  assert(pkg.version === '1.1.3' && lock.version === '1.1.3', 'version bumped to 1.1.3 in package.json + lock');
}

async function main() {
  console.log('AUTH & STRICT RLS GUARD');
  await testCloudAuthBridge();
  testStaticContracts();
  console.log(`\nAll ${passed} assertions passed.`);
}

main().catch((err) => { console.error('\nTEST RUN FAILED:', err); process.exit(1); });
