/**
 * CLONE / SCHEMA PARITY GUARD — keeps fresh-clone provisioning reproducible (AGENTS.md §1.6).
 *
 * Verifies:
 *   1. `supabase/MASTER_SCHEMA.sql` embeds EVERY numbered migration verbatim (including latest).
 *   2. Latest migration is documented in `docs/NEW_CLONE_SETUP.md`, `supabase/SCHEMA.md`,
 *      and `docs/AUTH_SYSTEM_GUIDE.md`.
 *   3. Migration 0033 columns are mirrored in `src/data/localSchema.ts`.
 *
 * Run: npx tsx tests/cloneSchemaParity.test.mjs   (or: npm test)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MIGRATIONS_DIR = path.join(ROOT, 'supabase/migrations');
const migrations = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
assert.ok(migrations.length > 0, 'at least one migration exists');

const master = fs.readFileSync(path.join(ROOT, 'supabase/MASTER_SCHEMA.sql'), 'utf8');
for (const file of migrations) {
  const src = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8').trim();
  assert.ok(master.includes(`SOURCE: supabase/migrations/${file}`), `MASTER_SCHEMA embeds ${file}`);
  assert.ok(master.includes(src), `MASTER_SCHEMA content matches ${file} verbatim`);
}

const latest = migrations[migrations.length - 1];
const latestNumber = latest.slice(0, 4);
const cloneDoc = fs.readFileSync(path.join(ROOT, 'docs/NEW_CLONE_SETUP.md'), 'utf8');
const schemaDoc = fs.readFileSync(path.join(ROOT, 'supabase/SCHEMA.md'), 'utf8');
const authDoc = fs.readFileSync(path.join(ROOT, 'docs/AUTH_SYSTEM_GUIDE.md'), 'utf8');
const backupDoc = fs.readFileSync(path.join(ROOT, 'supabase/README.md'), 'utf8');
assert.ok(cloneDoc.includes(latest), `NEW_CLONE_SETUP mentions latest migration ${latest}`);
assert.ok(schemaDoc.includes(latestNumber), `SCHEMA.md documents latest migration ${latestNumber}`);
assert.ok(authDoc.includes(latest), `AUTH_SYSTEM_GUIDE mentions latest migration ${latest}`);
assert.ok(backupDoc.includes(latestNumber), `supabase/README mentions latest migration ${latestNumber}`);

const m0033 = fs.readFileSync(
  path.join(MIGRATIONS_DIR, '0033_actor_trace_and_sale_soft_delete.sql'),
  'utf8'
);
const localSchema = fs.readFileSync(path.join(ROOT, 'src/data/localSchema.ts'), 'utf8');
const columns = [
  ['sales', 'deleted_at'],
  ['sales', 'created_by_id'],
  ['sale_voids', 'voided_by_id'],
  ['sale_refunds', 'refunded_by_id'],
  ['sale_audit_log', 'performed_by_id'],
  ['inventory_ledger', 'actor_id'],
  ['payments', 'actor_id'],
  ['customer_ledger', 'actor_id'],
  ['expenses', 'actor_id'],
  ['purchase_records', 'actor_id'],
  ['purchase_records', 'reference_id'],
  ['price_history', 'actor_id'],
  ['variant_stock_history', 'cashier_id'],
];
for (const [table, column] of columns) {
  const sqlRe = new RegExp(
    `alter\\s+table\\s+(?:public\\.)?${table}\\s+add\\s+column\\s+if\\s+not\\s+exists\\s+${column}\\b`,
    'i'
  );
  assert.ok(sqlRe.test(m0033), `0033 adds ${table}.${column}`);
  assert.ok(
    localSchema.includes(`ALTER TABLE ${table} ADD COLUMN ${column} `),
    `localSchema migration mirrors ${table}.${column}`
  );
  assert.ok(schemaDoc.includes(column), `SCHEMA.md documents ${column}`);
}

console.log(`CLONE / SCHEMA PARITY — ${migrations.length} migrations mirrored verbatim, latest ${latest} documented.`);
console.log('All clone-schema parity checks passed.');
