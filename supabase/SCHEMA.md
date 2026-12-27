# Zaynahs POS — Supabase Master Schema (human-readable)

> **Source of truth for a fresh clone.** This doc mirrors the current DB state.
> The executable equivalent is [`MASTER_SCHEMA.sql`](./MASTER_SCHEMA.sql) — run that one
> file on an empty Supabase project to build everything (Rule 14). Migrations live in
> [`migrations/`](./migrations) and are applied in numeric order by
> `scripts/supabase-migrate.mjs`.

> **Current auth/RLS boundary (migration 0031):** `anon` schema/table/sequence/function/storage
> access is revoked; business tables allow `authenticated` `SELECT` only; all client writes go
> through the `SECURITY DEFINER` `apply_bundle` RPC; infra tables (`_migrations`,
> `bundle_operations`, `repair_quarantine`, `sequence_registry`) are `service_role` only;
> storage buckets are `authenticated` only; the `staff-auth` Edge Function mints the session
> from the synced `staff_users` PBKDF2 hash while local/offline login stays unchanged.

## Architecture rules recap (AGENTS.md Section 0)
- Supabase is the **single source of truth**. No P2P.
- **snake_case** everywhere (DB, payloads, local mirror).
- Every write carries a client-generated `operation_id` (UUID v4) — `UNIQUE` per table (Rule 4).
- **Append-only** ledgers are never overwritten (Rule 7); balances/stock are computed views.
- **Non-additive** rows use UPDATE keyed on `id`; server `updated_at` trigger gives
  authoritative conflict ordering (Rule 8).
- Every table has **RLS enabled + ≥1 policy** (Rule 5).
- Local SQLite mirrors this schema 1:1 (`src/data/localSchema.ts`, Rule 9).

## Conventions
| Concern | Choice |
|---|---|
| Primary key | `id uuid` |
| Idempotency | `operation_id uuid not null unique` |
| Money / quantity | `numeric` |
| Boolean flags | `integer` (0/1) — mirrors local SQLite 1:1 |
| Timestamps | `timestamptz`; `updated_at` forced to server clock via `set_updated_at()` trigger |
| Append-only tables | `created_at` only (no `updated_at`) |

## Tables

### Phase 1 — Core (0001)
- **store_settings** (single row): store identity (name/address/phone/email/website/logo),
  finance (tax_rate, tax_id, currency, country), invoice numbering (invoice_prefix,
  invoice_counter, invoice_pad_digits), PO numbering, retail/wholesale toggles,
  sound_enabled, allow_negative_stock, refund_approval_threshold, credit/split/extra-charge
  toggles. Non-additive.
- **receipt_settings** (single row): receipt layout (paper size, template, font/padding/offset,
  show-* toggles) + barcode-label layout (paper size, A4 columns/rows, show-* toggles, sizing).
  Non-additive.

### Phase 2 — Catalog (0002)
- **categories**: name, color, icon, active.
- **suppliers**: name, phone, email, address, balance, active.
- **products**: name, barcode, sku, category_id, supplier_id, cost_price, retail_price, stock
  (cache; authoritative stock = inventory_ledger), min_stock_alert, track_inventory, image_hash,
  is_service, require_serial, product_type, variants_json, variant_data_json, product_addons_json,
  expiry_date, expiry_alert_days, active, version.
- **product_variants**: product_id, name, sku, barcode, cost_price, retail_price, stock, active.
- **product_images**: product_id, image_hash, storage_path, mime_type, file_size (binary lives
  in Storage bucket `product-images`).
- **discounts**: name, description, type, value, conditions, min_amount, max_discount,
  valid_from/to/days, active, is_auto_apply.
- **bundles** / **bundle_items**: bundle deals with per-item quantities. `bundles.barcode`
  (migration 0024) makes a whole deal scannable/printable like a product.

### Phase 3 — Inventory (0003) — APPEND-ONLY
- **inventory_ledger**: product_id, variant_id, type (`IN|OUT|AUDIT|DAMAGE`), signed quantity,
  reference_type, reference_id, device_id, user_id, notes. Never edited.
