-- =============================================================================
-- 0033_actor_trace_and_sale_soft_delete.sql
--   Root-cause fixes:
--   1. Actor traceability: every append-only ledger/audit row carries BOTH the real
--      actor display name (`user_id` / `*_by` / `added_by` / `cashier_name`) and the
--      logged-in staff UUID (`actor_id` / `created_by_id` / `voided_by_id` /
--      `refunded_by_id` / `performed_by_id` / `cashier_id`). All *_by_id columns are
--      `text` so a missing/loose id can never cause a PostgREST 400.
--   2. Sale soft-delete tombstone: `sales.deleted_at` (Rule 1.7.5) so deleting a bill
--      propagates to every device on pull. Refunded/partially-refunded bills are
--      tombstoned without double-reversing stock or money.
--   3. Supplier/customer payment reference preserved separately from the UUID PK
--      (`purchase_records.reference_id`) so caller references (expense ids etc.) never
--      collide with primary keys.
-- =============================================================================

alter table public.sales                add column if not exists deleted_at      timestamptz;
alter table public.sales                add column if not exists created_by_id   text;
alter table public.sale_voids           add column if not exists voided_by_id    text;
alter table public.sale_refunds         add column if not exists refunded_by_id  text;
alter table public.sale_audit_log       add column if not exists performed_by_id text;
alter table public.inventory_ledger     add column if not exists actor_id        text;
alter table public.payments             add column if not exists actor_id        text;
alter table public.customer_ledger      add column if not exists actor_id        text;
alter table public.expenses             add column if not exists actor_id        text;
alter table public.purchase_records     add column if not exists actor_id        text;
alter table public.purchase_records     add column if not exists reference_id   text;
alter table public.price_history        add column if not exists actor_id        text;
alter table public.variant_stock_history add column if not exists cashier_id    text;

create index if not exists idx_sales_deleted_at on public.sales(deleted_at);
