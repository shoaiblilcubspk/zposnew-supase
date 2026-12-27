/**
 * Pull sync — server → local mirror (the read side of cloud-direct sync).
 *
 * - Bootstrap: on a fresh device, pull ALL rows for every synced table into local SQLite.
 * - Incremental: thereafter pull only rows whose server `updated_at` (or `created_at` for
 *   append-only tables) is newer than the last cursor we stored per table.
 * - Conflict rule (Rule 8): server row wins; we mirror it verbatim (server clock authoritative).
 *   Append-only tables (Rule 7) are insert-or-ignore — history is never rewritten.
 *
 * Cursors live in a local-only `sync_pull_cursor` table. No Realtime subscriptions (Rule 2.10 §3).
 */

import { getSupabase } from './supabaseClient';
import { hasCloudSession, ensureCloudSession } from './cloudAuth';
import { localExecute, localQueryOne, runExclusiveTransaction, flushLocalDb } from './localDb';
import { SYNCED_TABLES, APPEND_ONLY_TABLES, type SyncedTable } from './localSchema';

const PAGE = 1000;
/** Re-pull a small window before the cursor so modest cross-device clock skew never permanently
 *  skips an append-only row (INSERT OR IGNORE dedupes, so overlap is harmless). */
const APPEND_ONLY_OVERLAP_MS = 5 * 60_000;

async function ensureCursorTable(): Promise<void> {
  await localExecute(`CREATE TABLE IF NOT EXISTS sync_pull_cursor (
    table_name TEXT PRIMARY KEY,
    last_synced_at TEXT NOT NULL
  );`);
}

async function getCursor(table: string): Promise<string | null> {
  const row = await localQueryOne<{ last_synced_at: string }>(
    `SELECT last_synced_at FROM sync_pull_cursor WHERE table_name = ?`, [table]
  );
  return row?.last_synced_at ?? null;
}

async function setCursor(table: string, ts: string): Promise<void> {
  await localExecute(
    `INSERT INTO sync_pull_cursor (table_name, last_synced_at) VALUES (?, ?)
     ON CONFLICT(table_name) DO UPDATE SET last_synced_at = excluded.last_synced_at`,
    [table, ts]
  );
}

/** Column used for incremental watermark: append-only uses created_at, others updated_at. */
function cursorColumn(table: SyncedTable): 'created_at' | 'updated_at' {
  return APPEND_ONLY_TABLES.includes(table) ? 'created_at' : 'updated_at';
}

/** Convert a Supabase row (JS values) into a positional param list + upsert SQL for a table. */
function buildUpsert(table: SyncedTable, row: Record<string, any>, appendOnly: boolean): { sql: string; params: any[] } {
  const cols = Object.keys(row);
  const placeholders = cols.map(() => '?').join(', ');
  const params = cols.map((c) => normalizeValue(row[c]));

  if (appendOnly) {
    // Never rewrite history: insert or ignore on primary key.
    return {
      sql: `INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`,
      params,
    };
  }
  // Server wins for synced rows, but use a proper UPSERT (not INSERT OR REPLACE which
  // deletes+reinserts) and never touch columns absent from the server payload.
  const updates = cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ');
  if (!updates) {
    return {
      sql: `INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`,
      params,
    };
  }
  return {
    sql: `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders}) ON CONFLICT(id) DO UPDATE SET ${updates}`,
    params,
  };
}

/** IDs with unsynced local mutations (pending/error/failed bundles) that pull MUST NOT clobber. */
async function getProtectedIds(table: SyncedTable): Promise<Set<string>> {
  const ids = new Set<string>();
  try {
    const rows = await runExclusiveTransaction(async (tx) =>
      tx.query<{ table_name: string; operation_type: string; payload: string }>(
        `SELECT table_name, operation_type, payload FROM sync_queue WHERE status IN ('pending','error','failed')`
      )
    );
    for (const q of rows || []) {
      let payload: any;
      try { payload = JSON.parse(q.payload); } catch { continue; }
      if (q.operation_type === 'bundle') {
        for (const r of (payload?.rows || [])) {
          if (r?.table === table && r?.payload?.id) ids.add(String(r.payload.id));
        }
      } else if (q.table_name === table && payload?.id) {
        ids.add(String(payload.id));
      }
    }
  } catch {}
  return ids;
}

/** Coerce JS/JSON values to SQLite-storable primitives (booleans->0/1, objects->JSON text). */
function normalizeValue(v: any): string | number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

async function pullTable(table: SyncedTable): Promise<number> {
  const supabase = getSupabase();
  const col = cursorColumn(table);
  const appendOnly = APPEND_ONLY_TABLES.includes(table);
  const cursor = await getCursor(table);
  const protectedIds = appendOnly ? new Set<string>() : await getProtectedIds(table);

  let pulled = 0;
  let from = 0;
  let maxTs = cursor;

  // Query watermark: append-only re-pulls a small overlap (clock-skew safe, dedup-ignored).
  let queryCursor = cursor;
  if (cursor && appendOnly) {
    const t = new Date(cursor).getTime() - APPEND_ONLY_OVERLAP_MS;
    if (Number.isFinite(t)) queryCursor = new Date(t).toISOString();
  }

  for (;;) {
    let q = supabase.from(table).select('*').order(col, { ascending: true }).range(from, from + PAGE - 1);
    if (queryCursor) q = q.gt(col, queryCursor);

    const { data, error } = await q;
    if (error) throw new Error(`pull ${table}: ${error.message}`);
    if (!data || data.length === 0) break;

    await runExclusiveTransaction(async (tx) => {
      for (const row of data) {
        const rowId = String((row as any).id ?? '');
        if (!appendOnly && rowId && protectedIds.has(rowId)) {
          // Keep the local unsynced edit; its bundle push will converge the server row,
          // and the cursor must still advance so we don't refetch this page forever.
          const rowTs = (row as any)[col];
          if (rowTs && (!maxTs || new Date(rowTs).getTime() > new Date(maxTs).getTime())) maxTs = rowTs;
          continue;
        }
        const { sql, params } = buildUpsert(table, row as Record<string, any>, appendOnly);
        await tx.execute(sql, params);
        const rowTs = (row as any)[col];
        if (rowTs && (!maxTs || new Date(rowTs).getTime() > new Date(maxTs).getTime())) {
          maxTs = rowTs;
        }
      }
    });

    pulled += data.length;
    if (data.length < PAGE) break;
    from += PAGE;
  }

  if (maxTs && maxTs !== cursor) {
    await setCursor(table, maxTs);
  } else if (!cursor) {
    await setCursor(table, new Date(0).toISOString());
  }
  return pulled;
}

