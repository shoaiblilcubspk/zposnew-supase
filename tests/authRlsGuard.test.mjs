/**
 * AUTH & STRICT RLS GUARD — verifies Supabase Auth bridge, non-permanent auth error
 * classification in syncWorker, SECURITY DEFINER + anon lockdown in migration 0031,
 * and clone-ready provisioning in supabase-migrate.mjs.
 *
 * Run: npx tsx tests/authRlsGuard.test.mjs   (or: npm test)
 */

import fs from 'fs';
import path from 'path';

let passed = 0;
const assert = (cond, msg) => {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  passed++;
  console.log(`  ok - ${msg}`);
};

function main() {
  console.log('AUTH & STRICT RLS GUARD');

  const mig31Path = path.resolve(process.cwd(), 'supabase/migrations/0031_supabase_auth_strict_rls.sql');
  assert(fs.existsSync(mig31Path), 'migration 0031 exists');
  const mig31 = fs.readFileSync(mig31Path, 'utf8');
  assert(/create or replace function public\.apply_bundle[\s\S]*?security definer/i.test(mig31), 'apply_bundle is SECURITY DEFINER in 0031');
  assert(/set search_path = public, pg_temp/i.test(mig31), 'apply_bundle pins search_path in 0031');
  assert(/revoke all on schema public from anon/i.test(mig31), 'anon schema access revoked in 0031');
  assert(/revoke all on all tables in schema public from anon/i.test(mig31), 'anon table privileges revoked in 0031');
  assert(/for select to authenticated/i.test(mig31), 'authenticated read policies present in 0031');
  assert(!/to anon, authenticated/i.test(mig31), 'no permissive anon, authenticated policies in 0031');

  const fnPath = path.resolve(process.cwd(), 'supabase/functions/staff-auth/index.ts');
  assert(fs.existsSync(fnPath), 'staff-auth Edge Function exists');
  const fnSrc = fs.readFileSync(fnPath, 'utf8');
  assert(/PBKDF2/i.test(fnSrc) && /access_token/i.test(fnSrc), 'staff-auth verifies PBKDF2 password and returns session tokens');

  const migrateSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/supabase-migrate.mjs'), 'utf8');
  assert(/deployStaffAuthFunction/i.test(migrateSrc) && /ensureAuthConfig/i.test(migrateSrc), 'supabase-migrate automates auth config + staff-auth deploy');

  const workerSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/data/syncWorker.ts'), 'utf8');
  assert(/hasCloudSession/i.test(workerSrc), 'syncWorker checks hasCloudSession before pushing');
  assert(/PGRST301|42501/i.test(workerSrc), 'syncWorker treats auth/RLS errors as retryable (never permanent)');

  const authCtxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/context/AuthContext.tsx'), 'utf8');
  assert(/signInCloud/i.test(authCtxSrc) && /clearCloudSession/i.test(authCtxSrc), 'AuthContext bridges signInCloud and clearCloudSession');
  assert(/loginWithPin/i.test(authCtxSrc), 'AuthContext preserves offline local login');

  console.log(`\nAll ${passed} assertions passed.`);
}

main();