- **current_stock** (VIEW): `SUM(quantity)` per product/variant.

### Phase (0027) — Barcode print tracking (APPEND-ONLY)
- **barcode_print_log**: product_id, variant_id, quantity, printed_by, device_id, note.
  Each confirmed print run appends one row per product via a single atomic bundle. Total
  printed per product = `SUM(quantity)`; `unprinted = max(0, received − printed)`. Replaces the
  old localStorage tracker so counts are accurate and converge across devices.

### Phase 4 — Sales (0004)
- **sales** (header, non-additive status/refunded_amount): invoice_number (unique), customer/
  salesman attribution, subtotal/discount/tax/extra/total/tendered/change, payment_method,
  status, refunded_amount, sale_type, sold_at.
- **sale_items** (APPEND-ONLY): sale_id, product_id, variant_id, name, quantity, unit_price,
  unit_cost, discount, total_price, notes.
- **sale_voids** (APPEND-ONLY): sale_id, reason, voided_by, device_id.
- **sale_refunds** (APPEND-ONLY): sale_id, amount, reason, refunded_by, device_id, items_json.
- **next_invoice_number()**: race-safe counter from store_settings.
- **create_sale_atomic(p_operation_id, p_sale, p_items)**: one transaction = sale + items +
  inventory OUT ledger rows; idempotent on `operation_id` (replay returns existing sale).

### Phase 5 — Payments & Customers (0005)
- **payment_modes** (config): code, name, is_active. Seeded: cash, card, bank, udhar.
- **payments** (APPEND-ONLY): sale_id, mode_code, amount, reference, device_id, user_id.
- **customers**: name, phone, email, address, credit_limit, current_balance (cache), active.
- **customer_ledger** (APPEND-ONLY): customer_id, type, signed amount, sale_id, payment_mode,
  notes. **customer_balances** (VIEW) = `SUM(amount)` per customer.

### Phase 6 — Expenses (0006)
- **expense_categories**: name (unique), active.
- **expenses**: title, category, amount, payment_mode, store_type, notes, user_id, device_id,
  spent_at.

### Phase 7 — Auth & Security (0007)
- **roles** (config): code, name, permissions (JSON text). Seeded: admin, manager, cashier,
  salesman.
- **staff_users**: username (unique), password_hash (PBKDF2 `salt:hash:fallback`, **never
  plaintext**), role, full_name, email, avatar, is_active, can_view_expiry, require_pin_on_sale.
  **Seeded default admin** (`admin`/`admin`) as a normal editable row.
- **audit_logs** (APPEND-ONLY): user_id, device_id, action, entity_type, entity_id, details.

### Phase 8 — RLS (0008, superseded by 0031)
- RLS enabled on all app tables. The original `*_all_access` policies for `anon` +
  `authenticated` were **removed by migration 0031**: business tables now have a
  `authenticated_read` SELECT policy + SELECT grant, with all writes through the
  `SECURITY DEFINER` `apply_bundle` RPC. `anon` has no grants or policies anywhere.
- Cloud authentication is a Supabase Auth session minted by the `staff-auth` Edge Function
  from the synced `staff_users` PBKDF2 hash; local/offline login still verifies in SQLite.

### Phase 9 — Storage (0009, tightened by 0031)
- Bucket **product-images** (private) with `authenticated`-only RLS policies scoped to the
  bucket. The old `anon` access and direct `next_invoice_number` / `create_sale_atomic` client
  EXECUTE grants were revoked by 0031.

### Atomic Action Bundles (0013, secured by 0031)
- **bundle_operations** (idempotency ledger): `operation_id` (PK), `action`, `result` (jsonb),
  `created_at`. RLS enabled; `service_role`-only policy + grants after 0031 (no client access).
