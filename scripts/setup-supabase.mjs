/**
 * Automated Supabase Provisioning Script
 * Creates or configures a Supabase project in the region from SUPABASE_PROJECT_REGION
 * (default ap-south-1), provisions the private 'pos-backups' bucket + RLS policies,
 * records connection keys in .env.local, and runs the numbered migrations.
 * ZERO MANUAL DASHBOARD ACTIONS REQUIRED.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawnSync } from 'child_process';

const ENV_FILE = path.resolve(process.cwd(), '.env.local');
const API = 'https://api.supabase.com/v1';

function loadEnv() {
  if (!fs.existsSync(ENV_FILE)) return {};
  const lines = fs.readFileSync(ENV_FILE, 'utf8').split('\n');
  const env = {};
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx > 0) {
      env[trimmed.substring(0, idx).trim()] = trimmed.substring(idx + 1).trim();
    }
  }
  return env;
}

function updateEnv(updates) {
  let content = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8') : '';
  for (const [key, val] of Object.entries(updates)) {
    const regex = new RegExp(`^${key}=.*$`, 'm');
    if (regex.test(content)) {
      content = content.replace(regex, `${key}=${val}`);
    } else {
      content += `\n${key}=${val}`;
    }
  }
  fs.writeFileSync(ENV_FILE, content.trim() + '\n', 'utf8');
}

async function readJson(res, label) {
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) {
    const msg = typeof data === 'string' ? data : (data?.message || JSON.stringify(data));
    throw new Error(`${label} failed (HTTP ${res.status}): ${msg}`);
  }
  return data;
}

async function main() {
  const env = loadEnv();
  const mgmtKey = env.SUPABASE_MGMT_API_KEY;
  if (!mgmtKey) {
    console.error('ERROR: SUPABASE_MGMT_API_KEY not found in .env.local');
    process.exit(1);
  }
  const region = env.SUPABASE_PROJECT_REGION || 'ap-south-1';

  let projectRef = env.SUPABASE_REF;
  console.log(`[1/5] Checking project: ${projectRef || `Creating new project in ${region}...`}`);

  // 1. If no project ref, create a new project in the configured region.
  if (!projectRef) {
    const orgs = await readJson(
      await fetch(`${API}/organizations`, { headers: { Authorization: `Bearer ${mgmtKey}` } }),
      'List organizations'
    );
    if (!Array.isArray(orgs) || orgs.length === 0) {
      throw new Error('No Supabase organizations found for this token');
    }
    const orgId = orgs[0].id;
    const projectName = env.SUPABASE_PROJECT_NAME || `zaynahs-pos-${Date.now()}`;
    const dbPass = `${crypto.randomBytes(18).toString('base64url')}Aa1!`;

    const newProj = await readJson(
      await fetch(`${API}/projects`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${mgmtKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: projectName,
          organization_id: orgId,
          region,
          plan: 'free',
          db_pass: dbPass,
        }),
      }),
      'Create project'
    );
    projectRef = newProj.id;
    if (!projectRef) throw new Error('Create project returned no project id');
    console.log(`[Created] Project ID: ${projectRef} in ${region}`);
    updateEnv({
      SUPABASE_REF: projectRef,
      SUPABASE_DB_PASSWORD: dbPass,
      SUPABASE_PROJECT_REGION: region,
      SUPABASE_PROJECT_NAME: projectName,
    });

    // Wait for the project to become ACTIVE_HEALTHY before provisioning storage/policies.
    process.stdout.write('[wait] Project spinning up');
    let healthy = false;
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      try {
        const info = await readJson(
          await fetch(`${API}/projects/${projectRef}`, { headers: { Authorization: `Bearer ${mgmtKey}` } }),
          'Project status'
        );
        if (info?.status === 'ACTIVE_HEALTHY') { healthy = true; process.stdout.write(' healthy\n'); break; }
      } catch {}
      process.stdout.write('.');
    }
    if (!healthy) throw new Error('Project did not become ACTIVE_HEALTHY in time.');
  }

  // 2. Fetch Project Keys
  console.log(`[2/5] Fetching API keys for project ${projectRef}...`);
  const keys = await readJson(
    await fetch(`${API}/projects/${projectRef}/api-keys`, { headers: { Authorization: `Bearer ${mgmtKey}` } }),
    'Fetch API keys'
  );
  const anonKey = (Array.isArray(keys) ? keys : []).find(k => k.name === 'anon' || k.id === 'anon')?.api_key;
  const serviceKey = (Array.isArray(keys) ? keys : []).find(k => k.name === 'service_role' || k.id === 'service_role')?.api_key;
  if (!anonKey || !serviceKey) throw new Error('Failed to retrieve API keys');

  const projectUrl = `https://${projectRef}.supabase.co`;
  updateEnv({
    VITE_SUPABASE_URL: projectUrl,
    VITE_SUPABASE_ANON_KEY: anonKey,
    SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    SUPABASE_REF: projectRef,
    SUPABASE_PROJECT_REGION: region,
  });
  console.log(`[Configured] URL: ${projectUrl}`);

  // 3. Provision 'pos-backups' private Storage Bucket (idempotent).
  console.log(`[3/5] Ensuring 'pos-backups' storage bucket exists...`);
  const storageHeaders = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
  const bucketCheck = await fetch(`${projectUrl}/storage/v1/bucket/pos-backups`, { headers: storageHeaders });
  if (!bucketCheck.ok) {
    const bucketRes = await fetch(`${projectUrl}/storage/v1/bucket`, {
      method: 'POST',
      headers: { ...storageHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'pos-backups',
        name: 'pos-backups',
        public: false,
        file_size_limit: 52428800,
        allowed_mime_types: ['application/json', 'application/octet-stream', 'application/zip'],
      }),
    });
    if (!bucketRes.ok) {
      const text = await bucketRes.text();
      // Treat an already-exists race as success.
      if (!/already exists|duplicate/i.test(text)) {
        throw new Error(`Create bucket failed (HTTP ${bucketRes.status}): ${text}`);
      }
    }
  }
  console.log('[Bucket] Ready');

  // 4. Apply Storage Policies via Management API SQL (idempotent).
  console.log(`[4/5] Applying storage access policies...`);
  const policySql = `
    drop policy if exists "Allow Anon Read Backups"   on storage.objects;
    drop policy if exists "Allow Anon Upload Backups" on storage.objects;
    drop policy if exists "Allow Anon Update Backups" on storage.objects;
    drop policy if exists "Allow Anon Delete Backups" on storage.objects;
    drop policy if exists "pos_backups_read" on storage.objects;
    create policy "pos_backups_read" on storage.objects
      for select to authenticated using (bucket_id = 'pos-backups');
    drop policy if exists "pos_backups_insert" on storage.objects;
    create policy "pos_backups_insert" on storage.objects
      for insert to authenticated with check (bucket_id = 'pos-backups');
    drop policy if exists "pos_backups_update" on storage.objects;
    create policy "pos_backups_update" on storage.objects
      for update to authenticated using (bucket_id = 'pos-backups') with check (bucket_id = 'pos-backups');
    drop policy if exists "pos_backups_delete" on storage.objects;
    create policy "pos_backups_delete" on storage.objects
      for delete to authenticated using (bucket_id = 'pos-backups');
  `;
  await readJson(
    await fetch(`${API}/projects/${projectRef}/database/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${mgmtKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: policySql }),
    }),
    'Apply storage policies'
  );

  // 5. Apply all numbered migrations (idempotent).
  console.log('[5/5] Applying numbered migrations...');
  const migrateScript = path.resolve(process.cwd(), 'scripts/supabase-migrate.mjs');
  const result = spawnSync(process.execPath, [migrateScript], { stdio: 'inherit', env: process.env });
  if (result.status !== 0) throw new Error('Migration runner failed — see output above.');

  console.log('✅ ALL SUPABASE PROVISIONING COMPLETE (100% Automated via API)!');
}

main().catch(err => {
  console.error('Setup failed:', err.message);
  process.exit(1);
});
