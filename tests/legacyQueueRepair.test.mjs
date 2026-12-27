/**
 * LEGACY QUEUE ID REPAIR — old supplier payment bundles parked as failed because
 * `payments.id` was `sup_pay_...` (non-UUID) must self-heal: local row ID + queue payload
 * are rewritten atomically to a UUID and re-armed so the next flush drains them.
 *
 * Run: npx tsx tests/legacyQueueRepair.test.mjs   (or: npm test)
 */

import Database from 'better-sqlite3';
import { setLocalDbForTesting } from '../src/data/localDb.ts';
import { repairLegacyQueueIds } from '../src/data/queueIdRepair.ts';

function makeDriver(db) {
  const run = (sql, p = []) => { const i = db.prepare(sql).run(...(p ?? [])); return { rows: [], rowsAffected: i.changes }; };
  const tx = {
    execute: async (s, p = []) => run(s, p),
    query: async (s, p = []) => db.prepare(s).all(...(p ?? [])),
    queryOne: async (s, p = []) => db.prepare(s).get(...(p ?? [])) ?? null,
  };
  return {
    name: 'legacy-repair-test', platform: 'wasm', isOpen: true,
    async open() {}, async close() {},
    async execute(sql, p = []) { return run(sql, p); },
    async query(sql, p = []) { return db.prepare(sql).all(...(p ?? [])); },
    async queryOne(sql, p = []) { return db.prepare(sql).get(...(p ?? [])) ?? null; },
    async transaction(fn) {
      db.exec('BEGIN');
      try { const r = await fn(tx); db.exec('COMMIT'); return r; }
      catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    },
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let passed = 0;
const assert = (c, m) => { if (!c) throw new Error(`ASSERT FAILED: ${m}`); passed++; console.log(`  ok - ${m}`); };

function freshDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE suppliers (id TEXT PRIMARY KEY, operation_id TEXT UNIQUE, name TEXT, balance REAL, updated_at TEXT);
    CREATE TABLE payments (id TEXT PRIMARY KEY, operation_id TEXT UNIQUE, sale_id TEXT, mode_code TEXT,
      amount REAL, reference TEXT, created_at TEXT);
    CREATE TABLE purchase_records (id TEXT PRIMARY KEY, operation_id TEXT UNIQUE, notes TEXT, updated_at TEXT);
    CREATE TABLE sync_queue (operation_id TEXT PRIMARY KEY, table_name TEXT, operation_type TEXT,
      payload TEXT, status TEXT, retry_count INTEGER, last_error TEXT, created_at TEXT, updated_at TEXT);
  `);
  setLocalDbForTesting(makeDriver(db));
  return db;
}

async function main() {
  console.log('Legacy queue non-UUID ID repair');
  const db = freshDb();
  const oldId = 'sup_pay_supplier-1_1798325546789_xx3ub8k';
  const opId = 'op-supplier-payment-legacy';
  const now = new Date().toISOString();

  db.prepare(`INSERT INTO suppliers VALUES (?,?,?,?,?)`).run('supplier-1', 'op-sup', 'Supplier 1', 900, now);
  db.prepare(`INSERT INTO payments VALUES (?,?,?,?,?,?,?)`).run(oldId, 'op-pay-row', null, 'cash', -100, 'Supplier Payment: supplier-1', now);
  const payload = {
    action: 'supplier_payment',
    rows: [
      { table: 'suppliers', op: 'update', payload: { id: 'supplier-1', operation_id: 'op-sup-old', balance: 1000, updated_at: now } },
      { table: 'payments', op: 'insert', payload: { id: oldId, operation_id: 'op-pay-row', sale_id: null, mode_code: 'cash', amount: -100, reference: 'Supplier Payment: supplier-1' } },
    ],
  };
  db.prepare(`INSERT INTO sync_queue VALUES (?,?,?,?,?,?,?,?,?)`).run(
    opId, 'bundle', 'bundle', JSON.stringify(payload), 'failed', 1,
    `invalid input syntax for type uuid: "${oldId}"`, now, now
  );

  const repaired = await repairLegacyQueueIds();
  assert(repaired === 1, 'one legacy failed bundle repaired');
  const q = db.prepare(`SELECT * FROM sync_queue WHERE operation_id = ?`).get(opId);
  assert(q.status === 'pending', 'bundle re-armed as pending');
  assert(q.retry_count === 0 && q.last_error === null, 'error/retry state cleared');
  const newPayload = JSON.parse(q.payload);
  const payRow = newPayload.rows.find((r) => r.table === 'payments');
  const newId = payRow.payload.id;
  assert(UUID_RE.test(newId), 'payment payload ID is now a valid UUID');
  assert(newId !== oldId, 'legacy ID replaced');
  assert(UUID_RE.test(newId) && db.prepare(`SELECT COUNT(*) AS n FROM payments WHERE id = ?`).get(oldId).n === 0, 'local legacy payment row ID renamed (old gone)');
  assert(db.prepare(`SELECT COUNT(*) AS n FROM payments WHERE id = ?`).get(newId).n === 1, 'local payment row exists under new UUID');
  const supRow = newPayload.rows.find((r) => r.table === 'suppliers');
  assert(supRow.payload.balance === 900, 'stale supplier update snapshot refreshed to current balance');
  assert(supRow.payload.operation_id === 'op-sup-old', 'bundle row operation_id preserved');

  assert((await repairLegacyQueueIds()) === 0, 'repair is idempotent on second pass');

  console.log(`\nAll ${passed} assertions passed.`);
}

main().catch((err) => { console.error('\nTEST RUN FAILED:', err); process.exit(1); });