async function ensureEpochTable(): Promise<void> {
  await localExecute(`CREATE TABLE IF NOT EXISTS sync_epoch (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    epoch INTEGER NOT NULL
  );`);
}

async function localHasMirrorData(): Promise<boolean> {
  for (const t of ['staff_users', 'products', 'sales', 'sync_queue']) {
    try {
      const row = await localQueryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`);
      if ((row?.n ?? 0) > 0) return true;
    } catch { /* table may not exist yet */ }
  }
  return false;
}

/**
 * Propagate an out-of-band cloud wipe to this device. Cloud-side resets bump
 * `sync_meta.reset_epoch`; when it differs from the local epoch (or this device has pre-epoch
 * local data), the stale local mirror + sync queue are dropped before pulling so old rows can
 * neither be displayed nor re-pushed. Offline/missing-table errors are ignored.
 */
async function resetLocalMirrorIfCloudReset(): Promise<boolean> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('sync_meta')
    .select('reset_epoch')
    .eq('id', 1)
    .maybeSingle();
  if (error || !data) return false;
  const serverEpoch = Number((data as any).reset_epoch ?? 0);
  await ensureCursorTable();
  await ensureEpochTable();
  const local = await localQueryOne<{ epoch: number }>(`SELECT epoch FROM sync_epoch WHERE id = 1`);
  const localEpoch = local ? Number(local.epoch) : null;

  const mismatch = localEpoch !== null && localEpoch !== serverEpoch;
  const preEpochStale = localEpoch === null && serverEpoch > 0 && (await localHasMirrorData());
  if (!mismatch && !preEpochStale) {
    if (localEpoch === null) {
      await localExecute(`INSERT OR REPLACE INTO sync_epoch (id, epoch) VALUES (1, ?)`, [serverEpoch]);
    }
    return false;
  }

  const tables = [...new Set<string>([...SYNCED_TABLES, 'sync_queue', 'sync_pull_cursor'])];
  await runExclusiveTransaction(async (tx) => {
    for (const t of tables) {
      try { await tx.execute(`DELETE FROM ${t}`); } catch { /* table may not exist locally */ }
    }
    await tx.execute(`INSERT OR REPLACE INTO sync_epoch (id, epoch) VALUES (1, ?)`, [serverEpoch]);
  });
  try { await flushLocalDb(); } catch { /* best-effort persist before reload */ }
  if (typeof window !== 'undefined') window.location.reload();
  return true;
}

/** Pull every synced table once. Returns per-table counts. */
export async function pullAll(): Promise<Record<string, number>> {
  // Strict RLS: cloud reads require an authenticated session. Surface a clear, actionable
  // state instead of a raw permission error (queue/local data remain untouched).
  if (!(await hasCloudSession()) && !(await ensureCloudSession())) {
    throw new Error('Cloud sign-in required — open Settings → Cloud Sync and sign in to resume sync.');
  }
  if (await resetLocalMirrorIfCloudReset()) return {};
  await ensureCursorTable();
  const result: Record<string, number> = {};
  // Pull tables with bounded concurrency so ~39 tables don't run as a strict one-by-one
  // network waterfall. Local writes inside pullTable are still serialized by the DB mutex.
  const CONCURRENCY = 5;
  const tables = [...SYNCED_TABLES];
  let next = 0;
  const worker = async () => {
    while (next < tables.length) {
      const table = tables[next++];
      result[table] = await pullTable(table);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tables.length) }, worker));
  return result;
}

/** True when the local mirror has never been bootstrapped (no cursors yet and no local data). */
export async function needsBootstrap(): Promise<boolean> {
  await ensureCursorTable();
  const row = await localQueryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM sync_pull_cursor`);
  if ((row?.n ?? 0) > 0) return false;

  // If local mirror already has users or products, we do NOT need a blocking bootstrap pull
  try {
    const hasUsers = await localQueryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM staff_users`);
    if ((hasUsers?.n ?? 0) > 0) return false;
    const hasProducts = await localQueryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM products`);
    if ((hasProducts?.n ?? 0) > 0) return false;
  } catch {
    // Tables might not exist yet
  }

  return true;
}

/** Drop all pull cursors and re-pull every table from scratch (recovery from drift). Local
 *  unsynced bundles in sync_queue are untouched, so nothing pending is lost. */
export async function forceFullResync(): Promise<Record<string, number>> {
  await ensureCursorTable();
  await localExecute(`DELETE FROM sync_pull_cursor`);
  return pullAll();
}
