/**
 * Legacy queue ID repair — one-time idempotent migration for already-parked bundles.
 *
 * The old supplier ledger coordinator used caller reference keys (`sup_pay_<supplier>_...`)
 * as the `payments.id` primary key. Cloud PK columns are `uuid`, so those bundles failed with
 * `invalid input syntax for type uuid` and stayed parked forever even after the write path was
 * fixed to generate UUIDs. New writes are already correct; this repairs existing local rows
 * and their queued bundle payloads so they drain automatically on the next sync flush.
 *
 * Only unsynced local queue entries are touched (failed bundles roll back completely on the
 * server, so no cloud row exists for this ID). Local row primary keys are renamed atomically
 * with the queue payload; append-only history is never deleted or rewritten.
 */

import { runExclusiveTransaction } from './localDb';
import { SYNCED_TABLES } from './localSchema';
import { safeRandomUUID } from '../lib/crypto/uuid';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_PK_REPAIR_TABLES = new Set(['payments', 'purchase_records']);
const VALID_TABLES = new Set<string>(SYNCED_TABLES);

export async function repairLegacyQueueIds(): Promise<number> {
  let repairedBundles = 0;

  await runExclusiveTransaction(async (tx) => {
    const rows = await tx.query<{ operation_id: string; payload: string }>(
      `SELECT operation_id, payload FROM sync_queue
       WHERE operation_type = 'bundle' AND status IN ('pending', 'error', 'failed')`
    );

    for (const q of rows || []) {
      let payload: { action?: string; rows?: Array<{ table?: string; op?: string; payload?: any }> };
      try {
        payload = JSON.parse(q.payload);
      } catch {
        continue;
      }
      if (!Array.isArray(payload.rows)) continue;

      const insertIdsToRepair = payload.rows.filter((r) => {
        const table = String(r?.table || '');
        const id = r?.payload?.id;
        return (
          r?.op === 'insert' &&
          UUID_PK_REPAIR_TABLES.has(table) &&
          typeof id === 'string' &&
          id.length > 0 &&
          !UUID_RE.test(id)
        );
      });
      if (insertIdsToRepair.length === 0) continue;

      const renamed = new Map<string, string>(); // old id -> new UUID (per table)
      const renameKey = (table: string, oldId: string) => `${table}:${oldId}`;

      for (const r of insertIdsToRepair) {
        const table = String(r.table);
        const oldId = String(r.payload.id);
        const key = renameKey(table, oldId);
        let newId = renamed.get(key);
        if (!newId) {
          newId = safeRandomUUID();
          renamed.set(key, newId);
          const existing = await tx.queryOne<{ id: string }>(
            `SELECT id FROM ${table} WHERE id = ?`,
            [oldId]
          );
          if (existing) {
            await tx.execute(`UPDATE ${table} SET id = ? WHERE id = ?`, [newId, oldId]);
          }
        }
        r.payload.id = newId;
      }

      // Refresh stale non-additive row snapshots from current local truth (e.g. supplier
      // balance changed after the old bundle was parked). Keep the bundle's original
      // row-level operation_id so it remains consistent with the queued write.
      for (const r of payload.rows) {
        const table = String(r?.table || '');
        if (r?.op !== 'update' || !VALID_TABLES.has(table)) continue;
        const id = r?.payload?.id;
        if (typeof id !== 'string') continue;
        const current = await tx.queryOne<Record<string, any>>(
          `SELECT * FROM ${table} WHERE id = ?`,
          [id]
        );
        if (current) {
          r.payload = { ...current, operation_id: r.payload.operation_id };
        }
      }

      await tx.execute(
        `UPDATE sync_queue
           SET payload = ?, status = 'pending', retry_count = 0, last_error = NULL, updated_at = ?
         WHERE operation_id = ?`,
        [JSON.stringify(payload), new Date().toISOString(), q.operation_id]
      );
      repairedBundles++;
    }
  });

  return repairedBundles;
}