- **apply_bundle(p_operation_id text, p_action text, p_rows jsonb) → jsonb**: applies a whole
  Atomic Action Bundle (AGENTS.md §1.5) in ONE transaction. Replays return the stored result
  (idempotent on `operation_id`). Per row: `delete` → DELETE by id; append-only table → INSERT
  … ON CONFLICT (operation_id) DO NOTHING (Rule 7); non-additive → INSERT … ON CONFLICT (id)
  DO UPDATE. Any row error rolls back the whole bundle → zero partial cloud rows. Table name is
  validated against existing `public` tables (infra deny-list excluded; future synced tables
  work with no RPC change). Since 0031 it is `SECURITY DEFINER` with
  `search_path = public, pg_temp` and EXECUTE granted only to `authenticated` + `service_role`.
- **0014**: delete op casts `id::text = $1` so it works for uuid and text primary keys
  (fixes SQLSTATE 42883 "uuid = text").
- **0016**: INSERT lists ONLY the payload's columns (`insert (cols) select cols from
  jsonb_populate_record`), so omitted columns keep their table DEFAULT instead of an explicit
  NULL — a partial insert (e.g. first settings save without `store_name`) no longer violates a
  NOT NULL default column.

### Soft-delete tombstones (0017)
- `deleted_at timestamptz` on **expenses**, **purchase_records**, **bundle_items** (the tables
  that were hard-deleted). Deletes are now an UPDATE that sets `deleted_at` (bumps the server
  `updated_at` trigger), so the pull cursor carries the tombstone to every device and local
  reads filter `WHERE deleted_at IS NULL`. No hard `DELETE` on synced tables — otherwise other
  devices never learn about the deletion. Tables with `active`/`is_active` already soft-delete.

### Per-user permissions (0018 → 0019)
- `staff_users.permissions` (TEXT, JSON) holds the per-user privilege map (canEditPrice,
  canEditProduct, canGiveDiscount, canDeleteSale, canViewProfit, canManageStock, canManagePO,
  canViewRecords, canEditSale, canViewExpiry, requirePinOnSale). Persisted + synced like any
  column; when a flag is absent the app falls back to the role default (no lockout). Stored as
  TEXT (not jsonb) so push/pull stay symmetric with the local SQLite TEXT mirror.

### Integration settings + future-proof apply_bundle (0020 → 0022)
- **integration_settings** (generic key/value): `id`, `operation_id`, `key_name` (unique),
  `key_value`, `metadata`, `updated_by`, `created_at`, `updated_at`. Holds third-party keys
  (e.g. Pexels `key_name='pexels_api_key'`), synced to all devices; readable by
  `authenticated` only and writable only via `apply_bundle` (0031).
- **apply_bundle (0021)** is now future-proof: instead of a hardcoded table allowlist it accepts
  any EXISTING `public` table except an infra deny-list (bundle_operations, repair_quarantine,
  _migrations, sync_pull_cursor, sync_queue). A new synced table works through bundles with no
  RPC change (AGENTS.md §1.5.12). Append-only classification stays explicit.

### Media library assets (0023)
- **media_assets** (soft-delete `deleted_at`): reusable images (uploads + Pexels picks). Columns:
  source, image_hash, pexels_id, photographer(+url), page_url, alt, avg_color, width/height, and
  src_* URLs. The link + credit are permanent; the local blob is a disposable cache. Synced;
  deduped by pexels_id. Used by the Media picker's "Search Pexels" tab.

### Bundle barcode (0024)
- **bundles.barcode** (+ `idx_bundles_barcode`): a bundle/deal can carry its own scannable
  barcode so one scan adds the whole deal to the cart (same expansion as tapping it), and a
  bundle label can be printed from Inventory → Barcode. Non-unique (product/bundle spaces may
  overlap; scan resolves product first, then bundle). Auto-generated on create if left blank.

### Server-authoritative sequence numbers (0025) — AGENTS.md §1.7.7
- **sequence_registry** (`table_name`, `column_name`): the generic registry of cross-device
  sequence columns. Seeded with `('sales','invoice_number')`; a new auto-numbered domain adds
  one row (no code). **apply_bundle (0025)** now tries the client's optimistic number first and,
  on a `unique_violation` of a registered column, re-allocates the next free value (max+1,
  prefix/pad preserved) in the SAME transaction, retries, and returns any change in
  `result.renumbered = [{table,id,column,old,new}]`. The sync worker patches the local row +
  store — so two offline devices that guessed the same invoice number both sync with distinct
  final numbers, zero error, zero data loss, and no permanent Failed bundle.

### Initial stock & edit procurement logs (0026)
- **purchase_records backfill (0026)**: creates a 'Stock IN' procurement log row for active products
  with existing stock where no purchase_record existed. Ensures Inventory History (`/inventory/history`)
  accurately shows total procurement and stock in. Product create/update bundles and variant edits now
  atomically record `purchase_records` alongside `inventory_ledger`.

### Barcode Print Tracking (0027) — APPEND-ONLY
- **barcode_print_log**: tracks printed barcode quantities per product/variant so "Auto-load Non-printed"
  can calculate exactly which items have pending labels. Atomically committed via bundle RPC.

### Store Phone Decimal Cleanup & Zero Restoration (0028)
- **store_settings.store_phone**: cleans trailing float decimals (`.0`) caused by numeric coercion
  and restores leading national zero for 10-digit mobile numbers. Protected in settingsService and mappers.

### Clone schema parity & security hardening (0029, 0030 & 0031)
- **products.topping_ids_json**: product→topping associations are now a synced column written
  inside the product create/update bundle (previously device localStorage only). Local schema
  mirrors the column + ALTER migration for existing databases; `productToppingsService` reads/writes
  the DB column (legacy localStorage values are only a read fallback).
- **Storage bucket `pos-backups`** (private) + scoped storage policies are provisioned by a
  numbered migration, so `supabase/migrations/*` alone (or `MASTER_SCHEMA.sql`) builds the complete
  schema including cloud/local backup support.
- **Supabase Auth + strict `authenticated`-only RLS (0031)**:
  - `apply_bundle` runs as `SECURITY DEFINER` with `set search_path = public, pg_temp` so all
    client writes flow through the single atomic bundle RPC while direct table
    `INSERT`/`UPDATE`/`DELETE` grants from `anon` and `authenticated` are revoked.
  - `anon` schema, table, sequence, and function privileges are revoked; business tables grant
    read/pull (`SELECT`) + RLS policy to `authenticated` only; infra tables (`_migrations`,
    `bundle_operations`, `repair_quarantine`, `sequence_registry`) are locked to `service_role`.
  - Storage buckets (`product-images` and `pos-backups`) allow `authenticated` role only.
  - `staff-auth` Edge Function (`supabase/functions/staff-auth/index.ts`) verifies `staff_users`
    PBKDF2 hashes server-side and mints a Supabase Auth session (`setSession` on client),
    deployed automatically by `scripts/supabase-migrate.mjs` alongside `disable_signup: true`.
  - `staff-auth` also accepts `{ staff_id, password_hash }` (synced-hash proof, compared
    timing-safe against the active cloud row) so an already-logged-in device restores its cloud
    session automatically via `ensureCloudSession()` on boot / pull / flush / hard refresh —
    no password prompt, while local offline login stays unchanged.

### Server-authoritative stock cache & auto cloud-session restore (0032)
- **`apply_bundle` stock recompute (0032)**: for every product that received an
  `inventory_ledger` row inside the bundle, the RPC recomputes
  `products.stock = COALESCE(SUM(inventory_ledger.quantity), 0)` in the same transaction.
  Concurrent offline devices that each cached their own stock value converge to the ledger
  truth; the `updated_at` trigger bumps server time so every device pulls the corrected cache
  (Rule 7: ledger is the source of truth, cache never drifts across devices).
- **Auto session restore client (`src/data/cloudAuth.ts`, `ensureCloudSession`)**: already
  authenticated local sessions restore the Supabase Auth session from the local staff row hash
  before push/pull/hard refresh, so existing devices recover cloud sync without re-login.
  - Local offline staff login (`staff_users.password_hash` PBKDF2) remains 100% functional
    without internet; queued local bundles wait cleanly when unauthenticated/offline and drain
    once a session is established.

#### Auto-provisioning for clone-ready auth
- `scripts/supabase-migrate.mjs` applies **0031**, then patches Supabase Auth config via the
  Management API (`disable_signup: true`, email sign-in enabled, anonymous sign-in disabled) and
  deploys `supabase/functions/staff-auth/index.ts` (`verify_jwt: false`). A fresh clone needs
  only `.env.local` + the migration command — zero dashboard clicks.
- `scripts/setup-supabase.mjs` provisions the private `pos-backups` bucket with
  `authenticated`-only policies before running the migration runner.

### Actor trace IDs & sale soft-delete tombstone (0033)
- **`sales.deleted_at`** (timestamptz, indexed): deletes are soft-delete tombstones
  (`status = 'deleted'` + `deleted_at`), so a deleted bill propagates to every device on pull
  (§1.7.5). All sale read queries filter `deleted_at IS NULL`. A refunded bill is tombstoned
  without re-restoring stock or re-reversing money; a partially-refunded bill reverses only
  the remaining unrefunded quantity/amount.
- **Actor id + real name on every write path**: new text columns
  `sales.created_by_id`, `sale_voids.voided_by_id`, `sale_refunds.refunded_by_id`,
  `sale_audit_log.performed_by_id`, `inventory_ledger.actor_id`, `payments.actor_id`,
  `customer_ledger.actor_id`, `expenses.actor_id`, `purchase_records.actor_id`,
  `purchase_records.reference_id`, `price_history.actor_id`,
  `variant_stock_history.cashier_id`. The client writes the logged-in staff UUID + display name
  inside the same atomic bundle; the existing name columns remain for display compatibility.
- **Supplier/customer payment UUID PKs**: caller references (e.g. `sup_pay_...`) are stored in
  `reference_id`/`reference`, never reused as a row `id` (cloud PKs are uuid), removing the
  `apply_bundle` 400 on supplier payments.

### Repair safety net (0015)
- **repair_quarantine**: `id`, `table_name`, `row_id`, `payload` (jsonb), `reason`, `created_at`.
  RLS enabled; `service_role`-only policy/grants since 0031. `scripts/repair-halfsaved.mjs` moves
  orphaned rows here (payload preserved) before removing them from live tables — nothing is
  ever silently deleted. Missing INITIAL/OUT ledger rows are reconstructed rather than
  quarantined. Supabase is the source of truth; the local SQLite mirror re-pulls after repair.

## Append-only tables (never UPDATE/DELETE)
`inventory_ledger`, `sale_items`, `sale_voids`, `sale_refunds`, `payments`, `customer_ledger`,
`audit_logs`, `stock_history`, `variant_stock_history`, `price_history`, `sale_audit_log`,
`barcode_print_log`.

## Module inventory checklist (plan Section 7) — all covered
Store identity ✅ · Products ✅ · Product images (Storage) ✅ · Categories ✅ · Bundles ✅ ·
Discounts ✅ · Suppliers ✅ · Inventory ledger ✅ · Sales/invoices ✅ · Voids ✅ · Refunds ✅ ·
Payments (cash/card/bank/credit) ✅ · Customers ✅ · Customer ledger ✅ · Expenses ✅ ·
Expense categories ✅ · Business/finance settings ✅ · Receipt/barcode layout ✅ ·
Staff users/roles ✅ · Audit logs ✅ · Local-only per-device settings (never synced) — in
localStorage/SQLite only (Rule 12).


### Catalog sync metadata & RPCs (0040-0043)
- Migrations `0040_catalog_metadata.sql` … `0043_catalog_sync_complete.sql` add shared catalog fields
  (`products` descriptions/compare_price/tags_json/store_slug/deleted_at, variant color/size/material/image/sort_order,
  category slug/parent/sort/description/image, `product_categories`, `channel_category_map`, `channel_media_map`,
  `variant_presets`), catalog sync RPCs (`catalog_product_upsert`, `catalog_variant_upsert`,
  `catalog_category_upsert`, `catalog_preset_upsert`, `catalog_image_register`), idempotency log,
  auto-mapping + catalog outbox triggers, and `channel_catalog_outbox_batch` (latest migration 0056).
