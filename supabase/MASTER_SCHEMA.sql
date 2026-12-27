-- =============================================================================
-- ZAYNAHS POS — MASTER SCHEMA (GENERATED FROM ALL NUMBERED MIGRATIONS)
-- Run on a fresh/empty Supabase project to reproduce the full current schema.
-- =============================================================================

-- ####### SOURCE: supabase/migrations/0001_init_core_tables.sql #######
-- =============================================================================
-- 0001_init_core_tables.sql  —  Phase 1: Core Schema (Store Identity + Settings)
-- Supabase-only, cloud-direct, server-authoritative (AGENTS.md Section 0).
--
-- Conventions (apply to EVERY migration):
--   * snake_case everywhere (Rule 3).
--   * id            uuid primary key
--   * operation_id  uuid not null unique   (idempotency, Rule 4)
--   * money/qty     numeric
--   * boolean flags integer (0/1) to mirror the local SQLite schema 1:1 (Rule 9)
--   * timestamps    timestamptz; updated_at is forced to the SERVER clock (Rule 8)
-- =============================================================================

-- ---- Shared: server-clock updated_at trigger (Rule 8, non-additive tables) ----
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  if new.created_at is null then
    new.created_at := now();
  end if;
  return new;
end;
$$;

-- ---- store_settings (single row: store identity + finance/business rules) ----
create table if not exists public.store_settings (
  id                       uuid primary key,
  operation_id             uuid not null unique,
  store_name               text not null default 'Zaynahs POS',
  store_address            text not null default '',
  store_phone              text,
  store_email              text,
  store_website            text,
  store_logo               text,
  tax_rate                 numeric not null default 0,
  tax_id                   text,
  currency                 text not null default 'PKR',
  country                  text not null default 'PK',
  language                 text default 'en',
  business_type            text not null default 'general',
  invoice_prefix           text not null default 'INV-',
  invoice_counter          integer not null default 0,
  invoice_pad_digits       integer not null default 4,
  custom_receipt_number    integer not null default 0,
  po_prefix                text default 'PO-',
  po_counter               integer not null default 0,
  retail_enabled           integer not null default 1,
  wholesale_enabled        integer not null default 0,
  default_sale_type        text default 'retail',
  sound_enabled            integer not null default 1,
  allow_negative_stock     integer not null default 0,
  refund_approval_threshold numeric not null default 0,
  enable_credit_sales      integer not null default 0,
  cashier_can_credit       integer not null default 0,
  allow_credit_over_limit  integer not null default 0,
  enable_split_payment     integer not null default 1,
  enable_extra_charges     integer not null default 0,
  enable_purchase_orders   integer not null default 0,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

drop trigger if exists trg_store_settings_updated_at on public.store_settings;
create trigger trg_store_settings_updated_at
  before insert or update on public.store_settings
  for each row execute function public.set_updated_at();

-- ---- receipt_settings (single row: receipt + barcode-label layout) ----
create table if not exists public.receipt_settings (
  id                            uuid primary key,
  operation_id                  uuid not null unique,
  receipt_paper_size            text not null default '80mm',
  receipt_density               text not null default 'normal',
  receipt_template              text not null default 'modern',
  receipt_font_scale            numeric not null default 1,
  receipt_font_bold             integer not null default 0,
  receipt_font_weight           integer,
  receipt_padding_top           integer not null default 0,
  receipt_padding_bottom        integer not null default 0,
  receipt_padding_left          integer not null default 0,
  receipt_padding_right         integer not null default 0,
  receipt_offset_x              integer not null default 0,
  receipt_header_offset_x       integer,
  receipt_footer_offset_x       integer,
  receipt_header                text,
  receipt_footer                text,
  receipt_show_footer           integer not null default 1,
  receipt_show_logo             integer not null default 1,
  receipt_show_tax              integer not null default 1,
  receipt_show_discount         integer not null default 1,
  receipt_show_store_name       integer not null default 1,
  receipt_show_store_address    integer not null default 1,
  receipt_show_store_phone      integer not null default 1,
  receipt_show_store_email      integer not null default 0,
  receipt_show_customer_name    integer not null default 1,
  receipt_show_customer_phone   integer not null default 1,
  receipt_show_notes            integer not null default 1,
  receipt_show_barcode          integer not null default 0,
  receipt_show_delivery_address integer not null default 0,
  receipt_show_qr_code          integer not null default 0,
  barcode_paper_size            text default 'Thermal-40x30',
  barcode_a4_columns            integer,
  barcode_a4_rows               integer,
  barcode_show_price            integer default 1,
  barcode_show_name             integer default 1,
  barcode_show_sku              integer default 0,
  barcode_show_category         integer default 0,
  barcode_show_barcode          integer default 1,
  barcode_show_qr               integer default 0,
  barcode_scale                 numeric,
  barcode_height                integer,
  barcode_padding               integer,
  barcode_border                integer default 0,
  barcode_qr_size               integer,
  barcode_name_lines            integer,
  barcode_font_size             integer,
  barcode_content_scale         numeric,
  barcode_margin_x              integer,
  barcode_margin_y              integer,
  barcode_gap_x                 integer,
  barcode_gap_y                 integer,
  barcode_bar_width             numeric,
  created_at                    timestamptz not null default now(),
  updated_at                    timestamptz not null default now()
);

drop trigger if exists trg_receipt_settings_updated_at on public.receipt_settings;
create trigger trg_receipt_settings_updated_at
  before insert or update on public.receipt_settings
  for each row execute function public.set_updated_at();

-- ####### SOURCE: supabase/migrations/0002_products_inventory.sql #######
-- =============================================================================
-- 0002_products_inventory.sql  —  Phase 2: Products, Categories, Suppliers,
--   Discounts, Bundles, Variants, Product Images (metadata).
-- Non-additive tables: normal INSERT/UPDATE + operation_id idempotency (Rule 8).
-- =============================================================================

-- ---- categories ----
create table if not exists public.categories (
  id           uuid primary key,
  operation_id uuid not null unique,
  name         text not null,
  color        text,
  icon         text,
  active       integer not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
drop trigger if exists trg_categories_updated_at on public.categories;
create trigger trg_categories_updated_at before insert or update on public.categories
  for each row execute function public.set_updated_at();

-- ---- suppliers ----
create table if not exists public.suppliers (
  id           uuid primary key,
  operation_id uuid not null unique,
  name         text not null,
  phone        text,
  email        text,
  address      text,
  balance      numeric not null default 0,
  active       integer not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
drop trigger if exists trg_suppliers_updated_at on public.suppliers;
create trigger trg_suppliers_updated_at before insert or update on public.suppliers
  for each row execute function public.set_updated_at();

-- ---- products ----
create table if not exists public.products (
  id                 uuid primary key,
  operation_id       uuid not null unique,
  name               text not null,
  barcode            text,
  sku                text,
  category_id        uuid,
  supplier_id        uuid,
  cost_price         numeric not null default 0,
  retail_price       numeric not null default 0,
  stock              numeric not null default 0,
  min_stock_alert    numeric not null default 5,
  track_inventory    integer not null default 1,
  image_hash         text,
  is_service         integer not null default 0,
  require_serial     integer not null default 0,
  product_type       text not null default 'simple',
  variants_json      text,
  variant_data_json  text,
  product_addons_json text,
  expiry_date        text,
  expiry_alert_days  integer not null default 90,
  active             integer not null default 1,
  version            integer not null default 1,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists idx_products_barcode  on public.products(barcode);
create index if not exists idx_products_category  on public.products(category_id);
create index if not exists idx_products_name       on public.products(name);
drop trigger if exists trg_products_updated_at on public.products;
create trigger trg_products_updated_at before insert or update on public.products
  for each row execute function public.set_updated_at();

-- ---- product_variants ----
create table if not exists public.product_variants (
  id           uuid primary key,
  operation_id uuid not null unique,
  product_id   uuid not null,
  name         text not null,
  sku          text,
  barcode      text,
  cost_price   numeric,
  retail_price numeric,
  stock        numeric not null default 0,
  active       integer not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists idx_variants_product on public.product_variants(product_id);
drop trigger if exists trg_product_variants_updated_at on public.product_variants;
create trigger trg_product_variants_updated_at before insert or update on public.product_variants
  for each row execute function public.set_updated_at();

-- ---- product_images (metadata only; binary lives in Storage bucket product-images) ----
create table if not exists public.product_images (
  id           uuid primary key,
  operation_id uuid not null unique,
  product_id   uuid not null,
  image_hash   text not null,
  storage_path text not null,
  mime_type    text not null default 'image/webp',
  file_size    integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists idx_images_product on public.product_images(product_id);
drop trigger if exists trg_product_images_updated_at on public.product_images;
create trigger trg_product_images_updated_at before insert or update on public.product_images
  for each row execute function public.set_updated_at();

-- ---- discounts ----
create table if not exists public.discounts (
  id            uuid primary key,
  operation_id  uuid not null unique,
  name          text not null,
  description   text not null default '',
  type          text not null default 'percentage',
  value         numeric not null default 0,
  conditions    text not null default '[]',
  min_amount    numeric,
  max_discount  numeric,
  valid_from    text,
  valid_to      text,
  valid_days    text,
  active        integer not null default 1,
  is_auto_apply integer not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
drop trigger if exists trg_discounts_updated_at on public.discounts;
create trigger trg_discounts_updated_at before insert or update on public.discounts
  for each row execute function public.set_updated_at();

-- ---- bundles / bundle_items ----
create table if not exists public.bundles (
  id                uuid primary key,
  operation_id      uuid not null unique,
  name              text not null,
  description       text not null default '',
  discount_value    numeric not null default 0,
  discount_type     text not null default 'percentage',
  override_price    numeric,
  hide_item_prices  integer not null default 0,
  active            integer not null default 1,
  image             text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
drop trigger if exists trg_bundles_updated_at on public.bundles;
create trigger trg_bundles_updated_at before insert or update on public.bundles
  for each row execute function public.set_updated_at();

create table if not exists public.bundle_items (
  id           uuid primary key,
  operation_id uuid not null unique,
  bundle_id    uuid not null,
  product_id   uuid not null,
  quantity     numeric not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists idx_bundle_items_bundle on public.bundle_items(bundle_id);
drop trigger if exists trg_bundle_items_updated_at on public.bundle_items;
create trigger trg_bundle_items_updated_at before insert or update on public.bundle_items
  for each row execute function public.set_updated_at();

-- ####### SOURCE: supabase/migrations/0003_inventory_ledger.sql #######
-- =============================================================================
-- 0003_inventory_ledger.sql  —  Phase 3: Inventory Ledger (APPEND-ONLY, Rule 7)
--   type: IN | OUT | AUDIT | DAMAGE.  Current stock = SUM(quantity) VIEW.
--   Append-only tables carry created_at only (no updated_at) — history is never
--   rewritten. quantity is signed: IN/AUDIT-up = +, OUT/DAMAGE = -.
-- =============================================================================

create table if not exists public.inventory_ledger (
  id             uuid primary key,
  operation_id   uuid not null unique,
  product_id     uuid not null,
  variant_id     uuid,
  type           text not null,          -- IN | OUT | AUDIT | DAMAGE
  quantity       numeric not null,       -- signed
  reference_type text not null,          -- sale | return | purchase | adjustment | damage | initial
  reference_id   uuid,
  device_id      text,
  user_id        uuid,
  notes          text,
  created_at     timestamptz not null default now()
);
create index if not exists idx_inv_ledger_product on public.inventory_ledger(product_id);
create index if not exists idx_inv_ledger_ref     on public.inventory_ledger(reference_type, reference_id);
create index if not exists idx_inv_ledger_created on public.inventory_ledger(created_at);

-- Current stock per product = signed sum of all ledger rows (Rule 7: computed, never edited).
create or replace view public.current_stock as
select
  product_id,
  variant_id,
  coalesce(sum(quantity), 0) as stock
from public.inventory_ledger
group by product_id, variant_id;

-- ####### SOURCE: supabase/migrations/0004_sales_payments.sql #######
-- =============================================================================
-- 0004_sales_payments.sql  —  Phase 4: Sales, Invoices, Voids, Refunds
--   sales           : header (UPDATE-able status/refunded_amount) — has updated_at
--   sale_items      : APPEND-ONLY line items
--   sale_voids      : APPEND-ONLY void events
--   sale_refunds    : APPEND-ONLY refund events
--   Invoice number  : atomic via store_settings.invoice_counter inside the RPC.
--   create_sale_atomic: one transaction = sale + items + inventory OUT ledger rows,
--                       idempotent on p_operation_id (Rule 4).
-- =============================================================================

-- ---- sales (header) ----
create table if not exists public.sales (
  id              uuid primary key,
  operation_id    uuid not null unique,
  invoice_number  text not null unique,
  device_id       text,
  customer_id     uuid,
  customer_name   text,
  user_id         uuid,
  salesman_id     uuid,
  salesman_name   text,
  subtotal        numeric not null default 0,
  discount_amount numeric not null default 0,
  tax_amount      numeric not null default 0,
  extra_charges   numeric not null default 0,
  total_amount    numeric not null default 0,
  tendered_amount numeric not null default 0,
  change_amount   numeric not null default 0,
  payment_method  text not null default 'cash',
  status          text not null default 'completed',
  refunded_amount numeric not null default 0,
  sale_type       text not null default 'retail',
  notes           text,
  sold_at         timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists idx_sales_sold_at  on public.sales(sold_at);
create index if not exists idx_sales_customer on public.sales(customer_id);
drop trigger if exists trg_sales_updated_at on public.sales;
create trigger trg_sales_updated_at before insert or update on public.sales
  for each row execute function public.set_updated_at();

-- ---- sale_items (APPEND-ONLY) ----
create table if not exists public.sale_items (
  id           uuid primary key,
  operation_id uuid not null unique,
  sale_id      uuid not null,
  product_id   uuid,
  variant_id   uuid,
  name         text not null,
  quantity     numeric not null,
  unit_price   numeric not null,
  unit_cost    numeric not null default 0,
  discount     numeric not null default 0,
  total_price  numeric not null,
  notes        text,
  created_at   timestamptz not null default now()
);
create index if not exists idx_sale_items_sale on public.sale_items(sale_id);

-- ---- sale_voids (APPEND-ONLY) ----
create table if not exists public.sale_voids (
  id           uuid primary key,
  operation_id uuid not null unique,
  sale_id      uuid not null,
  reason       text,
  voided_by    uuid,
  device_id    text,
  created_at   timestamptz not null default now()
);

-- ---- sale_refunds (APPEND-ONLY) ----
create table if not exists public.sale_refunds (
  id           uuid primary key,
  operation_id uuid not null unique,
  sale_id      uuid not null,
  amount       numeric not null,
  reason       text,
  refunded_by  uuid,
  device_id    text,
  items_json   text,
  created_at   timestamptz not null default now()
);

-- ---- Atomic invoice-number allocator (race-safe, Section 3 note) ----
-- Increments store_settings.invoice_counter and returns the formatted number.
create or replace function public.next_invoice_number()
returns text
language plpgsql
as $$
declare
  v_prefix text;
  v_pad    integer;
  v_counter integer;
begin
  update public.store_settings
    set invoice_counter = invoice_counter + 1
  where id = (select id from public.store_settings order by created_at asc limit 1)
  returning invoice_prefix, invoice_pad_digits, invoice_counter
    into v_prefix, v_pad, v_counter;

  if v_counter is null then
    -- No store_settings row yet: fall back to a standalone counter.
    v_prefix := 'INV-';
    v_pad := 4;
    v_counter := (
      select coalesce(max((regexp_replace(invoice_number, '\D', '', 'g'))::bigint), 0) + 1
      from public.sales
    );
  end if;

  return v_prefix || lpad(v_counter::text, greatest(v_pad, 1), '0');
end;
$$;

-- ---- create_sale_atomic: sale + items + inventory OUT, idempotent on operation_id ----
create or replace function public.create_sale_atomic(
  p_operation_id uuid,
  p_sale         jsonb,
  p_items        jsonb
)
returns public.sales
language plpgsql
as $$
declare
  v_sale        public.sales;
  v_existing    public.sales;
  v_item        jsonb;
  v_invoice     text;
  v_sale_id     uuid := gen_random_uuid();
  v_track       boolean;
begin
  -- Idempotency guard (Rule 4): replay returns the already-created sale, no double post.
  select * into v_existing from public.sales where operation_id = p_operation_id;
  if found then
    return v_existing;
  end if;

  v_invoice := public.next_invoice_number();

  insert into public.sales (
    id, operation_id, invoice_number, device_id, customer_id, customer_name,
    user_id, salesman_id, salesman_name, subtotal, discount_amount, tax_amount,
    extra_charges, total_amount, tendered_amount, change_amount, payment_method,
    status, refunded_amount, sale_type, notes, sold_at
  ) values (
    v_sale_id, p_operation_id, v_invoice,
    p_sale->>'device_id',
    (p_sale->>'customer_id')::uuid,
    p_sale->>'customer_name',
    (p_sale->>'user_id')::uuid,
    (p_sale->>'salesman_id')::uuid,
    p_sale->>'salesman_name',
    coalesce((p_sale->>'subtotal')::numeric, 0),
    coalesce((p_sale->>'discount_amount')::numeric, 0),
    coalesce((p_sale->>'tax_amount')::numeric, 0),
    coalesce((p_sale->>'extra_charges')::numeric, 0),
    coalesce((p_sale->>'total_amount')::numeric, 0),
    coalesce((p_sale->>'tendered_amount')::numeric, 0),
    coalesce((p_sale->>'change_amount')::numeric, 0),
    coalesce(p_sale->>'payment_method', 'cash'),
    coalesce(p_sale->>'status', 'completed'),
    coalesce((p_sale->>'refunded_amount')::numeric, 0),
    coalesce(p_sale->>'sale_type', 'retail'),
    p_sale->>'notes',
    coalesce((p_sale->>'sold_at')::timestamptz, now())
  ) returning * into v_sale;

  -- Line items + inventory OUT ledger rows (only when tracked).
  for v_item in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb))
  loop
    insert into public.sale_items (
      id, operation_id, sale_id, product_id, variant_id, name,
      quantity, unit_price, unit_cost, discount, total_price, notes
    ) values (
      gen_random_uuid(),
      coalesce((v_item->>'operation_id')::uuid, gen_random_uuid()),
      v_sale_id,
      (v_item->>'product_id')::uuid,
      (v_item->>'variant_id')::uuid,
      v_item->>'name',
      coalesce((v_item->>'quantity')::numeric, 0),
      coalesce((v_item->>'unit_price')::numeric, 0),
      coalesce((v_item->>'unit_cost')::numeric, 0),
      coalesce((v_item->>'discount')::numeric, 0),
      coalesce((v_item->>'total_price')::numeric, 0),
      v_item->>'notes'
    );

    v_track := coalesce((v_item->>'track_inventory')::boolean, true);
    if v_track and (v_item->>'product_id') is not null then
      insert into public.inventory_ledger (
        id, operation_id, product_id, variant_id, type, quantity,
        reference_type, reference_id, device_id, user_id
      ) values (
        gen_random_uuid(),
        gen_random_uuid(),
        (v_item->>'product_id')::uuid,
        (v_item->>'variant_id')::uuid,
        'OUT',
        -1 * coalesce((v_item->>'quantity')::numeric, 0),   -- signed OUT
        'sale',
        v_sale_id,
        p_sale->>'device_id',
        (p_sale->>'user_id')::uuid
      );
    end if;
  end loop;

  return v_sale;
end;
$$;

-- ####### SOURCE: supabase/migrations/0005_customers_ledger.sql #######
-- =============================================================================
-- 0005_customers_ledger.sql  —  Phase 5: Payment Modes, Payments, Customers,
--   Customer Ledger.
--   payment_modes : non-additive (config)   — has updated_at
--   payments      : APPEND-ONLY             — created_at only
--   customers     : non-additive            — has updated_at
--   customer_ledger: APPEND-ONLY balance    — created_at only; balance = SUM view
-- =============================================================================

-- ---- payment_modes (config) ----
create table if not exists public.payment_modes (
  id           uuid primary key,
  operation_id uuid not null unique,
  code         text not null unique,
  name         text not null,
  is_active    integer not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
drop trigger if exists trg_payment_modes_updated_at on public.payment_modes;
create trigger trg_payment_modes_updated_at before insert or update on public.payment_modes
  for each row execute function public.set_updated_at();

-- Seed default modes (fixed operation_id for cross-device idempotency).
insert into public.payment_modes (id, operation_id, code, name, is_active, created_at, updated_at) values
  ('11111111-1111-4111-8111-000000000001','11111111-1111-4111-8111-a00000000001','cash','Cash',1,now(),now()),
  ('11111111-1111-4111-8111-000000000002','11111111-1111-4111-8111-a00000000002','card','Card',1,now(),now()),
  ('11111111-1111-4111-8111-000000000003','11111111-1111-4111-8111-a00000000003','bank','Bank Transfer',1,now(),now()),
  ('11111111-1111-4111-8111-000000000004','11111111-1111-4111-8111-a00000000004','udhar','Udhar / Credit',1,now(),now())
on conflict (id) do nothing;

-- ---- payments (APPEND-ONLY) ----
create table if not exists public.payments (
  id           uuid primary key,
  operation_id uuid not null unique,
  sale_id      uuid,
  mode_code    text not null,
  amount       numeric not null,
  reference    text,
  device_id    text,
  user_id      uuid,
  created_at   timestamptz not null default now()
);
create index if not exists idx_payments_sale on public.payments(sale_id);

-- ---- customers ----
create table if not exists public.customers (
  id              uuid primary key,
  operation_id    uuid not null unique,
  name            text not null,
  phone           text,
  email           text,
  address         text,
  credit_limit    numeric not null default 0,
  current_balance numeric not null default 0,
  active          integer not null default 1,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists idx_customers_phone on public.customers(phone);
drop trigger if exists trg_customers_updated_at on public.customers;
create trigger trg_customers_updated_at before insert or update on public.customers
  for each row execute function public.set_updated_at();

-- ---- customer_ledger (APPEND-ONLY; balance is a computed sum) ----
create table if not exists public.customer_ledger (
  id           uuid primary key,
  operation_id uuid not null unique,
  customer_id  uuid not null,
  type         text not null,        -- charge (credit sale) = +, payment/repayment = -
  amount       numeric not null,     -- signed
  sale_id      uuid,
  payment_mode text,
  notes        text,
  device_id    text,
  user_id      uuid,
  created_at   timestamptz not null default now()
);
create index if not exists idx_customer_ledger_cust on public.customer_ledger(customer_id);

-- Computed customer balance (Rule 7: never a directly-edited field).
create or replace view public.customer_balances as
select
  customer_id,
  coalesce(sum(amount), 0) as balance
from public.customer_ledger
group by customer_id;

-- ####### SOURCE: supabase/migrations/0006_expenses.sql #######
-- =============================================================================
-- 0006_expenses.sql  —  Phase 6: Expenses + Expense Categories (non-additive).
-- =============================================================================

create table if not exists public.expense_categories (
  id           uuid primary key,
  operation_id uuid not null unique,
  name         text not null unique,
  active       integer not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
drop trigger if exists trg_expense_categories_updated_at on public.expense_categories;
create trigger trg_expense_categories_updated_at before insert or update on public.expense_categories
  for each row execute function public.set_updated_at();

create table if not exists public.expenses (
  id           uuid primary key,
  operation_id uuid not null unique,
  title        text not null,
  category     text not null,
  amount       numeric not null,
  payment_mode text,
  store_type   text default 'retail',
  notes        text,
  user_id      uuid,
  device_id    text,
  spent_at     timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists idx_expenses_spent_at on public.expenses(spent_at);
drop trigger if exists trg_expenses_updated_at on public.expenses;
create trigger trg_expenses_updated_at before insert or update on public.expenses
  for each row execute function public.set_updated_at();

-- ####### SOURCE: supabase/migrations/0007_users_roles_security.sql #######
-- =============================================================================
-- 0007_users_roles_security.sql  —  Phase 7: Auth Rebuild (Section 6)
--   Simple username/password staff accounts. NO license keys, NO P2P pairing.
--   roles       : non-additive config
--   staff_users : non-additive; password_hash ONLY (PBKDF2 "salt:hash:fallback"),
--                 never plaintext. Seeded default admin/admin (a normal, editable row).
--   audit_logs  : APPEND-ONLY tamper-evident trail.
-- =============================================================================

-- ---- roles ----
create table if not exists public.roles (
  id           uuid primary key,
  operation_id uuid not null unique,
  code         text not null unique,
  name         text not null,
  permissions  text not null default '{}',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
drop trigger if exists trg_roles_updated_at on public.roles;
create trigger trg_roles_updated_at before insert or update on public.roles
  for each row execute function public.set_updated_at();

insert into public.roles (id, operation_id, code, name, permissions, created_at, updated_at) values
  ('22222222-2222-4222-8222-000000000001','22222222-2222-4222-8222-a00000000001','admin','Administrator','{"all":true}',now(),now()),
  ('22222222-2222-4222-8222-000000000002','22222222-2222-4222-8222-a00000000002','manager','Manager','{"sales":true,"inventory":true,"reports":true,"expenses":true,"customers":true}',now(),now()),
  ('22222222-2222-4222-8222-000000000003','22222222-2222-4222-8222-a00000000003','cashier','Cashier','{"sales":true,"customers":true}',now(),now()),
  ('22222222-2222-4222-8222-000000000004','22222222-2222-4222-8222-a00000000004','salesman','Salesman','{"sales":true}',now(),now())
on conflict (id) do nothing;

-- ---- staff_users ----
create table if not exists public.staff_users (
  id                  uuid primary key,
  operation_id        uuid not null unique,
  username            text not null unique,
  password_hash       text not null,
  role                text not null default 'cashier',
  full_name           text,
  email               text,
  avatar              text,
  is_active           integer not null default 1,
  can_view_expiry     integer not null default 1,
  require_pin_on_sale integer not null default 0,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists idx_staff_users_username on public.staff_users(username);
drop trigger if exists trg_staff_users_updated_at on public.staff_users;
create trigger trg_staff_users_updated_at before insert or update on public.staff_users
  for each row execute function public.set_updated_at();

-- Default admin (Section 6.1): username 'admin', password 'admin'.
-- Hash = PBKDF2-SHA256(100k, 32B) "salt:hash:fallback" — compatible with pinCrypto.ts.
-- This is a NORMAL, editable/deletable row (not hardcoded in app logic).
insert into public.staff_users (
  id, operation_id, username, password_hash, role, full_name,
  is_active, can_view_expiry, require_pin_on_sale, created_at, updated_at
) values (
  '33333333-3333-4333-8333-000000000001',
  '33333333-3333-4333-8333-a00000000001',
  'admin',
  '0123456789abcdef0123456789abcdef:ff4c24ac0f96496324ebdf9cc8cb881671120fae0bd19b6a3d5169c93c7c4983:bb70727b9b05956cf567bb836398104206ff7b6bfc768c3292e180a80b374390',
  'admin',
  'Administrator',
  1, 1, 0, now(), now()
) on conflict (id) do nothing;

-- ---- audit_logs (APPEND-ONLY) ----
create table if not exists public.audit_logs (
  id           uuid primary key,
  operation_id uuid not null unique,
  user_id      uuid,
  device_id    text,
  action       text not null,
  entity_type  text,
  entity_id    uuid,
  details      text,
  created_at   timestamptz not null default now()
);
create index if not exists idx_audit_logs_created on public.audit_logs(created_at);

-- ####### SOURCE: supabase/migrations/0008_rls_policies.sql #######
-- =============================================================================
-- 0008_rls_policies.sql  —  Phase 8: Row Level Security for EVERY table (Rule 5)
--
-- Single-shop model (not multi-tenant). Staff auth is APP-LEVEL (Section 6.5),
-- NOT Supabase Auth — the client talks to Supabase with the ANON key and no user
-- session. Therefore policies must grant the `anon` (and `authenticated`) roles
-- full CRUD so the cloud-direct sync works. The SERVICE ROLE key bypasses RLS.
--
-- ⚠️ SECURITY NOTE: because there is no per-user Supabase Auth session, anyone
--   holding the shipped ANON key can read/write these tables. This is acceptable
--   ONLY for the single-shop design. Follow-up hardening = device-level Supabase
--   Auth (Section 6.5) so `anon` can be revoked and policies tightened to
--   `auth.role() = 'authenticated'`.
--
-- Every RLS-enabled table below gets at least one explicit policy (Rule 5).
-- =============================================================================

do $$
declare
  t text;
  app_tables text[] := array[
    'store_settings','receipt_settings','categories','suppliers','products',
    'product_variants','product_images','discounts','bundles','bundle_items',
    'inventory_ledger','sales','sale_items','sale_voids','sale_refunds',
    'payment_modes','payments','customers','customer_ledger',
    'expense_categories','expenses','roles','staff_users','audit_logs'
  ];
begin
  foreach t in array app_tables loop
    execute format('alter table public.%I enable row level security;', t);
    -- Idempotent: drop then recreate the single all-access policy.
    execute format('drop policy if exists %I on public.%I;', t || '_all_access', t);
    execute format(
      'create policy %I on public.%I for all to anon, authenticated using (true) with check (true);',
      t || '_all_access', t
    );
  end loop;
end;
$$;

-- ---- Verification helper (Rule 5 / Phase 8): list RLS-on tables with ZERO policies.
-- Run manually after migrations; MUST return no rows.
--   select c.relname
--   from pg_class c
--   join pg_namespace n on n.oid = c.relnamespace
--   where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
--     and not exists (select 1 from pg_policy p where p.polrelid = c.oid);

-- ####### SOURCE: supabase/migrations/0009_storage_buckets.sql #######
-- =============================================================================
-- 0009_storage_buckets.sql  —  Phase 9: Storage bucket for product images + logo.
--   Bucket: product-images (private). Metadata (hash/path/mime/size) lives in the
--   product_images table (0002); the binary lives here. SHA-256 hash = object name
--   for content-addressed, dedup-friendly uploads (Section 2.8 intent, cloud-direct).
--   Access via ANON key (single-shop model, same rationale as 0008).
-- =============================================================================

insert into storage.buckets (id, name, public)
values ('product-images', 'product-images', false)
on conflict (id) do nothing;

-- storage.objects RLS policies scoped to the product-images bucket.
drop policy if exists "product_images_read"   on storage.objects;
drop policy if exists "product_images_insert" on storage.objects;
drop policy if exists "product_images_update" on storage.objects;
drop policy if exists "product_images_delete" on storage.objects;

create policy "product_images_read" on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'product-images');

create policy "product_images_insert" on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'product-images');

create policy "product_images_update" on storage.objects
  for update to anon, authenticated
  using (bucket_id = 'product-images')
  with check (bucket_id = 'product-images');

create policy "product_images_delete" on storage.objects
  for delete to anon, authenticated
  using (bucket_id = 'product-images');

-- Ensure the ANON/AUTHENTICATED roles can call the RPCs (PostgREST exposure).
grant execute on function public.next_invoice_number() to anon, authenticated;
grant execute on function public.create_sale_atomic(uuid, jsonb, jsonb) to anon, authenticated;

-- ####### SOURCE: supabase/migrations/0010_purchase_records.sql #######
-- =============================================================================
-- 0010_purchase_records.sql  —  Phase 10g: Purchase / Restock records.
--   Denormalized purchase-history log (stock-in bills, restocks, adjustments) shown in
--   inventory reports. Non-additive (editable/deletable); stock truth still lives in
--   inventory_ledger (Rule 7). Kept so no existing feature is dropped (plan Section 7).
-- =============================================================================

create table if not exists public.purchase_records (
  id            uuid primary key,
  operation_id  uuid not null unique,
  type          text not null default 'Stock IN',
  product_id    uuid,
  product_name  text not null default '',
  sku           text,
  variant_id    uuid,
  variant_label text,
  quantity      numeric not null default 0,
  cost_price    numeric not null default 0,
  retail_price  numeric,
  total_amount  numeric not null default 0,
  supplier      text,
  supplier_id   uuid,
  added_by      text,
  notes         text,
  purchased_at  timestamptz not null default now(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists idx_purchase_records_product on public.purchase_records(product_id);
create index if not exists idx_purchase_records_date on public.purchase_records(purchased_at);
drop trigger if exists trg_purchase_records_updated_at on public.purchase_records;
create trigger trg_purchase_records_updated_at before insert or update on public.purchase_records
  for each row execute function public.set_updated_at();

-- RLS (Rule 5) — same single-shop anon/authenticated policy pattern as 0008.
alter table public.purchase_records enable row level security;
drop policy if exists purchase_records_all_access on public.purchase_records;
create policy purchase_records_all_access on public.purchase_records
  for all to anon, authenticated using (true) with check (true);

-- ####### SOURCE: supabase/migrations/0011_history_and_features.sql #######
-- =============================================================================
-- 0011_history_and_features.sql  —  Phase 10m: preserve ALL history/feature data
--   (owner mandate: keep everything, remove nothing). Adds the tables that previously
--   lived only in Dexie so they now sync via Supabase like every other entity.
--   Append-only history: stock_history, variant_stock_history, price_history, sale_audit_log.
--   Config (editable): toppings, product_addons, salesmen, purchase_orders(+items).
-- =============================================================================

-- ---- stock_history (APPEND-ONLY product stock movement log) ----
create table if not exists public.stock_history (
  id            uuid primary key,
  operation_id  uuid not null unique,
  product_id    uuid not null,
  change_qty    numeric not null default 0,
  type          text not null default 'adjustment',
  reference_id  text,
  note          text,
  balance_after numeric,
  cashier_id    text,
  cashier_name  text,
  was_oversold  integer not null default 0,
  created_at    timestamptz not null default now()
);
create index if not exists idx_stock_history_product on public.stock_history(product_id);

-- ---- variant_stock_history (APPEND-ONLY) ----
create table if not exists public.variant_stock_history (
  id            uuid primary key,
  operation_id  uuid not null unique,
  product_id    uuid not null,
  variant_id    text,
  variant_label text,
  change_qty    numeric not null default 0,
  type          text not null default 'adjustment',
  reference_id  text,
  note          text,
  balance_after numeric,
  cashier_name  text,
  created_at    timestamptz not null default now()
);
create index if not exists idx_variant_stock_history_product on public.variant_stock_history(product_id);

-- ---- price_history (APPEND-ONLY price/cost change audit) ----
create table if not exists public.price_history (
  id           uuid primary key,
  operation_id uuid not null unique,
  product_id   uuid not null,
  old_price    numeric,
  new_price    numeric,
  old_cost     numeric,
  new_cost     numeric,
  changed_by   text,
  note         text,
  created_at   timestamptz not null default now()
);
create index if not exists idx_price_history_product on public.price_history(product_id);

-- ---- sale_audit_log (APPEND-ONLY tamper-evident sale actions) ----
create table if not exists public.sale_audit_log (
  id                uuid primary key,
  operation_id      uuid not null unique,
  sale_id           uuid,
  invoice_number    text,
  action            text not null,
  performed_by_name text,
  performed_by_role text,
  device_id         text,
  note              text,
  meta              text,
  created_at        timestamptz not null default now()
);
create index if not exists idx_sale_audit_log_sale on public.sale_audit_log(sale_id);

-- ---- toppings (config) ----
create table if not exists public.toppings (
  id           uuid primary key,
  operation_id uuid not null unique,
  name         text not null,
  price_small  numeric not null default 0,
  price_medium numeric not null default 0,
  price_large  numeric not null default 0,
  active       integer not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
drop trigger if exists trg_toppings_updated_at on public.toppings;
create trigger trg_toppings_updated_at before insert or update on public.toppings
  for each row execute function public.set_updated_at();

-- ---- product_addons (config: inventory-tracked linked add-ons) ----
create table if not exists public.product_addons (
  id               uuid primary key,
  operation_id     uuid not null unique,
  product_id       uuid not null,
  addon_product_id uuid,
  name             text not null default '',
  price            numeric not null default 0,
  max_qty          numeric not null default 1,
  active           integer not null default 1,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists idx_product_addons_product on public.product_addons(product_id);
drop trigger if exists trg_product_addons_updated_at on public.product_addons;
create trigger trg_product_addons_updated_at before insert or update on public.product_addons
  for each row execute function public.set_updated_at();

-- ---- salesmen (config) ----
create table if not exists public.salesmen (
  id           uuid primary key,
  operation_id uuid not null unique,
  name         text not null,
  phone        text,
  active       integer not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
drop trigger if exists trg_salesmen_updated_at on public.salesmen;
create trigger trg_salesmen_updated_at before insert or update on public.salesmen
  for each row execute function public.set_updated_at();

-- ---- purchase_orders + purchase_order_items (config) ----
create table if not exists public.purchase_orders (
  id           uuid primary key,
  operation_id uuid not null unique,
  po_number    text not null,
  supplier_id  uuid,
  status       text not null default 'draft',
  total_amount numeric not null default 0,
  notes        text,
  received_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
drop trigger if exists trg_purchase_orders_updated_at on public.purchase_orders;
create trigger trg_purchase_orders_updated_at before insert or update on public.purchase_orders
  for each row execute function public.set_updated_at();

create table if not exists public.purchase_order_items (
  id              uuid primary key,
  operation_id    uuid not null unique,
  purchase_order_id uuid not null,
  product_id      uuid,
  quantity        numeric not null default 0,
  received_qty    numeric not null default 0,
  cost_price      numeric,
  unit_price      numeric,
  is_received     integer not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists idx_po_items_po on public.purchase_order_items(purchase_order_id);
drop trigger if exists trg_po_items_updated_at on public.purchase_order_items;
create trigger trg_po_items_updated_at before insert or update on public.purchase_order_items
  for each row execute function public.set_updated_at();

-- ---- RLS (Rule 5) — single-shop anon/authenticated policy for every new table ----
do $$
declare
  t text;
  tbls text[] := array[
    'stock_history','variant_stock_history','price_history','sale_audit_log',
    'toppings','product_addons','salesmen','purchase_orders','purchase_order_items'
  ];
begin
  foreach t in array tbls loop
    execute format('alter table public.%I enable row level security;', t);
    execute format('drop policy if exists %I on public.%I;', t || '_all_access', t);
    execute format(
      'create policy %I on public.%I for all to anon, authenticated using (true) with check (true);',
      t || '_all_access', t
    );
  end loop;
end;
$$;

-- ####### SOURCE: supabase/migrations/0012_actor_columns_to_text.sql #######
-- =============================================================================
-- 0012_actor_columns_to_text.sql  —  Fix: actor/variant/reference id columns.
--   The app uses human/loose identifiers for "who did it" (e.g. 'system', 'cashier',
--   staff names) and for variant/reference ids that are not always UUIDs. These columns
--   were uuid, causing PostgREST 400s on insert. Convert them to text (uuid casts cleanly).
--   Real foreign keys (product_id, customer_id, supplier_id, sale_id, id, operation_id)
--   remain uuid.
-- =============================================================================

-- current_stock view depends on inventory_ledger columns — drop, alter, recreate.
drop view if exists public.current_stock;

alter table public.inventory_ledger  alter column user_id     type text using user_id::text;
alter table public.inventory_ledger  alter column variant_id  type text using variant_id::text;
alter table public.inventory_ledger  alter column reference_id type text using reference_id::text;

create or replace view public.current_stock as
select
  product_id,
  variant_id,
  coalesce(sum(quantity), 0) as stock
from public.inventory_ledger
group by product_id, variant_id;

alter table public.sales              alter column user_id     type text using user_id::text;
alter table public.sales              alter column salesman_id type text using salesman_id::text;

alter table public.sale_items         alter column variant_id  type text using variant_id::text;

alter table public.sale_voids         alter column voided_by   type text using voided_by::text;
alter table public.sale_refunds       alter column refunded_by type text using refunded_by::text;

alter table public.payments           alter column user_id     type text using user_id::text;

alter table public.customer_ledger    alter column user_id     type text using user_id::text;

alter table public.audit_logs         alter column user_id     type text using user_id::text;
alter table public.audit_logs         alter column entity_id   type text using entity_id::text;

alter table public.expenses           alter column user_id     type text using user_id::text;

alter table public.product_addons     alter column addon_product_id type text using addon_product_id::text;

-- ####### SOURCE: supabase/migrations/0013_bundle_operations.sql #######
-- 0013_bundle_operations.sql
-- PHASE 2 — Cloud atomicity for Atomic Action Bundles (AGENTS.md §1.5.4).
--
-- One bundle = ONE Postgres RPC (apply_bundle) running in a single transaction:
--   * All rows apply together or not at all — a server error rolls back the whole bundle.
--   * Idempotent on bundle_operations.operation_id — a replay returns the stored result
--     instead of erroring or duplicating.
--
-- The generic apply_bundle handles EVERY bundle (single- and multi-op) because the client
-- already builds fully-formed snake_case rows. Phase 3/4 add specialised RPCs
-- (create_sale_atomic, create_product_atomic) for actions needing server-authoritative logic;
-- those will also record into bundle_operations for the same idempotency guarantee.
--
-- Safe on existing data: additive only (new table + new function). Nothing dropped/altered.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Idempotency ledger
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.bundle_operations (
  operation_id text primary key,
  action       text not null,
  result       jsonb,
  created_at   timestamptz not null default now()
);

alter table public.bundle_operations enable row level security;

drop policy if exists bundle_operations_all on public.bundle_operations;
create policy bundle_operations_all on public.bundle_operations
  for all to anon, authenticated using (true) with check (true);

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Generic atomic bundle applier
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.apply_bundle(
  p_operation_id text,
  p_action       text,
  p_rows         jsonb
) returns jsonb
language plpgsql
as $$
declare
  -- Allowlist mirrors SYNCED_TABLES (localSchema.ts). Only these tables may be written.
  v_allowed text[] := array[
    'store_settings','receipt_settings','categories','suppliers','products',
    'product_variants','product_images','discounts','bundles','bundle_items',
    'inventory_ledger','sales','sale_items','sale_voids','sale_refunds',
    'payment_modes','payments','customers','customer_ledger',
    'expense_categories','expenses','purchase_records','roles','staff_users','audit_logs',
    'stock_history','variant_stock_history','price_history','sale_audit_log',
    'toppings','product_addons','salesmen','purchase_orders','purchase_order_items'
  ];
  -- Append-only tables (APPEND_ONLY_TABLES) never UPDATE/DELETE; conflict on operation_id.
  v_append_only text[] := array[
    'inventory_ledger','sale_items','sale_voids','sale_refunds',
    'payments','customer_ledger','audit_logs',
    'stock_history','variant_stock_history','price_history','sale_audit_log'
  ];
  v_existing   jsonb;
  v_found      boolean;
  v_row        jsonb;
  v_table      text;
  v_op         text;
  v_payload    jsonb;
  v_set        text;
  v_count      integer := 0;
  v_result     jsonb;
begin
  -- Idempotent replay: if this action already ran, return the original stored result.
  select true, result into v_found, v_existing
    from public.bundle_operations where operation_id = p_operation_id;
  if v_found then
    return coalesce(v_existing, jsonb_build_object('replayed', true));
  end if;

  -- Apply every row inside THIS function's single transaction.
  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_table   := v_row->>'table';
    v_op      := v_row->>'op';
    v_payload := v_row->'payload';

    if v_table is null or not (v_table = any(v_allowed)) then
      raise exception 'apply_bundle: table % not allowed', v_table;
    end if;
    if v_payload is null then
      raise exception 'apply_bundle: null payload for table %', v_table;
    end if;

    if v_op = 'delete' then
      execute format('delete from public.%I where id = $1', v_table)
        using (v_payload->>'id');

    elsif v_table = any(v_append_only) then
      -- Immutable history: insert, and on replay never rewrite (conflict on operation_id).
      execute format(
        'insert into public.%I select * from jsonb_populate_record(null::public.%I, $1)
           on conflict (operation_id) do nothing', v_table, v_table)
        using v_payload;

    else
      -- Non-additive: upsert on the stable PK; update only the columns present in payload.
      select string_agg(format('%I = excluded.%I', k, k), ', ')
        into v_set
        from jsonb_object_keys(v_payload) k
        where k <> 'id';

      if v_set is null then
        execute format(
          'insert into public.%I select * from jsonb_populate_record(null::public.%I, $1)
             on conflict (id) do nothing', v_table, v_table)
          using v_payload;
      else
        execute format(
          'insert into public.%I select * from jsonb_populate_record(null::public.%I, $1)
             on conflict (id) do update set %s', v_table, v_table, v_set)
          using v_payload;
      end if;
    end if;

    v_count := v_count + 1;
  end loop;

  v_result := jsonb_build_object('ok', true, 'action', p_action, 'rows_applied', v_count);

  -- Record the action for idempotency. If a concurrent replay already inserted it, keep theirs.
  insert into public.bundle_operations (operation_id, action, result)
    values (p_operation_id, p_action, v_result)
    on conflict (operation_id) do nothing;

  return v_result;
end;
$$;

grant execute on function public.apply_bundle(text, text, jsonb) to anon, authenticated;

-- ####### SOURCE: supabase/migrations/0014_apply_bundle_delete_fix.sql #######
-- 0014_apply_bundle_delete_fix.sql
-- FIX: apply_bundle delete op failed with SQLSTATE 42883 ("operator does not exist: uuid = text")
-- because the row id was passed as text against a uuid `id` column. Cast both sides to text so
-- the generic applier works for uuid AND text primary keys. Everything else is unchanged from
-- 0013. Safe/additive: CREATE OR REPLACE of the function only.

create or replace function public.apply_bundle(
  p_operation_id text,
  p_action       text,
  p_rows         jsonb
) returns jsonb
language plpgsql
as $$
declare
  v_allowed text[] := array[
    'store_settings','receipt_settings','categories','suppliers','products',
    'product_variants','product_images','discounts','bundles','bundle_items',
    'inventory_ledger','sales','sale_items','sale_voids','sale_refunds',
    'payment_modes','payments','customers','customer_ledger',
    'expense_categories','expenses','purchase_records','roles','staff_users','audit_logs',
    'stock_history','variant_stock_history','price_history','sale_audit_log',
    'toppings','product_addons','salesmen','purchase_orders','purchase_order_items'
  ];
  v_append_only text[] := array[
    'inventory_ledger','sale_items','sale_voids','sale_refunds',
    'payments','customer_ledger','audit_logs',
    'stock_history','variant_stock_history','price_history','sale_audit_log'
  ];
  v_existing   jsonb;
  v_found      boolean;
  v_row        jsonb;
  v_table      text;
  v_op         text;
  v_payload    jsonb;
  v_set        text;
  v_count      integer := 0;
  v_result     jsonb;
begin
  select true, result into v_found, v_existing
    from public.bundle_operations where operation_id = p_operation_id;
  if v_found then
    return coalesce(v_existing, jsonb_build_object('replayed', true));
  end if;

  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_table   := v_row->>'table';
    v_op      := v_row->>'op';
    v_payload := v_row->'payload';

    if v_table is null or not (v_table = any(v_allowed)) then
      raise exception 'apply_bundle: table % not allowed', v_table;
    end if;
    if v_payload is null then
      raise exception 'apply_bundle: null payload for table %', v_table;
    end if;

    if v_op = 'delete' then
      -- Cast both sides to text so uuid and text primary keys both work (fixes 42883).
      execute format('delete from public.%I where id::text = $1', v_table)
        using (v_payload->>'id');

    elsif v_table = any(v_append_only) then
      execute format(
        'insert into public.%I select * from jsonb_populate_record(null::public.%I, $1)
           on conflict (operation_id) do nothing', v_table, v_table)
        using v_payload;

    else
      select string_agg(format('%I = excluded.%I', k, k), ', ')
        into v_set
        from jsonb_object_keys(v_payload) k
        where k <> 'id';

      if v_set is null then
        execute format(
          'insert into public.%I select * from jsonb_populate_record(null::public.%I, $1)
             on conflict (id) do nothing', v_table, v_table)
          using v_payload;
      else
        execute format(
          'insert into public.%I select * from jsonb_populate_record(null::public.%I, $1)
             on conflict (id) do update set %s', v_table, v_table, v_set)
          using v_payload;
      end if;
    end if;

    v_count := v_count + 1;
  end loop;

  v_result := jsonb_build_object('ok', true, 'action', p_action, 'rows_applied', v_count);

  insert into public.bundle_operations (operation_id, action, result)
    values (p_operation_id, p_action, v_result)
    on conflict (operation_id) do nothing;

  return v_result;
end;
$$;

grant execute on function public.apply_bundle(text, text, jsonb) to anon, authenticated;

-- ####### SOURCE: supabase/migrations/0015_repair_quarantine.sql #######
-- 0015_repair_quarantine.sql
-- Safety net for the repair script (Phase 6). Half-saved / orphaned rows are moved HERE
-- instead of being silently deleted, so nothing is ever lost and an admin can review/restore.
-- Additive only. Supabase is the source of truth; the local SQLite mirror re-pulls after repair.

create table if not exists public.repair_quarantine (
  id           uuid primary key default gen_random_uuid(),
  table_name   text not null,
  row_id       text,
  payload      jsonb not null,
  reason       text not null,
  created_at   timestamptz not null default now()
);

alter table public.repair_quarantine enable row level security;

drop policy if exists repair_quarantine_all on public.repair_quarantine;
create policy repair_quarantine_all on public.repair_quarantine
  for all to anon, authenticated using (true) with check (true);

-- ####### SOURCE: supabase/migrations/0016_apply_bundle_insert_defaults.sql #######
-- 0016_apply_bundle_insert_defaults.sql
-- FIX (permanent, all tables): partial INSERT payloads must respect column DEFAULTS.
-- Before: `insert ... select * from jsonb_populate_record(null::t, payload)` forced EVERY
-- omitted column to an explicit NULL, so a NOT NULL column WITH a default (e.g.
-- store_settings.store_name default 'Zaynahs POS') failed with a not-null violation on the
-- first partial settings save. Now we insert ONLY the columns present in the payload, so
-- omitted columns fall back to their table default. Delete/update behaviour unchanged.
-- Safe/additive: CREATE OR REPLACE of the function only.

create or replace function public.apply_bundle(
  p_operation_id text,
  p_action       text,
  p_rows         jsonb
) returns jsonb
language plpgsql
as $$
declare
  v_allowed text[] := array[
    'store_settings','receipt_settings','categories','suppliers','products',
    'product_variants','product_images','discounts','bundles','bundle_items',
    'inventory_ledger','sales','sale_items','sale_voids','sale_refunds',
    'payment_modes','payments','customers','customer_ledger',
    'expense_categories','expenses','purchase_records','roles','staff_users','audit_logs',
    'stock_history','variant_stock_history','price_history','sale_audit_log',
    'toppings','product_addons','salesmen','purchase_orders','purchase_order_items'
  ];
  v_append_only text[] := array[
    'inventory_ledger','sale_items','sale_voids','sale_refunds',
    'payments','customer_ledger','audit_logs',
    'stock_history','variant_stock_history','price_history','sale_audit_log'
  ];
  v_existing   jsonb;
  v_found      boolean;
  v_row        jsonb;
  v_table      text;
  v_op         text;
  v_payload    jsonb;
  v_cols       text;
  v_set        text;
  v_count      integer := 0;
  v_result     jsonb;
begin
  select true, result into v_found, v_existing
    from public.bundle_operations where operation_id = p_operation_id;
  if v_found then
    return coalesce(v_existing, jsonb_build_object('replayed', true));
  end if;

  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_table   := v_row->>'table';
    v_op      := v_row->>'op';
    v_payload := v_row->'payload';

    if v_table is null or not (v_table = any(v_allowed)) then
      raise exception 'apply_bundle: table % not allowed', v_table;
    end if;
    if v_payload is null then
      raise exception 'apply_bundle: null payload for table %', v_table;
    end if;

    if v_op = 'delete' then
      execute format('delete from public.%I where id::text = $1', v_table)
        using (v_payload->>'id');

    else
      -- Insert ONLY the columns present in the payload so omitted columns keep their DEFAULT.
      select string_agg(format('%I', k), ', ') into v_cols
        from jsonb_object_keys(v_payload) k;
      if v_cols is null then
        raise exception 'apply_bundle: empty payload for table %', v_table;
      end if;

      if v_table = any(v_append_only) then
        execute format(
          'insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1)
             on conflict (operation_id) do nothing', v_table, v_cols, v_cols, v_table)
          using v_payload;
      else
        select string_agg(format('%I = excluded.%I', k, k), ', ') into v_set
          from jsonb_object_keys(v_payload) k where k <> 'id';
        if v_set is null then
          execute format(
            'insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1)
               on conflict (id) do nothing', v_table, v_cols, v_cols, v_table)
            using v_payload;
        else
          execute format(
            'insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1)
               on conflict (id) do update set %s', v_table, v_cols, v_cols, v_table, v_set)
            using v_payload;
        end if;
      end if;
    end if;

    v_count := v_count + 1;
  end loop;

  v_result := jsonb_build_object('ok', true, 'action', p_action, 'rows_applied', v_count);

  insert into public.bundle_operations (operation_id, action, result)
    values (p_operation_id, p_action, v_result)
    on conflict (operation_id) do nothing;

  return v_result;
end;
$$;

grant execute on function public.apply_bundle(text, text, jsonb) to anon, authenticated;

-- ####### SOURCE: supabase/migrations/0017_soft_delete_tombstones.sql #######
-- 0017_soft_delete_tombstones.sql
-- FIX (permanent, multi-device): DELETE propagation. Hard deletes removed the cloud row, but
-- the pull layer only INSERT-OR-REPLACEs existing rows — it can never learn a row was deleted,
-- so other devices kept showing stale rows forever. The tables that were hard-deleted
-- (expenses, purchase_records, bundle_items) now get a `deleted_at` tombstone; deletes become
-- an UPDATE that sets deleted_at (bumps the server updated_at via the existing trigger), so the
-- pull cursor carries the tombstone to every device and local reads hide it.
-- Tables with active/is_active already soft-delete and propagate — unchanged. Append-only
-- tables are never deleted. Additive only.

alter table public.expenses          add column if not exists deleted_at timestamptz;
alter table public.purchase_records  add column if not exists deleted_at timestamptz;
alter table public.bundle_items       add column if not exists deleted_at timestamptz;

create index if not exists idx_expenses_deleted_at         on public.expenses(deleted_at);
create index if not exists idx_purchase_records_deleted_at on public.purchase_records(deleted_at);
create index if not exists idx_bundle_items_deleted_at     on public.bundle_items(deleted_at);

-- ####### SOURCE: supabase/migrations/0018_staff_permissions.sql #######
-- 0018_staff_permissions.sql
-- Persist per-user privileges. staff_users only had role + can_view_expiry + require_pin_on_sale,
-- so the "New Staff" privilege toggles (Price Override, Manage Products, Void/Delete, Issue
-- Discounts, Inventory Adjust, PO, Transaction Records, Edit Completed Sales, View Profit) were
-- never saved, synced, or enforced. A single `permissions` jsonb holds the full per-user map so
-- it persists, syncs to every device (staff_users is pulled), and drives enforcement. Additive;
-- existing users default to '{}' and fall back to role defaults, so nobody is locked out.

alter table public.staff_users add column if not exists permissions jsonb not null default '{}';

-- ####### SOURCE: supabase/migrations/0019_staff_permissions_text.sql #######
-- 0019_staff_permissions_text.sql
-- Store staff_users.permissions as TEXT (JSON string), not jsonb. The local SQLite mirror keeps
-- this column as TEXT, and the write path (updateRow re-selects the row) pushes the JSON as a
-- string; a jsonb column would double-encode that string. TEXT keeps push + pull symmetric
-- (the app parses/stringifies the JSON itself). Safe: only '{}' defaults exist so far.

alter table public.staff_users
  alter column permissions type text using permissions::text,
  alter column permissions set default '{}';

-- ####### SOURCE: supabase/migrations/0020_integration_settings.sql #######
-- 0020_integration_settings.sql
-- Third-party integration keys (Pexels image search) — a GENERIC key/value store (reuses the
-- existing integration_settings shape: key_name/key_value/metadata) so any future integration
-- adds a row, not a column. Single shared store, synced to all devices like other settings.
-- Single-shop model: anon/authenticated policy (same trust boundary as the shipped anon key).
-- The key is sent only in the Authorization header by the client and never logged.

create table if not exists public.integration_settings (
  id           uuid primary key,
  operation_id uuid not null unique,
  key_name     text not null unique,
  key_value    text,
  metadata     text,
  updated_by   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

alter table public.integration_settings enable row level security;
drop policy if exists integration_settings_all on public.integration_settings;
create policy integration_settings_all on public.integration_settings
  for all to anon, authenticated using (true) with check (true);

drop trigger if exists trg_integration_settings_updated_at on public.integration_settings;
create trigger trg_integration_settings_updated_at
  before insert or update on public.integration_settings
  for each row execute function public.set_updated_at();

-- ####### SOURCE: supabase/migrations/0021_apply_bundle_future_proof_tables.sql #######
-- 0021_apply_bundle_future_proof_tables.sql
-- Make apply_bundle FUTURE-PROOF for new synced tables (AGENTS.md §1.5.12): instead of a
-- hardcoded allowlist that must be edited every time a table is added, allow any EXISTING
-- public table except an explicit infra deny-list. Append-only classification stays explicit.
-- So a new synced table (e.g. integration_settings) works through the bundle system with no
-- further RPC change. Behaviour is otherwise identical to 0016.

create or replace function public.apply_bundle(
  p_operation_id text,
  p_action       text,
  p_rows         jsonb
) returns jsonb
language plpgsql
as $$
declare
  v_denied text[] := array['bundle_operations','repair_quarantine','_migrations','sync_pull_cursor','sync_queue'];
  v_append_only text[] := array[
    'inventory_ledger','sale_items','sale_voids','sale_refunds',
    'payments','customer_ledger','audit_logs',
    'stock_history','variant_stock_history','price_history','sale_audit_log'
  ];
  v_existing jsonb; v_found boolean; v_row jsonb; v_table text; v_op text; v_payload jsonb;
  v_cols text; v_set text; v_count integer := 0; v_result jsonb;
begin
  select true, result into v_found, v_existing from public.bundle_operations where operation_id = p_operation_id;
  if v_found then return coalesce(v_existing, jsonb_build_object('replayed', true)); end if;

  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_table := v_row->>'table'; v_op := v_row->>'op'; v_payload := v_row->'payload';

    if v_table is null or v_table = any(v_denied) or to_regclass('public.' || v_table) is null then
      raise exception 'apply_bundle: table % not allowed', v_table;
    end if;
    if v_payload is null then raise exception 'apply_bundle: null payload for table %', v_table; end if;

    if v_op = 'delete' then
      execute format('delete from public.%I where id::text = $1', v_table) using (v_payload->>'id');
    else
      select string_agg(format('%I', k), ', ') into v_cols from jsonb_object_keys(v_payload) k;
      if v_cols is null then raise exception 'apply_bundle: empty payload for table %', v_table; end if;

      if v_table = any(v_append_only) then
        execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (operation_id) do nothing', v_table, v_cols, v_cols, v_table) using v_payload;
      else
        select string_agg(format('%I = excluded.%I', k, k), ', ') into v_set from jsonb_object_keys(v_payload) k where k <> 'id';
        if v_set is null then
          execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (id) do nothing', v_table, v_cols, v_cols, v_table) using v_payload;
        else
          execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (id) do update set %s', v_table, v_cols, v_cols, v_table, v_set) using v_payload;
        end if;
      end if;
    end if;
    v_count := v_count + 1;
  end loop;

  v_result := jsonb_build_object('ok', true, 'action', p_action, 'rows_applied', v_count);
  insert into public.bundle_operations (operation_id, action, result) values (p_operation_id, p_action, v_result) on conflict (operation_id) do nothing;
  return v_result;
end;
$$;

grant execute on function public.apply_bundle(text, text, jsonb) to anon, authenticated;

-- ####### SOURCE: supabase/migrations/0022_integration_settings_created_at.sql #######
-- 0022_integration_settings_created_at.sql
-- This project's integration_settings pre-existed without a created_at column, while the write
-- layer (writeThrough) always sets created_at on non-append inserts. Add it idempotently so
-- inserts succeed and the table matches the 0020 schema on fresh clones.

alter table public.integration_settings add column if not exists created_at timestamptz not null default now();
alter table public.integration_settings add column if not exists key_value text;
alter table public.integration_settings add column if not exists metadata text;
alter table public.integration_settings add column if not exists updated_by text;

-- ####### SOURCE: supabase/migrations/0023_media_assets.sql #######
-- 0023_media_assets.sql
-- Reusable Media Library assets (uploads + Pexels picks). A picked image stays here for reuse
-- until soft-deleted; the LINK + credit are permanent, the local blob is a disposable cache.
-- Synced to all devices (future-proof apply_bundle handles it automatically). Deduped by
-- (source, pexels_id) for Pexels and by image_hash for uploads.

create table if not exists public.media_assets (
  id               uuid primary key,
  operation_id     uuid not null unique,
  source           text not null default 'upload',   -- 'upload' | 'pexels'
  image_hash       text,                              -- content hash of the cached/compressed blob
  pexels_id        text,                              -- Pexels photo id (credit + re-download)
  photographer     text,
  photographer_url text,
  page_url         text,
  alt              text,
  avg_color        text,
  width            integer,
  height           integer,
  src_original     text,
  src_large2x      text,
  src_large        text,
  src_medium       text,
  src_portrait     text,
  src_tiny         text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz
);

create index if not exists idx_media_assets_pexels on public.media_assets(pexels_id);
create index if not exists idx_media_assets_hash on public.media_assets(image_hash);
create index if not exists idx_media_assets_deleted on public.media_assets(deleted_at);

alter table public.media_assets enable row level security;
drop policy if exists media_assets_all on public.media_assets;
create policy media_assets_all on public.media_assets
  for all to anon, authenticated using (true) with check (true);

drop trigger if exists trg_media_assets_updated_at on public.media_assets;
create trigger trg_media_assets_updated_at
  before insert or update on public.media_assets
  for each row execute function public.set_updated_at();

-- ####### SOURCE: supabase/migrations/0024_bundle_barcode.sql #######
-- 0024_bundle_barcode.sql
-- Bundles can now carry their own scannable barcode (like products), so a single scan adds the
-- whole deal to the cart and a bundle label can be printed. Additive, idempotent — matches the
-- product barcode pattern. apply_bundle inserts only the columns present in the payload, so no
-- RPC change is needed; the pull layer picks up the new column via SELECT *.

alter table public.bundles add column if not exists barcode text;

-- Fast lookup on scan (barcodes are not forced unique: a shop may legitimately reprint/duplicate,
-- and product/bundle spaces can overlap — the scan path resolves product first, then bundle).
create index if not exists idx_bundles_barcode on public.bundles(barcode);

-- ####### SOURCE: supabase/migrations/0025_apply_bundle_sequence_renumber.sql #######
-- 0025_apply_bundle_sequence_renumber.sql
-- ============================================================================
-- SERVER-AUTHORITATIVE SEQUENCE NUMBERS (AGENTS.md §1.7 / cross-device safety)
-- ============================================================================
-- Problem: two offline devices generate the same optimistic sequence number
-- (e.g. invoice INV-1016). When both come online the second push fails with
-- 23505 on a UNIQUE column (sales_invoice_number_key) and parks as a permanent
-- Failed bundle forever. Numbers were only ever guessed device-locally.
--
-- Fix (generic, not per-domain code): a `sequence_registry` maps a synced table
-- to its sequence column. Inside apply_bundle, an insert into a registered table
-- tries the client's optimistic value first; on a unique violation of that
-- column it RE-ALLOCATES the next free value server-side (max+1, prefix/pad
-- preserved) inside the SAME transaction and retries — collision-proof, zero
-- data loss, no user-facing error. Any renumbering is returned in the RPC
-- result as `renumbered: [{table,id,column,old,new}]` so each device silently
-- patches its local row. Idempotency on operation_id is unchanged.
--
-- Adding a new auto-numbered domain = INSERT one row into sequence_registry
-- (no new code). This is the ONLY approved way to allocate a cross-device
-- sequence number.
-- ============================================================================

create table if not exists public.sequence_registry (
  table_name  text not null,
  column_name text not null,
  primary key (table_name, column_name)
);

-- Live sequence today: sales.invoice_number. Future domains (purchase_orders.po_number,
-- expense vouchers, etc.) just add their row here — apply_bundle covers them automatically.
insert into public.sequence_registry (table_name, column_name)
values ('sales', 'invoice_number')
on conflict do nothing;

create or replace function public.apply_bundle(
  p_operation_id text,
  p_action       text,
  p_rows         jsonb
) returns jsonb
language plpgsql
as $$
declare
  v_denied text[] := array['bundle_operations','repair_quarantine','_migrations','sync_pull_cursor','sync_queue','sequence_registry'];
  v_append_only text[] := array[
    'inventory_ledger','sale_items','sale_voids','sale_refunds',
    'payments','customer_ledger','audit_logs',
    'stock_history','variant_stock_history','price_history','sale_audit_log'
  ];
  v_existing jsonb; v_found boolean; v_row jsonb; v_table text; v_op text; v_payload jsonb;
  v_cols text; v_set text; v_count integer := 0; v_result jsonb;
  v_seq_col text; v_val text; v_num_txt text; v_prefix text; v_width int;
  v_maxnum bigint; v_newnum bigint; v_newval text; v_try int;
  v_renumbered jsonb := '[]'::jsonb;
begin
  select true, result into v_found, v_existing from public.bundle_operations where operation_id = p_operation_id;
  if v_found then return coalesce(v_existing, jsonb_build_object('replayed', true)); end if;

  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_table := v_row->>'table'; v_op := v_row->>'op'; v_payload := v_row->'payload';

    if v_table is null or v_table = any(v_denied) or to_regclass('public.' || v_table) is null then
      raise exception 'apply_bundle: table % not allowed', v_table;
    end if;
    if v_payload is null then raise exception 'apply_bundle: null payload for table %', v_table; end if;

    if v_op = 'delete' then
      execute format('delete from public.%I where id::text = $1', v_table) using (v_payload->>'id');
    else
      select string_agg(format('%I', k), ', ') into v_cols from jsonb_object_keys(v_payload) k;
      if v_cols is null then raise exception 'apply_bundle: empty payload for table %', v_table; end if;

      if v_table = any(v_append_only) then
        execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (operation_id) do nothing', v_table, v_cols, v_cols, v_table) using v_payload;
      else
        -- Is this table registered as carrying a cross-device sequence column?
        select column_name into v_seq_col from public.sequence_registry where table_name = v_table limit 1;

        select string_agg(format('%I = excluded.%I', k, k), ', ') into v_set from jsonb_object_keys(v_payload) k where k <> 'id';

        v_try := 0;
        loop
          begin
            if v_set is null then
              execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (id) do nothing', v_table, v_cols, v_cols, v_table) using v_payload;
            else
              execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (id) do update set %s', v_table, v_cols, v_cols, v_table, v_set) using v_payload;
            end if;
            exit; -- success
          exception when unique_violation then
            -- Only a registered sequence column may be auto-resolved; anything else is a real error.
            if v_seq_col is null then raise; end if;
            v_try := v_try + 1;
            if v_try > 100 then raise exception 'apply_bundle: could not allocate free %.% after 100 tries', v_table, v_seq_col; end if;

            v_val := v_payload->>v_seq_col;
            if v_val is null then raise; end if;

            -- Split into prefix + trailing numeric part (e.g. 'INV-1016' -> 'INV-' , '1016').
            v_num_txt := substring(v_val from '(\d+)$');
            if v_num_txt is null then raise; end if;
            v_prefix := left(v_val, length(v_val) - length(v_num_txt));
            v_width := length(v_num_txt);

            -- Next free value = max existing numeric suffix (same prefix) + 1, never below the client's.
            execute format(
              'select coalesce(max((substring(%I from ''(\d+)$''))::bigint), 0) from public.%I where %I like $1',
              v_seq_col, v_table, v_seq_col
            ) into v_maxnum using (v_prefix || '%');

            v_newnum := greatest(v_maxnum, v_num_txt::bigint) + 1;
            v_newval := v_prefix || lpad(v_newnum::text, v_width, '0');

            v_renumbered := v_renumbered || jsonb_build_object(
              'table', v_table, 'id', v_payload->>'id', 'column', v_seq_col,
              'old', v_val, 'new', v_newval
            );
            v_payload := jsonb_set(v_payload, array[v_seq_col], to_jsonb(v_newval));
          end;
        end loop;
      end if;
    end if;
    v_count := v_count + 1;
  end loop;

  v_result := jsonb_build_object('ok', true, 'action', p_action, 'rows_applied', v_count, 'renumbered', v_renumbered);
  insert into public.bundle_operations (operation_id, action, result) values (p_operation_id, p_action, v_result) on conflict (operation_id) do nothing;
  return v_result;
end;
$$;

grant execute on function public.apply_bundle(text, text, jsonb) to anon, authenticated;

-- ####### SOURCE: supabase/migrations/0026_backfill_initial_purchase_records.sql #######
-- 0026_backfill_initial_purchase_records.sql
-- Backfill purchase_records for existing active products with initial stock or positive stock
-- where no purchase_records exists, ensuring Inventory History accurately reflects stock procurement.

insert into public.purchase_records (
  id,
  operation_id,
  type,
  product_id,
  product_name,
  sku,
  quantity,
  cost_price,
  retail_price,
  total_amount,
  supplier,
  supplier_id,
  added_by,
  notes,
  purchased_at,
  created_at,
  updated_at
)
select
  gen_random_uuid(),
  gen_random_uuid(),
  'Stock IN',
  p.id,
  p.name,
  p.sku,
  p.stock,
  coalesce(p.cost_price, 0),
  coalesce(p.retail_price, 0),
  p.stock * coalesce(p.cost_price, 0),
  coalesce(s.name, 'Initial Stock'),
  p.supplier_id,
  'Initial Entry',
  'Initial Stock Balance',
  p.created_at,
  p.created_at,
  p.created_at
from public.products p
left join public.suppliers s on p.supplier_id = s.id
where p.active = 1
  and p.track_inventory = 1
  and p.stock > 0
  and p.stock < 990000
  and not exists (
    select 1 from public.purchase_records pr
    where pr.product_id = p.id
      and pr.deleted_at is null
  );

-- ####### SOURCE: supabase/migrations/0027_barcode_print_log.sql #######
-- 0027_barcode_print_log.sql
-- ============================================================================
-- BARCODE PRINT TRACKING → cloud-direct, append-only ledger (AGENTS.md §1.7.5, §2.3)
-- ============================================================================
-- Print tracking used to live in browser localStorage, so it was per-device, never
-- synced, and could double-count on a re-render. This replaces it with an append-only
-- ledger table: each confirmed print run appends one row per product via a single
-- atomic bundle. total_printed(product) = SUM(quantity); unprinted = received - printed.
-- Idempotent on the row operation_id, so a bundle replay never adds duplicate rows.
-- ============================================================================

create table if not exists public.barcode_print_log (
  id           uuid primary key,
  operation_id uuid not null unique,
  product_id   uuid not null,
  variant_id   text,
  quantity     numeric not null default 0,
  printed_by   text,
  device_id    text,
  note         text,
  created_at   timestamptz not null default now()
);

create index if not exists idx_barcode_print_log_product on public.barcode_print_log(product_id);

alter table public.barcode_print_log enable row level security;
drop policy if exists barcode_print_log_all on public.barcode_print_log;
create policy barcode_print_log_all on public.barcode_print_log
  for all to anon, authenticated using (true) with check (true);

-- ----------------------------------------------------------------------------
-- Extend apply_bundle: classify barcode_print_log as append-only so its inserts
-- take the `on conflict (operation_id) do nothing` branch (idempotent, insert-only).
-- Copied verbatim from 0025 with the one array entry added.
-- ----------------------------------------------------------------------------
create or replace function public.apply_bundle(
  p_operation_id text,
  p_action       text,
  p_rows         jsonb
) returns jsonb
language plpgsql
as $$
declare
  v_denied text[] := array['bundle_operations','repair_quarantine','_migrations','sync_pull_cursor','sync_queue','sequence_registry'];
  v_append_only text[] := array[
    'inventory_ledger','sale_items','sale_voids','sale_refunds',
    'payments','customer_ledger','audit_logs',
    'stock_history','variant_stock_history','price_history','sale_audit_log',
    'barcode_print_log'
  ];
  v_existing jsonb; v_found boolean; v_row jsonb; v_table text; v_op text; v_payload jsonb;
  v_cols text; v_set text; v_count integer := 0; v_result jsonb;
  v_seq_col text; v_val text; v_num_txt text; v_prefix text; v_width int;
  v_maxnum bigint; v_newnum bigint; v_newval text; v_try int;
  v_renumbered jsonb := '[]'::jsonb;
begin
  select true, result into v_found, v_existing from public.bundle_operations where operation_id = p_operation_id;
  if v_found then return coalesce(v_existing, jsonb_build_object('replayed', true)); end if;

  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_table := v_row->>'table'; v_op := v_row->>'op'; v_payload := v_row->'payload';

    if v_table is null or v_table = any(v_denied) or to_regclass('public.' || v_table) is null then
      raise exception 'apply_bundle: table % not allowed', v_table;
    end if;
    if v_payload is null then raise exception 'apply_bundle: null payload for table %', v_table; end if;

    if v_op = 'delete' then
      execute format('delete from public.%I where id::text = $1', v_table) using (v_payload->>'id');
    else
      select string_agg(format('%I', k), ', ') into v_cols from jsonb_object_keys(v_payload) k;
      if v_cols is null then raise exception 'apply_bundle: empty payload for table %', v_table; end if;

      if v_table = any(v_append_only) then
        execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (operation_id) do nothing', v_table, v_cols, v_cols, v_table) using v_payload;
      else
        -- Is this table registered as carrying a cross-device sequence column?
        select column_name into v_seq_col from public.sequence_registry where table_name = v_table limit 1;

        select string_agg(format('%I = excluded.%I', k, k), ', ') into v_set from jsonb_object_keys(v_payload) k where k <> 'id';

        v_try := 0;
        loop
          begin
            if v_set is null then
              execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (id) do nothing', v_table, v_cols, v_cols, v_table) using v_payload;
            else
              execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (id) do update set %s', v_table, v_cols, v_cols, v_table, v_set) using v_payload;
            end if;
            exit; -- success
          exception when unique_violation then
            -- Only a registered sequence column may be auto-resolved; anything else is a real error.
            if v_seq_col is null then raise; end if;
            v_try := v_try + 1;
            if v_try > 100 then raise exception 'apply_bundle: could not allocate free %.% after 100 tries', v_table, v_seq_col; end if;

            v_val := v_payload->>v_seq_col;
            if v_val is null then raise; end if;

            -- Split into prefix + trailing numeric part (e.g. 'INV-1016' -> 'INV-' , '1016').
            v_num_txt := substring(v_val from '(\d+)$');
            if v_num_txt is null then raise; end if;
            v_prefix := left(v_val, length(v_val) - length(v_num_txt));
            v_width := length(v_num_txt);

            -- Next free value = max existing numeric suffix (same prefix) + 1, never below the client's.
            execute format(
              'select coalesce(max((substring(%I from ''(\d+)$''))::bigint), 0) from public.%I where %I like $1',
              v_seq_col, v_table, v_seq_col
            ) into v_maxnum using (v_prefix || '%');

            v_newnum := greatest(v_maxnum, v_num_txt::bigint) + 1;
            v_newval := v_prefix || lpad(v_newnum::text, v_width, '0');

            v_renumbered := v_renumbered || jsonb_build_object(
              'table', v_table, 'id', v_payload->>'id', 'column', v_seq_col,
              'old', v_val, 'new', v_newval
            );
            v_payload := jsonb_set(v_payload, array[v_seq_col], to_jsonb(v_newval));
          end;
        end loop;
      end if;
    end if;
    v_count := v_count + 1;
  end loop;

  v_result := jsonb_build_object('ok', true, 'action', p_action, 'rows_applied', v_count, 'renumbered', v_renumbered);
  insert into public.bundle_operations (operation_id, action, result) values (p_operation_id, p_action, v_result) on conflict (operation_id) do nothing;
  return v_result;
end;
$$;

grant execute on function public.apply_bundle(text, text, jsonb) to anon, authenticated;

-- ####### SOURCE: supabase/migrations/0028_clean_store_phone.sql #######
-- Migration 0027: Clean store_phone trailing decimals and restore leading zero
-- Fixes numeric coercion bug where phone numbers like '03224444692' were coerced to float '3224444692.0'

UPDATE store_settings
SET store_phone = REGEXP_REPLACE(store_phone, '\.0+$', '')
WHERE store_phone ~ '\.0+$';

UPDATE store_settings
SET store_phone = '0' || store_phone
WHERE store_phone ~ '^3[0-9]{9}$';

-- ####### SOURCE: supabase/migrations/0029_clone_schema_and_security_hardening.sql #######
-- 0029_clone_schema_and_security_hardening.sql
-- ============================================================================
-- CLONE-READY SCHEMA PARITY + SECURITY HARDENING (AGENTS.md §1.6, Rule 5)
-- ============================================================================
-- 1. products.topping_ids_json: product→topping associations were previously stored in
--    device localStorage only (lost on reinstall, never synced to other devices). Persist
--    them as a synced product column written inside the product update bundle.
-- 2. Provision the private `pos-backups` storage bucket + scoped storage policies in a
--    numbered migration (previously only created by an out-of-repo setup script, so a clone
--    applying migrations alone missed cloud/local backups).
-- 3. Enable RLS on infra tables that had none:
--      - `_migrations`: no client access policy (management API / service role only).
--      - `sequence_registry`: read-only for anon/authenticated (apply_bundle reads it);
--        no client write policy so sequence config can never be tampered with from anon.
-- ============================================================================

-- 1. Synced product→toppings association.
alter table public.products add column if not exists topping_ids_json text;

-- 2. Private backup bucket + policies (idempotent, clone-safe).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pos-backups', 'pos-backups', false, 52428800,
        array['application/json', 'application/octet-stream', 'application/zip'])
on conflict (id) do nothing;

drop policy if exists "pos_backups_read" on storage.objects;
create policy "pos_backups_read" on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'pos-backups');

drop policy if exists "pos_backups_insert" on storage.objects;
create policy "pos_backups_insert" on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'pos-backups');

drop policy if exists "pos_backups_update" on storage.objects;
create policy "pos_backups_update" on storage.objects
  for update to anon, authenticated
  using (bucket_id = 'pos-backups')
  with check (bucket_id = 'pos-backups');

drop policy if exists "pos_backups_delete" on storage.objects;
create policy "pos_backups_delete" on storage.objects
  for delete to anon, authenticated
  using (bucket_id = 'pos-backups');

-- 3. RLS on infra tables (Rule 5: every table has RLS enabled + explicit policy).
-- Ensure _migrations exists so this file also works when MASTER_SCHEMA.sql is run
-- standalone on an empty project (the migration runner creates it too).
create table if not exists public._migrations (
  name text primary key,
  applied_at timestamptz not null default now()
);
alter table public._migrations enable row level security;

alter table public.sequence_registry enable row level security;
drop policy if exists sequence_registry_read on public.sequence_registry;
create policy sequence_registry_read on public.sequence_registry
  for select to anon, authenticated using (true);

-- ####### SOURCE: supabase/migrations/0030_migrations_policy_service_role_only.sql #######
-- 0030_migrations_policy_service_role_only.sql
-- ============================================================================
-- EXPLICIT POLICY ON INFRA TABLE `_migrations` (AGENTS.md Rule 5)
-- ============================================================================
-- Migration 0029 enabled RLS on `_migrations` with no client policy so the anon /
-- authenticated keys can never read or tamper with the applied-migration ledger.
-- Rule 5 requires every RLS-enabled table to carry an explicit policy: add a
-- service_role-only SELECT policy (service_role already bypasses RLS; this keeps
-- the intent explicit while anon/authenticated still have zero access).
-- ============================================================================

drop policy if exists migrations_service_role_read on public._migrations;
create policy migrations_service_role_read on public._migrations
  for select to service_role using (true);

-- ####### SOURCE: supabase/migrations/0031_supabase_auth_strict_rls.sql #######
-- 0031_supabase_auth_strict_rls.sql
-- ============================================================================
-- SUPABASE AUTH SESSIONS + STRICT AUTHENTICATED-ONLY RLS (clone-ready)
-- ============================================================================
create or replace function public.apply_bundle(
  p_operation_id text,
  p_action       text,
  p_rows         jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_denied text[] := array['bundle_operations','repair_quarantine','_migrations','sync_pull_cursor','sync_queue','sequence_registry'];
  v_append_only text[] := array[
    'inventory_ledger','sale_items','sale_voids','sale_refunds',
    'payments','customer_ledger','audit_logs',
    'stock_history','variant_stock_history','price_history','sale_audit_log',
    'barcode_print_log'
  ];
  v_existing jsonb; v_found boolean; v_row jsonb; v_table text; v_op text; v_payload jsonb;
  v_cols text; v_set text; v_count integer := 0; v_result jsonb;
  v_seq_col text; v_val text; v_num_txt text; v_prefix text; v_width int;
  v_maxnum bigint; v_newnum bigint; v_newval text; v_try int;
  v_renumbered jsonb := '[]'::jsonb;
begin
  select true, result into v_found, v_existing from public.bundle_operations where operation_id = p_operation_id;
  if v_found then return coalesce(v_existing, jsonb_build_object('replayed', true)); end if;

  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_table := v_row->>'table'; v_op := v_row->>'op'; v_payload := v_row->'payload';

    if v_table is null or v_table = any(v_denied) or to_regclass('public.' || v_table) is null then
      raise exception 'apply_bundle: table % not allowed', v_table;
    end if;
    if v_payload is null then raise exception 'apply_bundle: null payload for table %', v_table; end if;

    if v_op = 'delete' then
      execute format('delete from public.%I where id::text = $1', v_table) using (v_payload->>'id');
    else
      select string_agg(format('%I', k), ', ') into v_cols from jsonb_object_keys(v_payload) k;
      if v_cols is null then raise exception 'apply_bundle: empty payload for table %', v_table; end if;

      if v_table = any(v_append_only) then
        execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (operation_id) do nothing', v_table, v_cols, v_cols, v_table) using v_payload;
      else
        -- Is this table registered as carrying a cross-device sequence column?
        select column_name into v_seq_col from public.sequence_registry where table_name = v_table limit 1;

        select string_agg(format('%I = excluded.%I', k, k), ', ') into v_set from jsonb_object_keys(v_payload) k where k <> 'id';

        v_try := 0;
        loop
          begin
            if v_set is null then
              execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (id) do nothing', v_table, v_cols, v_cols, v_table) using v_payload;
            else
              execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (id) do update set %s', v_table, v_cols, v_cols, v_table, v_set) using v_payload;
            end if;
            exit; -- success
          exception when unique_violation then
            -- Only a registered sequence column may be auto-resolved; anything else is a real error.
            if v_seq_col is null then raise; end if;
            v_try := v_try + 1;
            if v_try > 100 then raise exception 'apply_bundle: could not allocate free %.% after 100 tries', v_table, v_seq_col; end if;

            v_val := v_payload->>v_seq_col;
            if v_val is null then raise; end if;

            -- Split into prefix + trailing numeric part (e.g. 'INV-1016' -> 'INV-' , '1016').
            v_num_txt := substring(v_val from '(\d+)$');
            if v_num_txt is null then raise; end if;
            v_prefix := left(v_val, length(v_val) - length(v_num_txt));
            v_width := length(v_num_txt);

            -- Next free value = max existing numeric suffix (same prefix) + 1, never below the client's.
            execute format(
              'select coalesce(max((substring(%I from ''(\d+)$''))::bigint), 0) from public.%I where %I like $1',
              v_seq_col, v_table, v_seq_col
            ) into v_maxnum using (v_prefix || '%');

            v_newnum := greatest(v_maxnum, v_num_txt::bigint) + 1;
            v_newval := v_prefix || lpad(v_newnum::text, v_width, '0');

            v_renumbered := v_renumbered || jsonb_build_object(
              'table', v_table, 'id', v_payload->>'id', 'column', v_seq_col,
              'old', v_val, 'new', v_newval
            );
            v_payload := jsonb_set(v_payload, array[v_seq_col], to_jsonb(v_newval));
          end;
        end loop;
      end if;
    end if;
    v_count := v_count + 1;
  end loop;

  v_result := jsonb_build_object('ok', true, 'action', p_action, 'rows_applied', v_count, 'renumbered', v_renumbered);
  insert into public.bundle_operations (operation_id, action, result) values (p_operation_id, p_action, v_result) on conflict (operation_id) do nothing;
  return v_result;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Lock down schema + functions
-- ─────────────────────────────────────────────────────────────────────────────
revoke all on schema public from public;
revoke all on schema public from anon;
grant usage on schema public to authenticated, service_role;

revoke all on all functions in schema public from public;
revoke all on all functions in schema public from anon;
revoke all on all functions in schema public from authenticated;
grant execute on all functions in schema public to service_role;
grant execute on function public.apply_bundle(text, text, jsonb) to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Table privileges + RLS policies (business = authenticated SELECT; infra = service_role)
-- ─────────────────────────────────────────────────────────────────────────────
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke all on all sequences in schema public from authenticated;

do $$
declare
  t record;
  p record;
  v_infra text[] := array['_migrations','bundle_operations','repair_quarantine','sequence_registry'];
begin
  for t in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
    order by c.relname
  loop
    execute format('alter table public.%I enable row level security;', t.relname);

    for p in
      select policyname from pg_policies
      where schemaname = 'public' and tablename = t.relname
    loop
      execute format('drop policy %I on public.%I;', p.policyname, t.relname);
    end loop;

    if t.relname = any(v_infra) then
      execute format('revoke all on table public.%I from anon, authenticated;', t.relname);
      execute format(
        'create policy service_role_read on public.%I for select to service_role using (true);',
        t.relname
      );
    else
      execute format('revoke all on table public.%I from anon;', t.relname);
      execute format('revoke all on table public.%I from authenticated;', t.relname);
      execute format('grant select on table public.%I to authenticated;', t.relname);
      execute format(
        'create policy authenticated_read on public.%I for select to authenticated using (true);',
        t.relname
      );
    end if;
  end loop;
end;
$$;

alter default privileges for role postgres in schema public revoke all on tables from public;
alter default privileges for role postgres in schema public revoke all on tables from anon;
alter default privileges for role postgres in schema public revoke all on tables from authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from public;
alter default privileges for role postgres in schema public revoke all on sequences from anon;
alter default privileges for role postgres in schema public revoke all on sequences from authenticated;
alter default privileges for role postgres in schema public revoke all on functions from public;
alter default privileges for role postgres in schema public revoke all on functions from anon;
alter default privileges for role postgres in schema public revoke all on functions from authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Storage policies — authenticated only (product-images + pos-backups)
-- ─────────────────────────────────────────────────────────────────────────────
drop policy if exists "Allow Anon Read Backups"   on storage.objects;
drop policy if exists "Allow Anon Upload Backups" on storage.objects;
drop policy if exists "Allow Anon Update Backups" on storage.objects;
drop policy if exists "Allow Anon Delete Backups" on storage.objects;

drop policy if exists "pos_backups_read"   on storage.objects;
drop policy if exists "pos_backups_insert" on storage.objects;
drop policy if exists "pos_backups_update" on storage.objects;
drop policy if exists "pos_backups_delete" on storage.objects;

create policy "pos_backups_read" on storage.objects
  for select to authenticated
  using (bucket_id = 'pos-backups');

create policy "pos_backups_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'pos-backups');

create policy "pos_backups_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'pos-backups')
  with check (bucket_id = 'pos-backups');

create policy "pos_backups_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'pos-backups');

drop policy if exists "product_images_read"   on storage.objects;
drop policy if exists "product_images_insert" on storage.objects;
drop policy if exists "product_images_update" on storage.objects;
drop policy if exists "product_images_delete" on storage.objects;

create policy "product_images_read" on storage.objects
  for select to authenticated
  using (bucket_id = 'product-images');

create policy "product_images_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'product-images');

create policy "product_images_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'product-images')
  with check (bucket_id = 'product-images');

create policy "product_images_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'product-images');

-- ####### SOURCE: supabase/migrations/0032_server_authoritative_stock_recompute.sql #######
-- 0032_server_authoritative_stock_recompute.sql
-- ============================================================================
-- SERVER-AUTHORITATIVE STOCK CACHE (Rule 7 / §1.7 cross-device correctness)
-- ============================================================================
-- `products.stock` is a fast-read cache of the append-only `inventory_ledger`
-- (stock truth = SUM(quantity)). Two offline devices that both sold/adjusted the
-- same product each compute their own cache value locally; when both bundles are
-- pushed, the last `products` upsert wins and the cache can drift from the
-- merged ledger (e.g. both devices started at 10 and each sold 1 -> ledger sum
-- is 8 while last writer's cache says 9 -> devices show mismatched stock).
--
-- Fix: inside the SAME atomic `apply_bundle` transaction, after all rows apply,
-- recompute `products.stock` from the ledger for every product that received an
-- `inventory_ledger` row in this bundle. The products row is updated in place,
-- the existing `updated_at` trigger stamps server time, and every other device
-- pulls the corrected cache on its next sync. The client payload stock is still
-- written for bundles that never touch the ledger (services / untracked items).
-- Additive / idempotent: CREATE OR REPLACE of the function only.
-- ============================================================================
create or replace function public.apply_bundle(
  p_operation_id text,
  p_action       text,
  p_rows         jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_denied text[] := array['bundle_operations','repair_quarantine','_migrations','sync_pull_cursor','sync_queue','sequence_registry'];
  v_append_only text[] := array[
    'inventory_ledger','sale_items','sale_voids','sale_refunds',
    'payments','customer_ledger','audit_logs',
    'stock_history','variant_stock_history','price_history','sale_audit_log',
    'barcode_print_log'
  ];
  v_existing jsonb; v_found boolean; v_row jsonb; v_table text; v_op text; v_payload jsonb;
  v_cols text; v_set text; v_count integer := 0; v_result jsonb;
  v_seq_col text; v_val text; v_num_txt text; v_prefix text; v_width int;
  v_maxnum bigint; v_newnum bigint; v_newval text; v_try int;
  v_renumbered jsonb := '[]'::jsonb;
  v_stock_pids text[] := array[]::text[];
  v_pid text;
begin
  select true, result into v_found, v_existing from public.bundle_operations where operation_id = p_operation_id;
  if v_found then return coalesce(v_existing, jsonb_build_object('replayed', true)); end if;

  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_table := v_row->>'table'; v_op := v_row->>'op'; v_payload := v_row->'payload';

    if v_table is null or v_table = any(v_denied) or to_regclass('public.' || v_table) is null then
      raise exception 'apply_bundle: table % not allowed', v_table;
    end if;
    if v_payload is null then raise exception 'apply_bundle: null payload for table %', v_table; end if;

    -- Track every product whose stock ledger moved in this bundle (for recompute below).
    if v_table = 'inventory_ledger' and v_op <> 'delete' and nullif(v_payload->>'product_id', '') is not null then
      v_stock_pids := v_stock_pids || (v_payload->>'product_id');
    end if;

    if v_op = 'delete' then
      execute format('delete from public.%I where id::text = $1', v_table) using (v_payload->>'id');
    else
      select string_agg(format('%I', k), ', ') into v_cols from jsonb_object_keys(v_payload) k;
      if v_cols is null then raise exception 'apply_bundle: empty payload for table %', v_table; end if;

      if v_table = any(v_append_only) then
        execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (operation_id) do nothing', v_table, v_cols, v_cols, v_table) using v_payload;
      else
        -- Is this table registered as carrying a cross-device sequence column?
        select column_name into v_seq_col from public.sequence_registry where table_name = v_table limit 1;

        select string_agg(format('%I = excluded.%I', k, k), ', ') into v_set from jsonb_object_keys(v_payload) k where k <> 'id';

        v_try := 0;
        loop
          begin
            if v_set is null then
              execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (id) do nothing', v_table, v_cols, v_cols, v_table) using v_payload;
            else
              execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (id) do update set %s', v_table, v_cols, v_cols, v_table, v_set) using v_payload;
            end if;
            exit; -- success
          exception when unique_violation then
            -- Only a registered sequence column may be auto-resolved; anything else is a real error.
            if v_seq_col is null then raise; end if;
            v_try := v_try + 1;
            if v_try > 100 then raise exception 'apply_bundle: could not allocate free %.% after 100 tries', v_table, v_seq_col; end if;

            v_val := v_payload->>v_seq_col;
            if v_val is null then raise; end if;

            -- Split into prefix + trailing numeric part (e.g. 'INV-1016' -> 'INV-' , '1016').
            v_num_txt := substring(v_val from '(\d+)$');
            if v_num_txt is null then raise; end if;
            v_prefix := left(v_val, length(v_val) - length(v_num_txt));
            v_width := length(v_num_txt);

            -- Next free value = max existing numeric suffix (same prefix) + 1, never below the client's.
            execute format(
              'select coalesce(max((substring(%I from ''(\d+)$''))::bigint), 0) from public.%I where %I like $1',
              v_seq_col, v_table, v_seq_col
            ) into v_maxnum using (v_prefix || '%');

            v_newnum := greatest(v_maxnum, v_num_txt::bigint) + 1;
            v_newval := v_prefix || lpad(v_newnum::text, v_width, '0');

            v_renumbered := v_renumbered || jsonb_build_object(
              'table', v_table, 'id', v_payload->>'id', 'column', v_seq_col,
              'old', v_val, 'new', v_newval
            );
            v_payload := jsonb_set(v_payload, array[v_seq_col], to_jsonb(v_newval));
          end;
        end loop;
      end if;
    end if;
    v_count := v_count + 1;
  end loop;

  -- Server-authoritative stock cache: ledger is the truth (Rule 7). Recompute for every
  -- product touched by an inventory_ledger row in this bundle so concurrent offline
  -- devices converge to the same stock on the server and on every pull.
  if array_length(v_stock_pids, 1) is not null then
    for v_pid in select distinct unnest(v_stock_pids) loop
      update public.products p
         set stock = coalesce((
               select sum(l.quantity)
                 from public.inventory_ledger l
                where l.product_id::text = p.id::text
             ), 0)
       where p.id::text = v_pid;
    end loop;
  end if;

  v_result := jsonb_build_object('ok', true, 'action', p_action, 'rows_applied', v_count, 'renumbered', v_renumbered);
  insert into public.bundle_operations (operation_id, action, result) values (p_operation_id, p_action, v_result) on conflict (operation_id) do nothing;
  return v_result;
end;
$$;

revoke all on function public.apply_bundle(text, text, jsonb) from public, anon;
grant execute on function public.apply_bundle(text, text, jsonb) to authenticated, service_role;

-- ####### SOURCE: supabase/migrations/0033_actor_trace_and_sale_soft_delete.sql #######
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


-- ####### SOURCE: supabase/migrations/0034_sync_reset_epoch.sql #######
-- Cloud reset epoch: bumped whenever the cloud DB is wiped out-of-band (TRUNCATE/storage
-- clear). Pull-capable devices compare this epoch with their local one and wipe their local
-- mirror + sync queue on mismatch, so stale cached rows never survive a cloud wipe.
create table if not exists public.sync_meta (
  id integer primary key check (id = 1),
  reset_epoch bigint not null default 0,
  updated_at timestamptz not null default now()
);

insert into public.sync_meta (id, reset_epoch)
values (1, 0)
on conflict (id) do nothing;

alter table public.sync_meta enable row level security;
drop policy if exists sync_meta_read on public.sync_meta;
create policy sync_meta_read on public.sync_meta
  for select to authenticated using (true);

grant select on table public.sync_meta to authenticated;


-- ####### SOURCE: supabase/migrations/0035_channel_sync.sql #######
-- 0035_channel_sync.sql
-- Additive foundation for POS <-> e-store stock sync.
-- Safe to keep unapplied until the POS build with matching localSchema columns is deployed
-- (pullSync pulls `select *`, so old SQLite mirrors must not receive the new columns).
-- No destructive changes; existing rows default to channel 'pos'.

alter table public.inventory_ledger
  add column if not exists channel text not null default 'pos';

alter table public.sales
  add column if not exists channel text not null default 'pos';

create index if not exists idx_inv_ledger_channel on public.inventory_ledger(channel);
create index if not exists idx_sales_channel on public.sales(channel);

-- Product/variant mapping between POS catalog and e-store catalog.
-- Server-side only (service_role); never exposed to anon/authenticated clients.
create table if not exists public.channel_catalog_map (
  id               uuid primary key default gen_random_uuid(),
  store_product_id uuid not null,
  store_variant_id uuid,
  pos_product_id   uuid not null,
  pos_variant_id   uuid,
  sku              text,
  mapping_key      text not null unique,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create unique index if not exists idx_channel_catalog_store
  on public.channel_catalog_map(store_product_id, coalesce(store_variant_id, '00000000-0000-0000-0000-000000000000'::uuid));
create unique index if not exists idx_channel_catalog_pos
  on public.channel_catalog_map(pos_product_id, coalesce(pos_variant_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index if not exists idx_channel_catalog_sku on public.channel_catalog_map(sku);

-- Reliable outbox for POS -> e-store stock updates (retry-safe, service-side worker).
create table if not exists public.channel_sync_outbox (
  id           uuid primary key default gen_random_uuid(),
  event_type   text not null,
  reference_id uuid,
  payload      jsonb not null default '{}'::jsonb,
  status       text not null default 'pending',
  attempts     integer not null default 0,
  last_error   text,
  created_at   timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists idx_channel_sync_outbox_status
  on public.channel_sync_outbox(status, created_at);

alter table public.channel_catalog_map enable row level security;
alter table public.channel_sync_outbox enable row level security;

revoke all on table public.channel_catalog_map from public, anon, authenticated;
revoke all on table public.channel_sync_outbox from public, anon, authenticated;
grant all on table public.channel_catalog_map to service_role;
grant all on table public.channel_sync_outbox to service_role;

-- Atomic online-order stock event from the e-store server (service_role only).
-- action: 'deduct' (order placed) | 'restore' (cancel/refund/delete/edit old lines)
create or replace function public.online_order_stock_event(
  p_order_id     uuid,
  p_action       text,
  p_items        jsonb,
  p_operation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_action text := lower(coalesce(p_action, ''));
  v_item   jsonb;
  v_idx    int := 0;
  v_qty    numeric;
  v_pos_pid uuid;
  v_pos_vid uuid;
  v_op_id  uuid;
  v_rows   int := 0;
begin
  if v_action not in ('deduct', 'restore') then
    raise exception 'online_order_stock_event: invalid action %', p_action using errcode = '22023';
  end if;
  if p_order_id is null or p_operation_id is null or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'online_order_stock_event: order_id, operation_id and items array required' using errcode = '22023';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_idx := v_idx + 1;
    v_qty := coalesce((v_item->>'quantity')::numeric, 0);
    if v_qty <= 0 then
      raise exception 'online_order_stock_event: item % requires positive quantity', v_idx using errcode = '22023';
    end if;

    select m.pos_product_id, m.pos_variant_id
      into v_pos_pid, v_pos_vid
      from public.channel_catalog_map m
     where m.store_product_id = (v_item->>'store_product_id')::uuid
       and (m.store_variant_id is not distinct from nullif(v_item->>'store_variant_id', '')::uuid
            or m.store_variant_id is null)
     order by (m.store_variant_id is not null) desc
     limit 1;

    if v_pos_pid is null then
      raise exception 'online_order_stock_event: no POS catalog mapping for store product % variant %',
        v_item->>'store_product_id', coalesce(v_item->>'store_variant_id', 'null') using errcode = 'P0001';
    end if;

    v_op_id := md5(
      p_operation_id::text || ':' || v_action || ':' || v_idx::text || ':' ||
      v_pos_pid::text || ':' || coalesce(v_pos_vid::text, '')
    )::uuid;

    insert into public.inventory_ledger (
      id, operation_id, product_id, variant_id, type, quantity,
      reference_type, reference_id, device_id, user_id, notes, channel, created_at
    ) values (
      gen_random_uuid(), v_op_id, v_pos_pid, v_pos_vid,
      case when v_action = 'deduct' then 'OUT' else 'IN' end,
      case when v_action = 'deduct' then -v_qty else v_qty end,
      case when v_action = 'deduct' then 'online_order' else 'online_cancel' end,
      p_order_id, 'estore', 'estore',
      'store-sync ' || v_action,
      'online', now()
    )
    on conflict (operation_id) do nothing;

    if found then
      v_rows := v_rows + 1;
    end if;

    update public.products p
       set stock = coalesce((
             select sum(l.quantity) from public.inventory_ledger l
              where l.product_id = p.id
           ), 0)
     where p.id = v_pos_pid;

    if v_pos_vid is not null then
      update public.product_variants pv
         set stock = coalesce((
               select sum(l.quantity) from public.inventory_ledger l
                where l.product_id = v_pos_pid and l.variant_id = v_pos_vid
             ), 0)
       where pv.id = v_pos_vid;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'action', v_action, 'rows', v_rows);
end;
$$;

revoke all on function public.online_order_stock_event(uuid, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.online_order_stock_event(uuid, text, jsonb, uuid) to service_role;

-- Settings-based pairing config (single row, service_role only; UI accesses via RPCs).
create table if not exists public.channel_sync_config (
  id              integer primary key check (id = 1),
  estore_url      text,
  estore_secret   text,
  pos_sync_secret text,
  enabled         boolean not null default false,
  updated_at      timestamptz not null default now()
);

insert into public.channel_sync_config (id, enabled)
values (1, false)
on conflict (id) do nothing;

alter table public.channel_sync_config enable row level security;
revoke all on table public.channel_sync_config from public, anon, authenticated;
grant all on table public.channel_sync_config to service_role;

create or replace function public.get_channel_sync_config()
returns jsonb
language sql
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'estore_url', estore_url,
    'estore_secret', estore_secret,
    'pos_sync_secret', pos_sync_secret,
    'enabled', enabled,
    'updated_at', updated_at
  )
  from public.channel_sync_config
  where id = 1;
$$;

create or replace function public.set_channel_sync_config(
  p_estore_url      text,
  p_estore_secret   text,
  p_pos_sync_secret text,
  p_enabled         boolean
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.channel_sync_config (id, estore_url, estore_secret, pos_sync_secret, enabled, updated_at)
  values (1, nullif(p_estore_url, ''), nullif(p_estore_secret, ''), nullif(p_pos_sync_secret, ''), coalesce(p_enabled, false), now())
  on conflict (id) do update set
    estore_url = excluded.estore_url,
    estore_secret = excluded.estore_secret,
    pos_sync_secret = excluded.pos_sync_secret,
    enabled = excluded.enabled,
    updated_at = now();
  return public.get_channel_sync_config();
end;
$$;

revoke all on function public.get_channel_sync_config() from public, anon;
revoke all on function public.set_channel_sync_config(text, text, text, boolean) from public, anon;
grant execute on function public.get_channel_sync_config() to authenticated;
grant execute on function public.set_channel_sync_config(text, text, text, boolean) to authenticated;

-- Enqueue POS inventory changes for e-store when a mapping exists.
create or replace function public.channel_sync_outbox_enqueue()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_store_pid uuid;
  v_store_vid uuid;
begin
  if NEW.channel = 'pos' then
    select m.store_product_id, m.store_variant_id
      into v_store_pid, v_store_vid
      from public.channel_catalog_map m
     where m.pos_product_id::text = NEW.product_id::text
       and (m.pos_variant_id::text = NEW.variant_id::text or m.pos_variant_id is null)
     order by (m.pos_variant_id is not null) desc
     limit 1;
    if v_store_pid is not null then
      insert into public.channel_sync_outbox (event_type, reference_id, payload)
      values (
        'stock_delta',
        NEW.reference_id,
        jsonb_build_object(
          'store_product_id', v_store_pid,
          'store_variant_id', v_store_vid,
          'pos_product_id', NEW.product_id,
          'pos_variant_id', NEW.variant_id,
          'delta', NEW.quantity,
          'ledger_id', NEW.id
        )
      );
    end if;
  end if;
  return NEW;
end;
$$;

drop trigger if exists trg_channel_sync_outbox on public.inventory_ledger;
create trigger trg_channel_sync_outbox
  after insert on public.inventory_ledger
  for each row execute function public.channel_sync_outbox_enqueue();

-- Batch of pending outbox updates with current absolute stock (for store-sync-push worker).
create or replace function public.channel_outbox_batch(p_limit integer default 50)
returns jsonb
language sql
security definer
set search_path = public, pg_temp
as $$
  with pending as (
    select id, payload
      from public.channel_sync_outbox
     where status = 'pending'
     order by created_at
     limit greatest(1, least(coalesce(p_limit, 50), 200))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'outbox_id', p.id,
    'store_product_id', p.payload->>'store_product_id',
    'store_variant_id', nullif(p.payload->>'store_variant_id', ''),
    'stock', coalesce((
      select sum(l.quantity)
        from public.inventory_ledger l
       where l.product_id::text = p.payload->>'pos_product_id'
         and (nullif(p.payload->>'pos_variant_id', '') is null
              or l.variant_id::text = p.payload->>'pos_variant_id')
    ), 0)
  )), '[]'::jsonb)
  from pending p;
$$;

revoke all on function public.channel_sync_outbox_enqueue() from public, anon, authenticated;
revoke all on function public.channel_outbox_batch(integer) from public, anon, authenticated;
grant execute on function public.channel_outbox_batch(integer) to service_role;


-- ####### SOURCE: supabase/migrations/0036_variant_stock_sync.sql #######
-- 0036_variant_stock_sync.sql
-- Make online_order_stock_event variant-accurate:
--  * variant ledger sums use text-safe casts (inventory_ledger.variant_id is text in live DB)
--  * product_variants.stock and products.variant_data_json[].stock caches recomputed from ledger
create or replace function public.online_order_stock_event(
  p_order_id     uuid,
  p_action       text,
  p_items        jsonb,
  p_operation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_action text := lower(coalesce(p_action, ''));
  v_item   jsonb;
  v_idx    int := 0;
  v_qty    numeric;
  v_pos_pid uuid;
  v_pos_vid uuid;
  v_op_id  uuid;
  v_rows   int := 0;
  v_prod_stock numeric;
  v_var_stock numeric;
begin
  if v_action not in ('deduct', 'restore') then
    raise exception 'online_order_stock_event: invalid action %', p_action using errcode = '22023';
  end if;
  if p_order_id is null or p_operation_id is null or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'online_order_stock_event: order_id, operation_id and items array required' using errcode = '22023';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_idx := v_idx + 1;
    v_qty := coalesce((v_item->>'quantity')::numeric, 0);
    if v_qty <= 0 then
      raise exception 'online_order_stock_event: item % requires positive quantity', v_idx using errcode = '22023';
    end if;

    select m.pos_product_id, m.pos_variant_id
      into v_pos_pid, v_pos_vid
      from public.channel_catalog_map m
     where m.store_product_id = (v_item->>'store_product_id')::uuid
       and (m.store_variant_id is not distinct from nullif(v_item->>'store_variant_id', '')::uuid
            or m.store_variant_id is null)
     order by (m.store_variant_id is not null) desc
     limit 1;

    if v_pos_pid is null then
      raise exception 'online_order_stock_event: no POS catalog mapping for store product % variant %',
        v_item->>'store_product_id', coalesce(v_item->>'store_variant_id', 'null') using errcode = 'P0001';
    end if;

    v_op_id := md5(
      p_operation_id::text || ':' || v_action || ':' || v_idx::text || ':' ||
      v_pos_pid::text || ':' || coalesce(v_pos_vid::text, '')
    )::uuid;

    insert into public.inventory_ledger (
      id, operation_id, product_id, variant_id, type, quantity,
      reference_type, reference_id, device_id, user_id, notes, channel, created_at
    ) values (
      gen_random_uuid(), v_op_id, v_pos_pid, v_pos_vid,
      case when v_action = 'deduct' then 'OUT' else 'IN' end,
      case when v_action = 'deduct' then -v_qty else v_qty end,
      case when v_action = 'deduct' then 'online_order' else 'online_cancel' end,
      p_order_id, 'estore', 'estore',
      'store-sync ' || v_action,
      'online', now()
    )
    on conflict (operation_id) do nothing;

    if found then
      v_rows := v_rows + 1;
    end if;

    v_prod_stock := coalesce((
      select sum(l.quantity) from public.inventory_ledger l
       where l.product_id::text = v_pos_pid::text
    ), 0);

    update public.products p
       set stock = v_prod_stock,
           updated_at = now()
     where p.id = v_pos_pid;

    if v_pos_vid is not null then
      v_var_stock := coalesce((
        select sum(l.quantity) from public.inventory_ledger l
         where l.product_id::text = v_pos_pid::text
           and l.variant_id::text = v_pos_vid::text
      ), 0);

      update public.product_variants pv
         set stock = v_var_stock,
             updated_at = now()
       where pv.id = v_pos_vid;

      update public.products p
         set variant_data_json = (
           select jsonb_agg(
             case when e->>'id' = v_pos_vid::text
                  then jsonb_set(e, '{stock}', to_jsonb(v_var_stock))
                  else e end
           )::text
           from jsonb_array_elements(p.variant_data_json::jsonb) e
         )
       where p.id = v_pos_pid
         and p.variant_data_json is not null
         and p.variant_data_json::text not in ('', 'null');
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'action', v_action, 'rows', v_rows);
end;
$$;

revoke all on function public.online_order_stock_event(uuid, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.online_order_stock_event(uuid, text, jsonb, uuid) to service_role;


-- ####### SOURCE: supabase/migrations/0037_outbox_reference_text.sql #######
-- 0037: outbox reference_id may carry non-UUID reference_type ids (product/invoice ids)
alter table public.channel_sync_outbox alter column reference_id type text;


-- ####### SOURCE: supabase/migrations/0038_store_stock_set.sql #######
-- 0038_store_stock_set.sql
-- Store admin stock edits/restocks -> POS central ledger (variant-aware, idempotent).
create or replace function public.store_variant_stock_set(
  p_store_product_id uuid,
  p_store_variant_id uuid,
  p_stock            numeric,
  p_operation_id     uuid
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_pos_pid uuid;
  v_pos_vid uuid;
  v_current numeric;
  v_delta   numeric;
  v_op_id   uuid;
  v_prod_stock numeric;
  v_var_stock numeric;
begin
  if p_store_product_id is null or p_operation_id is null or p_stock is null then
    raise exception 'store_variant_stock_set: product, stock and operation_id required' using errcode = '22023';
  end if;
  if p_stock < 0 then
    raise exception 'store_variant_stock_set: stock cannot be negative' using errcode = '22023';
  end if;

  select m.pos_product_id, m.pos_variant_id
    into v_pos_pid, v_pos_vid
    from public.channel_catalog_map m
   where m.store_product_id = p_store_product_id
     and (m.store_variant_id is not distinct from p_store_variant_id or m.store_variant_id is null)
   order by (m.store_variant_id is not null) desc
   limit 1;

  if v_pos_pid is null then
    raise exception 'store_variant_stock_set: no POS mapping for store product % variant %',
      p_store_product_id, coalesce(p_store_variant_id::text, 'null') using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_pos_pid::text || ':' || coalesce(v_pos_vid::text, '')));

  v_current := coalesce((
    select sum(l.quantity)
      from public.inventory_ledger l
     where l.product_id::text = v_pos_pid::text
       and (v_pos_vid is null or l.variant_id::text = v_pos_vid::text)
  ), 0);
  v_delta := p_stock - v_current;

  if v_delta <> 0 then
    v_op_id := md5(p_operation_id::text || ':sets:' || v_pos_pid::text || ':' || coalesce(v_pos_vid::text, ''))::uuid;
    insert into public.inventory_ledger (
      id, operation_id, product_id, variant_id, type, quantity,
      reference_type, reference_id, device_id, user_id, notes, channel, created_at
    ) values (
      gen_random_uuid(), v_op_id, v_pos_pid, v_pos_vid,
      case when v_delta > 0 then 'IN' else 'OUT' end,
      v_delta,
      'store_adjust', p_operation_id, 'estore', 'estore-admin',
      'store stock set', 'online', now()
    ) on conflict (operation_id) do nothing;
  end if;

  v_prod_stock := coalesce((
    select sum(l.quantity) from public.inventory_ledger l
     where l.product_id::text = v_pos_pid::text
  ), 0);

  update public.products p
     set stock = v_prod_stock,
         updated_at = now()
   where p.id = v_pos_pid;

  if v_pos_vid is not null then
    v_var_stock := coalesce((
      select sum(l.quantity) from public.inventory_ledger l
       where l.product_id::text = v_pos_pid::text
         and l.variant_id::text = v_pos_vid::text
    ), 0);
    update public.product_variants pv
       set stock = v_var_stock,
           updated_at = now()
     where pv.id = v_pos_vid;

    update public.products p
       set variant_data_json = (
         select jsonb_agg(
           case when e->>'id' = v_pos_vid::text
                then jsonb_set(e, '{stock}', to_jsonb(v_var_stock))
                else e end
         )::text
         from jsonb_array_elements(p.variant_data_json::jsonb) e
       )
     where p.id = v_pos_pid
       and p.variant_data_json is not null
       and p.variant_data_json::text not in ('', 'null');
  end if;

  return jsonb_build_object('ok', true, 'delta', v_delta, 'stock', v_prod_stock, 'variant_stock', v_var_stock);
end;
$$;

revoke all on function public.store_variant_stock_set(uuid, uuid, numeric, uuid) from public, anon, authenticated;
grant execute on function public.store_variant_stock_set(uuid, uuid, numeric, uuid) to service_role;


-- ####### SOURCE: supabase/migrations/0039_sync_health.sql #######
-- 0039_sync_health.sql
-- Read-only reconciliation/health snapshot for POS <-> e-store sync (service_role only).
create or replace function public.channel_sync_health()
returns jsonb
language sql
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'products_total', (select count(*) from public.products),
    'products_mapped', (select count(distinct pos_product_id) from public.channel_catalog_map where store_variant_id is null),
    'variants_total', (select count(*) from public.product_variants),
    'variants_mapped', (select count(distinct pos_variant_id) from public.channel_catalog_map where store_variant_id is not null),
    'stock_cache_mismatch', (
      select count(*) from public.products p
       where p.stock <> coalesce((select sum(l.quantity) from public.inventory_ledger l where l.product_id::text = p.id::text), 0)
    ),
    'variant_cache_mismatch', (
      select count(*) from public.product_variants v
       where v.stock <> coalesce((select sum(l.quantity) from public.inventory_ledger l
                                   where l.product_id::text = v.product_id::text and l.variant_id::text = v.id::text), 0)
    ),
    'outbox_pending', (select count(*) from public.channel_sync_outbox where status = 'pending'),
    'outbox_failed', (select count(*) from public.channel_sync_outbox where status = 'failed')
  );
$$;

revoke all on function public.channel_sync_health() from public, anon, authenticated;
grant execute on function public.channel_sync_health() to service_role;


-- ####### SOURCE: supabase/migrations/0040_catalog_metadata.sql #######
-- 0040_catalog_metadata.sql — Phase 1A additive schema (apply ONLY after POS build with matching localSchema is deployed)
alter table public.products add column if not exists description text;
alter table public.products add column if not exists short_description text;
alter table public.products add column if not exists compare_price numeric;
alter table public.products add column if not exists tags_json jsonb;
alter table public.products add column if not exists store_slug text;
alter table public.products add column if not exists sync_version integer not null default 1;
alter table public.products add column if not exists deleted_at timestamptz;

alter table public.product_variants add column if not exists color text;
alter table public.product_variants add column if not exists size text;
alter table public.product_variants add column if not exists material text;
alter table public.product_variants add column if not exists custom_option text;
alter table public.product_variants add column if not exists custom_value text;
alter table public.product_variants add column if not exists sort_order integer not null default 0;
alter table public.product_variants add column if not exists image_url text;
alter table public.product_variants add column if not exists image_hash text;
alter table public.product_variants add column if not exists inventory_threshold integer not null default 0;
alter table public.product_variants add column if not exists deleted_at timestamptz;

alter table public.categories add column if not exists slug text;
alter table public.categories add column if not exists parent_id uuid;
alter table public.categories add column if not exists sort_order integer not null default 0;
alter table public.categories add column if not exists description text;
alter table public.categories add column if not exists image_url text;
alter table public.categories add column if not exists deleted_at timestamptz;

create table if not exists public.product_categories (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null,
  category_id uuid not null,
  is_primary boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (product_id, category_id)
);

create table if not exists public.channel_category_map (
  id uuid primary key default gen_random_uuid(),
  store_category_id uuid not null unique,
  pos_category_id uuid not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.channel_media_map (
  id uuid primary key default gen_random_uuid(),
  pos_image_hash text not null,
  store_url text not null,
  mime_type text,
  file_size integer,
  created_at timestamptz not null default now(),
  unique (pos_image_hash, store_url)
);

create table if not exists public.variant_presets (
  id uuid primary key,
  name text not null,
  options_json jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.product_categories enable row level security;
alter table public.channel_category_map enable row level security;
alter table public.channel_media_map enable row level security;
alter table public.variant_presets enable row level security;
revoke all on table public.product_categories, public.channel_category_map, public.channel_media_map, public.variant_presets from public, anon, authenticated;
grant all on table public.product_categories, public.channel_category_map, public.channel_media_map, public.variant_presets to service_role;


-- ####### SOURCE: supabase/migrations/0041_catalog_sync_rpcs.sql #######
-- 0041_catalog_sync_rpcs.sql — Phase 1C catalog sync RPCs (after 0040; service_role only)
create or replace function public.catalog_product_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sid uuid := nullif(p->>'store_product_id','')::uuid;
  pid uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
  nm text := nullif(p->>'name','');
begin
  if sid is null or op is null then raise exception 'store_product_id/operation_id required'; end if;
  select pos_product_id into pid from channel_catalog_map where store_product_id=sid and store_variant_id is null limit 1;
  if del then
    if pid is not null then update products set deleted_at=now(), active=0, updated_at=now() where id=pid; end if;
    return jsonb_build_object('ok',true,'pos_product_id',pid);
  end if;
  if nm is null then raise exception 'name required'; end if;
  if pid is null then
    pid := gen_random_uuid();
    insert into products (id,operation_id,name,sku,barcode,cost_price,retail_price,compare_price,stock,min_stock_alert,track_inventory,image_hash,is_service,product_type,description,short_description,tags_json,store_slug,active,created_at,updated_at)
    values (pid,op,nm,nullif(p->>'sku',''),nullif(p->>'barcode',''),coalesce((p->>'cost_price')::numeric,0),coalesce((p->>'retail_price')::numeric,0),nullif(p->>'compare_price','')::numeric,0,coalesce((p->>'min_stock_alert')::numeric,5),1,nullif(p->>'image_hash',''),coalesce((p->>'is_service')::int,0),'simple',p->>'description',p->>'short_description',p->'tags_json',p->>'store_slug',coalesce((p->>'active')::int,1),now(),now());
    insert into channel_catalog_map (id,store_product_id,store_variant_id,pos_product_id,pos_variant_id,sku,mapping_key)
    values (gen_random_uuid(),sid,null,pid,null,coalesce(p->>'sku',''),'store:'||sid::text) on conflict (mapping_key) do nothing;
  else
    update products set name=nm, sku=coalesce(nullif(p->>'sku',''),sku), barcode=coalesce(nullif(p->>'barcode',''),barcode),
      cost_price=coalesce((p->>'cost_price')::numeric,cost_price), retail_price=coalesce((p->>'retail_price')::numeric,retail_price),
      compare_price=coalesce(nullif(p->>'compare_price','')::numeric,compare_price),
      description=coalesce(p->>'description',description), short_description=coalesce(p->>'short_description',short_description),
      tags_json=coalesce(p->'tags_json',tags_json), store_slug=coalesce(p->>'store_slug',store_slug),
      image_hash=coalesce(nullif(p->>'image_hash',''),image_hash), active=coalesce((p->>'active')::int,active),
      sync_version=coalesce(sync_version,1)+1, updated_at=now() where id=pid;
  end if;
  return jsonb_build_object('ok',true,'pos_product_id',pid);
end; $$;

create or replace function public.catalog_variant_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sp uuid := nullif(p->>'store_product_id','')::uuid;
  pp uuid := nullif(p->>'pos_product_id','')::uuid;
  vid uuid := nullif(p->>'variant_id','')::uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
begin
  if pp is null and sp is not null then select pos_product_id into pp from channel_catalog_map where store_product_id=sp and store_variant_id is null limit 1; end if;
  if pp is null or vid is null or op is null then raise exception 'product/variant_id/operation_id required'; end if;
  if del then
    update product_variants set deleted_at=now(), active=0, updated_at=now() where id=vid;
    return jsonb_build_object('ok',true,'variant_id',vid);
  end if;
  insert into product_variants (id,operation_id,product_id,name,sku,barcode,cost_price,retail_price,stock,color,size,material,custom_option,custom_value,sort_order,image_url,image_hash,inventory_threshold,active,created_at,updated_at)
  values (vid,op,pp,coalesce(nullif(p->>'name',''),'Default'),nullif(p->>'sku',''),nullif(p->>'barcode',''),nullif(p->>'cost_price','')::numeric,nullif(p->>'retail_price','')::numeric,coalesce((p->>'stock')::numeric,0),p->>'color',p->>'size',p->>'material',p->>'custom_option',p->>'custom_value',coalesce((p->>'sort_order')::int,0),p->>'image_url',p->>'image_hash',coalesce((p->>'inventory_threshold')::int,0),coalesce((p->>'active')::int,1),now(),now())
  on conflict (id) do update set name=excluded.name,sku=excluded.sku,barcode=excluded.barcode,cost_price=excluded.cost_price,retail_price=excluded.retail_price,color=excluded.color,size=excluded.size,material=excluded.material,custom_option=excluded.custom_option,custom_value=excluded.custom_value,sort_order=excluded.sort_order,image_url=excluded.image_url,image_hash=excluded.image_hash,inventory_threshold=excluded.inventory_threshold,active=excluded.active,updated_at=now();
  if sp is not null then
    insert into channel_catalog_map (id,store_product_id,store_variant_id,pos_product_id,pos_variant_id,sku,mapping_key)
    values (gen_random_uuid(),sp,vid,pp,vid,coalesce(p->>'sku',''),'store:'||sp::text||':'||vid::text) on conflict (mapping_key) do nothing;
  end if;
  return jsonb_build_object('ok',true,'variant_id',vid,'pos_product_id',pp);
end; $$;

revoke all on function public.catalog_product_upsert(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.catalog_variant_upsert(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.catalog_product_upsert(jsonb, uuid) to service_role;
grant execute on function public.catalog_variant_upsert(jsonb, uuid) to service_role;


-- ####### SOURCE: supabase/migrations/0042_catalog_outbox.sql #######
-- 0042_catalog_outbox.sql — Phase 1D POS catalog change outbox (apply after 0040/0041)
create or replace function public.enqueue_catalog_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store_pid uuid; v_store_vid uuid; v_type text; v_payload jsonb;
begin
  if TG_TABLE_NAME = 'products' then
    select store_product_id into v_store_pid from channel_catalog_map where pos_product_id = NEW.id and store_variant_id is null limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null then 'product_delete' else 'product_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'store_product_id', v_store_pid,
      'name', NEW.name, 'sku', NEW.sku, 'barcode', NEW.barcode,
      'price', NEW.retail_price, 'compare_price', NEW.compare_price, 'cost', NEW.cost_price,
      'description', NEW.description, 'short_description', NEW.short_description,
      'store_slug', NEW.store_slug, 'tags_json', NEW.tags_json, 'active', NEW.active,
      'image_hash', NEW.image_hash, 'variants_json', NEW.variants_json, 'variant_data_json', NEW.variant_data_json);
  elsif TG_TABLE_NAME = 'product_variants' then
    select store_product_id, store_variant_id into v_store_pid, v_store_vid
      from channel_catalog_map where pos_variant_id = NEW.id limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null or NEW.active = 0 then 'variant_delete' else 'variant_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'store_product_id', v_store_pid,
      'store_variant_id', v_store_vid, 'variant_id', NEW.id, 'name', NEW.name, 'sku', NEW.sku,
      'barcode', NEW.barcode, 'price', NEW.retail_price, 'compare_price', NEW.compare_price,
      'stock', NEW.stock, 'color', NEW.color, 'size', NEW.size, 'material', NEW.material,
      'custom_option', NEW.custom_option, 'custom_value', NEW.custom_value,
      'sort_order', NEW.sort_order, 'image_url', NEW.image_url, 'active', NEW.active);
  elsif TG_TABLE_NAME = 'categories' then
    select store_category_id into v_store_pid from channel_category_map where pos_category_id = NEW.id limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null then 'category_delete' else 'category_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'store_category_id', v_store_pid,
      'name', NEW.name, 'slug', NEW.slug, 'description', NEW.description,
      'image_url', NEW.image_url, 'parent_id', NEW.parent_id, 'sort_order', NEW.sort_order, 'active', NEW.active);
  end if;
  insert into channel_sync_outbox (event_type, payload) values (v_type, v_payload);
  return NEW;
end; $$;

drop trigger if exists trg_catalog_products_outbox on public.products;
create trigger trg_catalog_products_outbox after update on public.products
  for each row when (OLD.updated_at is distinct from NEW.updated_at) execute function public.enqueue_catalog_change();
drop trigger if exists trg_catalog_variants_outbox on public.product_variants;
create trigger trg_catalog_variants_outbox after update on public.product_variants
  for each row execute function public.enqueue_catalog_change();
drop trigger if exists trg_catalog_categories_outbox on public.categories;
create trigger trg_catalog_categories_outbox after update on public.categories
  for each row execute function public.enqueue_catalog_change();


-- ####### SOURCE: supabase/migrations/0043_catalog_sync_complete.sql #######
-- 0043_catalog_sync_complete.sql — Phase 1 catalog sync completion (apply after 0040-0042)
-- Adds: idempotency log, SKU conflict guard, category/preset/image RPCs, auto-mapping on
-- POS-created records, full outbox events (inserts + categories + presets + images), catalog batch.

create table if not exists public.catalog_operation_log (
  operation_id uuid primary key,
  event_type text not null,
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.catalog_operation_log enable row level security;
revoke all on table public.catalog_operation_log from public, anon, authenticated;
grant all on table public.catalog_operation_log to service_role;

alter table public.product_variants add column if not exists color_hex text;
grant select on public.variant_presets, public.product_categories to authenticated;
drop policy if exists catalog_shared_read on public.variant_presets;
create policy catalog_shared_read on public.variant_presets for select to authenticated using (true);
drop policy if exists catalog_shared_read on public.product_categories;
create policy catalog_shared_read on public.product_categories for select to authenticated using (true);
alter table public.variant_presets add column if not exists attribute text;
alter table public.variant_presets add column if not exists values_json jsonb;
alter table public.variant_presets add column if not exists deleted_at timestamptz;

-- ---------- product_categories helper: category ids (mapped) for a POS product ----------
create or replace function public.catalog_product_category_ids(p_pos uuid)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(distinct cm.store_category_id::text), '[]'::jsonb)
    from public.product_categories pc
    join public.channel_category_map cm on cm.pos_category_id = pc.category_id
   where pc.product_id = p_pos;
$$;

create or replace function public.catalog_product_primary_category(p_pos uuid)
returns uuid language sql security definer set search_path = public, pg_temp as $$
  select cm.store_category_id
    from public.products p
    join public.channel_category_map cm on cm.pos_category_id = coalesce(
      (select pc.category_id from public.product_categories pc where pc.product_id = p_pos and pc.is_primary limit 1),
      p.category_id
    )
   where p.id = p_pos
   limit 1;
$$;

-- ---------- catalog_product_upsert (idempotent, SKU conflict reject, category map) ----------
create or replace function public.catalog_product_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sid uuid := nullif(p->>'store_product_id','')::uuid;
  pid uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
  nm text := nullif(p->>'name','');
  v_sku text := nullif(btrim(coalesce(p->>'sku','')), '');
  v_cat uuid := nullif(p->>'store_category_id','')::uuid;
  v_pos_cat uuid;
  v_existing_sku uuid;
  v_result jsonb;
begin
  perform set_config('app.catalog_sync','1',true);
  if sid is null or op is null then raise exception 'store_product_id/operation_id required' using errcode='22023'; end if;
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;

  select pos_product_id into pid from channel_catalog_map where store_product_id=sid and store_variant_id is null limit 1;
  if del then
    if pid is not null then update products set deleted_at=now(), active=0, updated_at=now() where id=pid; end if;
    v_result := jsonb_build_object('ok',true,'pos_product_id',pid);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'product_delete',v_result) on conflict do nothing;
    return v_result;
  end if;
  if nm is null then raise exception 'name required' using errcode='22023'; end if;

  if v_sku is not null then
    select id into v_existing_sku from products where lower(sku) = lower(v_sku) and (pid is null or id <> pid) limit 1;
    if v_existing_sku is not null then
      raise exception 'sku_conflict: SKU % already belongs to another POS product', v_sku using errcode='23505';
    end if;
  end if;

  if v_cat is not null then
    select pos_category_id into v_pos_cat from channel_category_map where store_category_id = v_cat limit 1;
  end if;

  if pid is null then
    pid := gen_random_uuid();
    insert into channel_catalog_map (id,store_product_id,store_variant_id,pos_product_id,pos_variant_id,sku,mapping_key)
    values (gen_random_uuid(),sid,null,pid,null,v_sku,'store:'||sid::text) on conflict (mapping_key) do nothing;
    insert into products (id,operation_id,name,sku,barcode,cost_price,retail_price,compare_price,stock,min_stock_alert,track_inventory,image_hash,is_service,product_type,description,short_description,tags_json,store_slug,active,category_id,created_at,updated_at)
    values (pid,op,nm,v_sku,nullif(p->>'barcode',''),coalesce((p->>'cost_price')::numeric,0),coalesce((p->>'retail_price')::numeric,0),nullif(p->>'compare_price','')::numeric,0,coalesce((p->>'min_stock_alert')::numeric,5),1,nullif(p->>'image_hash',''),coalesce((p->>'is_service')::int,0),'simple',p->>'description',p->>'short_description',p->'tags_json',p->>'store_slug',coalesce((p->>'active')::int,1),v_pos_cat,now(),now());
  else
    update products set name=nm, sku=coalesce(v_sku,sku), barcode=coalesce(nullif(p->>'barcode',''),barcode),
      cost_price=coalesce((p->>'cost_price')::numeric,cost_price), retail_price=coalesce((p->>'retail_price')::numeric,retail_price),
      compare_price=coalesce(nullif(p->>'compare_price','')::numeric,compare_price),
      description=coalesce(p->>'description',description), short_description=coalesce(p->>'short_description',short_description),
      tags_json=coalesce(p->'tags_json',tags_json), store_slug=coalesce(p->>'store_slug',store_slug),
      image_hash=coalesce(nullif(p->>'image_hash',''),image_hash), active=coalesce((p->>'active')::int,active),
      category_id=coalesce(v_pos_cat,category_id),
      sync_version=coalesce(sync_version,1)+1, updated_at=now() where id=pid;
  end if;

  if v_pos_cat is not null then
    insert into product_categories (id,product_id,category_id,is_primary,sort_order)
    values (gen_random_uuid(),pid,v_pos_cat,true,0)
    on conflict (product_id,category_id) do nothing;
  end if;
  v_result := jsonb_build_object('ok',true,'pos_product_id',pid);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'product_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;

-- ---------- catalog_variant_upsert (idempotent, resolves POS variant via mapping) ----------
create or replace function public.catalog_variant_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sp uuid := nullif(p->>'store_product_id','')::uuid;
  pp uuid := nullif(p->>'pos_product_id','')::uuid;
  svid uuid := nullif(coalesce(p->>'store_variant_id', p->>'variant_id'),'')::uuid;
  vid uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
  v_sku text := nullif(btrim(coalesce(p->>'sku','')), '');
  v_existing_sku uuid;
  v_result jsonb;
begin
  perform set_config('app.catalog_sync','1',true);
  if op is null or svid is null then raise exception 'variant_id/operation_id required' using errcode='22023'; end if;
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;

  select pos_variant_id into vid from channel_catalog_map where store_variant_id = svid limit 1;
  if pp is null and sp is not null then
    select pos_product_id into pp from channel_catalog_map where store_product_id=sp and store_variant_id is null limit 1;
  end if;
  if pp is null then raise exception 'pos product mapping required' using errcode='P0001'; end if;
  if vid is null then vid := svid; end if;

  if del then
    update product_variants set deleted_at=now(), active=0, updated_at=now() where id=vid;
    v_result := jsonb_build_object('ok',true,'variant_id',vid);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'variant_delete',v_result) on conflict do nothing;
    return v_result;
  end if;

  if v_sku is not null then
    select id into v_existing_sku from product_variants where lower(sku) = lower(v_sku) and id <> vid limit 1;
    if v_existing_sku is not null then
      raise exception 'sku_conflict: variant SKU % already belongs to another POS variant', v_sku using errcode='23505';
    end if;
  end if;

  if sp is not null then
    insert into channel_catalog_map (id,store_product_id,store_variant_id,pos_product_id,pos_variant_id,sku,mapping_key)
    values (gen_random_uuid(),sp,svid,pp,vid,v_sku,'store:'||sp::text||':'||svid::text) on conflict (mapping_key) do nothing;
  end if;
  insert into product_variants (id,operation_id,product_id,name,sku,barcode,cost_price,retail_price,stock,color,color_hex,size,material,custom_option,custom_value,sort_order,image_url,image_hash,inventory_threshold,active,created_at,updated_at)
  values (vid,op,pp,coalesce(nullif(p->>'name',''),'Default'),v_sku,nullif(p->>'barcode',''),nullif(p->>'cost_price','')::numeric,nullif(p->>'retail_price','')::numeric,coalesce((p->>'stock')::numeric,0),p->>'color',p->>'color_hex',p->>'size',p->>'material',p->>'custom_option',p->>'custom_value',coalesce((p->>'sort_order')::int,0),p->>'image_url',p->>'image_hash',coalesce((p->>'inventory_threshold')::int,0),coalesce((p->>'active')::int,1),now(),now())
  on conflict (id) do update set name=excluded.name,sku=excluded.sku,barcode=excluded.barcode,cost_price=excluded.cost_price,retail_price=excluded.retail_price,color=excluded.color,color_hex=excluded.color_hex,size=excluded.size,material=excluded.material,custom_option=excluded.custom_option,custom_value=excluded.custom_value,sort_order=excluded.sort_order,image_url=excluded.image_url,image_hash=excluded.image_hash,inventory_threshold=excluded.inventory_threshold,active=excluded.active,updated_at=now();

  v_result := jsonb_build_object('ok',true,'variant_id',vid,'pos_product_id',pp);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'variant_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;

-- ---------- catalog_category_upsert ----------
create or replace function public.catalog_category_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sid uuid := nullif(p->>'store_category_id','')::uuid;
  pid uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
  nm text := nullif(p->>'name','');
  v_parent uuid;
  v_sparent uuid := nullif(p->>'store_parent_id','')::uuid;
  v_result jsonb;
begin
  perform set_config('app.catalog_sync','1',true);
  if sid is null or op is null then raise exception 'store_category_id/operation_id required' using errcode='22023'; end if;
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;
  select pos_category_id into pid from channel_category_map where store_category_id = sid limit 1;
  if del then
    if pid is not null then update categories set deleted_at=now(), active=0, updated_at=now() where id=pid; end if;
    v_result := jsonb_build_object('ok',true,'pos_category_id',pid);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'category_delete',v_result) on conflict do nothing;
    return v_result;
  end if;
  if nm is null then raise exception 'name required' using errcode='22023'; end if;
  if v_sparent is not null then select pos_category_id into v_parent from channel_category_map where store_category_id = v_sparent limit 1; end if;
  if pid is null then
    pid := gen_random_uuid();
    insert into channel_category_map(id,store_category_id,pos_category_id) values (gen_random_uuid(),sid,pid) on conflict do nothing;
    insert into categories(id,operation_id,name,slug,parent_id,sort_order,description,image_url,active,created_at,updated_at)
    values (pid,op,nm,coalesce(nullif(p->>'slug',''),lower(regexp_replace(nm,'[^a-zA-Z0-9]+','-','g'))),v_parent,coalesce((p->>'sort_order')::int,0),p->>'description',p->>'image_url',coalesce((p->>'active')::int,1),now(),now());
  else
    update categories set name=nm, slug=coalesce(nullif(p->>'slug',''),slug), parent_id=v_parent,
      sort_order=coalesce((p->>'sort_order')::int,sort_order), description=coalesce(p->>'description',description),
      image_url=coalesce(p->>'image_url',image_url), active=coalesce((p->>'active')::int,active), updated_at=now()
    where id=pid;
  end if;
  v_result := jsonb_build_object('ok',true,'pos_category_id',pid);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'category_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;

-- ---------- catalog_preset_upsert ----------
create or replace function public.catalog_preset_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  pid uuid := nullif(coalesce(p->>'preset_id', p->>'id'),'')::uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
  v_result jsonb;
begin
  perform set_config('app.catalog_sync','1',true);
  if pid is null or op is null then raise exception 'preset_id/operation_id required' using errcode='22023'; end if;
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;
  if del then
    update variant_presets set deleted_at=now(), updated_at=now() where id=pid;
    v_result := jsonb_build_object('ok',true,'preset_id',pid);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'preset_delete',v_result) on conflict do nothing;
    return v_result;
  end if;
  insert into variant_presets(id,name,options_json,attribute,values_json,updated_at)
  values (pid,coalesce(nullif(p->>'name',''),'Preset'),coalesce(p->'options_json','[]'::jsonb),p->>'attribute',p->'values')
  on conflict (id) do update set name=excluded.name, options_json=excluded.options_json,
    attribute=coalesce(excluded.attribute,variant_presets.attribute),
    values_json=coalesce(excluded.values_json,variant_presets.values_json),
    deleted_at=null, updated_at=now();
  v_result := jsonb_build_object('ok',true,'preset_id',pid);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'preset_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;

-- ---------- catalog_image_register ----------
create or replace function public.catalog_image_register(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_hash text := nullif(p->>'image_hash','');
  v_url text := nullif(p->>'store_url','');
  v_result jsonb;
begin
  perform set_config('app.catalog_sync','1',true);
  if op is null or v_hash is null or v_url is null then raise exception 'image_hash/store_url/operation_id required' using errcode='22023'; end if;
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;
  insert into channel_media_map(pos_image_hash,store_url,mime_type,file_size)
  values (v_hash,v_url,p->>'mime_type',(p->>'file_size')::int)
  on conflict (pos_image_hash,store_url) do update set mime_type=excluded.mime_type, file_size=excluded.file_size;
  v_result := jsonb_build_object('ok',true,'image_hash',v_hash);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'image_register',v_result) on conflict do nothing;
  return v_result;
end; $$;

-- ---------- auto-map POS-created records (before outbox triggers via trigger name order) ----------
create or replace function public.catalog_automap_product() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from channel_catalog_map where pos_product_id = NEW.id and store_variant_id is null) then
    insert into channel_catalog_map(id,store_product_id,store_variant_id,pos_product_id,pos_variant_id,sku,mapping_key)
    values (gen_random_uuid(),NEW.id,null,NEW.id,null,NEW.sku,'pos:'||NEW.id::text) on conflict do nothing;
  end if;
  return NEW;
end; $$;

create or replace function public.catalog_automap_variant() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_store uuid; v_pos uuid;
begin
  if exists (select 1 from channel_catalog_map where pos_variant_id = NEW.id) then return NEW; end if;
  select store_product_id, pos_product_id into v_store, v_pos from channel_catalog_map where pos_product_id = NEW.product_id and store_variant_id is null limit 1;
  if v_pos is null then v_store := NEW.product_id; v_pos := NEW.product_id; end if;
  insert into channel_catalog_map(id,store_product_id,store_variant_id,pos_product_id,pos_variant_id,sku,mapping_key)
  values (gen_random_uuid(),v_store,NEW.id,v_pos,NEW.id,NEW.sku,'pos:'||v_pos::text||':'||NEW.id::text) on conflict do nothing;
  return NEW;
end; $$;

create or replace function public.catalog_automap_category() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from channel_category_map where pos_category_id = NEW.id) then
    insert into channel_category_map(id,store_category_id,pos_category_id) values (gen_random_uuid(),NEW.id,NEW.id) on conflict do nothing;
  end if;
  return NEW;
end; $$;

-- ---------- unified outbox enqueue (INSERT + UPDATE) ----------
create or replace function public.enqueue_catalog_change() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store_pid uuid; v_store_vid uuid; v_type text; v_payload jsonb;
  v_store_parent uuid;
begin
  if coalesce(current_setting('app.catalog_sync', true), '') = '1' then return coalesce(NEW, OLD); end if;
  if TG_TABLE_NAME = 'products' then
    select store_product_id into v_store_pid from channel_catalog_map where pos_product_id = NEW.id and store_variant_id is null limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null then 'product_delete' else 'product_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'store_product_id', v_store_pid, 'pos_product_id', NEW.id,
      'name', NEW.name, 'sku', NEW.sku, 'barcode', NEW.barcode,
      'price', NEW.retail_price, 'compare_price', NEW.compare_price, 'cost', NEW.cost_price,
      'description', NEW.description, 'short_description', NEW.short_description,
      'store_slug', NEW.store_slug, 'tags_json', NEW.tags_json, 'active', NEW.active,
      'is_service', NEW.is_service, 'min_stock_alert', NEW.min_stock_alert,
      'image_hash', NEW.image_hash, 'variants_json', NEW.variants_json, 'variant_data_json', NEW.variant_data_json,
      'category_ids', public.catalog_product_category_ids(NEW.id),
      'primary_category_id', public.catalog_product_primary_category(NEW.id));
  elsif TG_TABLE_NAME = 'product_variants' then
    select store_product_id, store_variant_id into v_store_pid, v_store_vid
      from channel_catalog_map where pos_variant_id = NEW.id limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null or NEW.active = 0 then 'variant_delete' else 'variant_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'store_product_id', v_store_pid,
      'store_variant_id', v_store_vid, 'variant_id', v_store_vid, 'name', NEW.name, 'sku', NEW.sku,
      'barcode', NEW.barcode, 'price', NEW.retail_price, 'compare_price', NEW.compare_price,
      'stock', NEW.stock, 'color', NEW.color, 'color_hex', NEW.color_hex, 'size', NEW.size, 'material', NEW.material,
      'custom_option', NEW.custom_option, 'custom_value', NEW.custom_value,
      'sort_order', NEW.sort_order, 'image_url', NEW.image_url, 'image_hash', NEW.image_hash,
      'inventory_threshold', NEW.inventory_threshold, 'active', NEW.active);
  elsif TG_TABLE_NAME = 'categories' then
    select store_category_id into v_store_pid from channel_category_map where pos_category_id = NEW.id limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null then 'category_delete' else 'category_upsert' end;
    if NEW.parent_id is not null then select store_category_id into v_store_parent from channel_category_map where pos_category_id = NEW.parent_id limit 1; end if;
    v_payload := jsonb_build_object('type', v_type, 'store_category_id', v_store_pid,
      'name', NEW.name, 'slug', NEW.slug, 'description', NEW.description,
      'image_url', NEW.image_url, 'store_parent_id', v_store_parent,
      'sort_order', NEW.sort_order, 'active', NEW.active);
  elsif TG_TABLE_NAME = 'variant_presets' then
    v_type := case when NEW.deleted_at is not null then 'preset_delete' else 'preset_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'preset_id', NEW.id, 'name', NEW.name,
      'attribute', NEW.attribute, 'values', NEW.values_json, 'options_json', NEW.options_json);
  elsif TG_TABLE_NAME = 'product_images' then
    if TG_OP = 'DELETE' then
      select store_product_id into v_store_pid from channel_catalog_map where pos_product_id = OLD.product_id and store_variant_id is null limit 1;
      if v_store_pid is null then return OLD; end if;
      v_payload := jsonb_build_object('type', 'image_delete', 'store_product_id', v_store_pid,
        'image_hash', OLD.image_hash, 'storage_path', OLD.storage_path, 'mime_type', OLD.mime_type, 'file_size', OLD.file_size);
    else
      select store_product_id into v_store_pid from channel_catalog_map where pos_product_id = NEW.product_id and store_variant_id is null limit 1;
      if v_store_pid is null then return NEW; end if;
      v_payload := jsonb_build_object('type', 'image_upsert', 'store_product_id', v_store_pid,
        'image_hash', NEW.image_hash, 'storage_path', NEW.storage_path, 'mime_type', NEW.mime_type,
        'file_size', NEW.file_size,
        'is_primary', coalesce((select image_hash = NEW.image_hash from products where id = NEW.product_id), false));
    end if;
  else
    return NEW;
  end if;
  insert into channel_sync_outbox (event_type, payload) values (v_type, v_payload);
  return NEW;
end; $$;

-- product_categories changes → refresh product_upsert event
create or replace function public.enqueue_product_categories_change() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_pos uuid := coalesce(NEW.product_id, OLD.product_id);
begin
  update products set updated_at = now() where id = v_pos;
  return coalesce(NEW, OLD);
end; $$;

drop trigger if exists trg_catalog_map_products on public.products;
create trigger trg_catalog_map_products after insert on public.products for each row execute function public.catalog_automap_product();
drop trigger if exists trg_catalog_map_variants on public.product_variants;
create trigger trg_catalog_map_variants after insert on public.product_variants for each row execute function public.catalog_automap_variant();
drop trigger if exists trg_catalog_map_categories on public.categories;
create trigger trg_catalog_map_categories after insert on public.categories for each row execute function public.catalog_automap_category();

drop trigger if exists trg_catalog_products_outbox on public.products;
create trigger trg_catalog_products_outbox after insert or update on public.products
  for each row execute function public.enqueue_catalog_change();
drop trigger if exists trg_catalog_variants_outbox on public.product_variants;
create trigger trg_catalog_variants_outbox after insert or update on public.product_variants
  for each row execute function public.enqueue_catalog_change();
drop trigger if exists trg_catalog_categories_outbox on public.categories;
create trigger trg_catalog_categories_outbox after insert or update on public.categories
  for each row execute function public.enqueue_catalog_change();
drop trigger if exists trg_catalog_presets_outbox on public.variant_presets;
create trigger trg_catalog_presets_outbox after insert or update on public.variant_presets
  for each row execute function public.enqueue_catalog_change();
drop trigger if exists trg_catalog_images_outbox on public.product_images;
create trigger trg_catalog_images_outbox after insert or update or delete on public.product_images
  for each row execute function public.enqueue_catalog_change();
drop trigger if exists trg_catalog_product_categories on public.product_categories;
create trigger trg_catalog_product_categories after insert or update or delete on public.product_categories
  for each row execute function public.enqueue_product_categories_change();

-- ---------- outbox batch RPCs ----------
create or replace function public.channel_outbox_batch(p_limit integer default 50)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  with pending as (
    select id, payload from public.channel_sync_outbox
     where status = 'pending' and event_type = 'stock_delta'
     order by created_at limit greatest(1, least(coalesce(p_limit, 50), 200))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'outbox_id', p.id,
    'store_product_id', p.payload->>'store_product_id',
    'store_variant_id', nullif(p.payload->>'store_variant_id', ''),
    'stock', coalesce((
      select sum(l.quantity) from public.inventory_ledger l
       where l.product_id::text = p.payload->>'pos_product_id'
         and (nullif(p.payload->>'pos_variant_id', '') is null or l.variant_id::text = p.payload->>'pos_variant_id')
    ), 0)
  )), '[]'::jsonb) from pending p;
$$;

create or replace function public.channel_catalog_outbox_batch(p_limit integer default 50)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  with pending as (
    select id, event_type, payload from public.channel_sync_outbox
     where status = 'pending' and event_type in ('product_upsert','product_delete','variant_upsert','variant_delete',
       'category_upsert','category_delete','preset_upsert','preset_delete','image_upsert','image_delete')
     order by created_at limit greatest(1, least(coalesce(p_limit, 50), 200))
  )
  select coalesce(jsonb_agg(jsonb_build_object('outbox_id', p.id, 'event_type', p.event_type, 'payload', p.payload)), '[]'::jsonb)
  from pending p;
$$;

revoke all on function public.catalog_product_upsert(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.catalog_variant_upsert(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.catalog_category_upsert(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.catalog_preset_upsert(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.catalog_image_register(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.channel_catalog_outbox_batch(integer) from public, anon, authenticated;
grant execute on function public.catalog_product_upsert(jsonb, uuid) to service_role;
grant execute on function public.catalog_variant_upsert(jsonb, uuid) to service_role;
grant execute on function public.catalog_category_upsert(jsonb, uuid) to service_role;
grant execute on function public.catalog_preset_upsert(jsonb, uuid) to service_role;
grant execute on function public.catalog_image_register(jsonb, uuid) to service_role;
grant execute on function public.channel_catalog_outbox_batch(integer) to service_role;


-- ####### SOURCE: supabase/migrations/0044_media_sync.sql #######
-- 0044_media_sync.sql — Phase 1F media pipeline: register imported e-store images into POS product_images
create or replace function public.catalog_image_register(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_hash text := nullif(p->>'image_hash','');
  v_url text := nullif(p->>'store_url','');
  v_path text := nullif(p->>'storage_path','');
  v_mime text := coalesce(nullif(p->>'mime_type',''), 'image/webp');
  v_size integer := coalesce((p->>'file_size')::int, 0);
  v_sp uuid := nullif(p->>'store_product_id','')::uuid;
  v_pp uuid := nullif(p->>'pos_product_id','')::uuid;
  v_primary boolean := coalesce((p->>'is_primary')::boolean, false);
  v_result jsonb;
begin
  if op is null or v_hash is null or v_url is null then raise exception 'image_hash/store_url/operation_id required' using errcode='22023'; end if;
  perform set_config('app.catalog_sync','1',true);
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;

  if v_pp is null and v_sp is not null then
    select pos_product_id into v_pp from channel_catalog_map where store_product_id = v_sp and store_variant_id is null limit 1;
  end if;

  insert into channel_media_map(pos_image_hash,store_url,mime_type,file_size)
  values (v_hash,v_url,v_mime,v_size)
  on conflict (pos_image_hash,store_url) do update set mime_type=excluded.mime_type, file_size=excluded.file_size;

  if v_pp is not null and v_path is not null then
    insert into product_images(id,operation_id,product_id,image_hash,storage_path,mime_type,file_size)
    values (gen_random_uuid(),op,v_pp,v_hash,v_path,v_mime,v_size)
    on conflict (operation_id) do nothing;
    if v_primary or not exists (select 1 from products where id = v_pp and image_hash is not null) then
      update products set image_hash = v_hash, updated_at = now() where id = v_pp;
    end if;
  end if;

  v_result := jsonb_build_object('ok',true,'image_hash',v_hash,'pos_product_id',v_pp,'stored',(v_path is not null));
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'image_register',v_result) on conflict do nothing;
  return v_result;
end; $$;
revoke all on function public.catalog_image_register(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.catalog_image_register(jsonb, uuid) to service_role;


-- ####### SOURCE: supabase/migrations/0045_order_metadata.sql #######
-- 0045_order_metadata.sql — Phase 2A additive order mirror schema (safe: columns default for existing rows)
alter table public.sales add column if not exists order_type text not null default 'counter';
alter table public.sales add column if not exists fulfillment_status text not null default 'fulfilled';
alter table public.sales add column if not exists payment_status text not null default 'paid';
alter table public.sales add column if not exists due_amount numeric not null default 0;
alter table public.sales add column if not exists order_number text;
alter table public.sales add column if not exists store_order_id uuid;
alter table public.sales add column if not exists shipping_amount numeric not null default 0;
alter table public.sales add column if not exists discount_code text;
alter table public.sales add column if not exists customer_notes text;
alter table public.sales add column if not exists staff_notes text;
alter table public.sales add column if not exists courier_name text;
alter table public.sales add column if not exists tracking_number text;
alter table public.sales add column if not exists tracking_url text;
alter table public.sales add column if not exists dispatched_at timestamptz;
alter table public.sales add column if not exists delivered_at timestamptz;
alter table public.sales add column if not exists cancel_reason text;
alter table public.sales add column if not exists shipping_address_json jsonb;
alter table public.sales add column if not exists billing_address_json jsonb;
alter table public.sales add column if not exists deleted_at timestamptz;
alter table public.sales add column if not exists sync_version integer not null default 1;
alter table public.sales add column if not exists updated_by text;

alter table public.sale_items add column if not exists sku text;
alter table public.sale_items add column if not exists variant_label text;
alter table public.sale_items add column if not exists image_url text;
alter table public.sale_items add column if not exists modifiers_json jsonb;
alter table public.sale_items add column if not exists tax_amount numeric not null default 0;

alter table public.customers add column if not exists company text;
alter table public.customers add column if not exists notes text;
alter table public.customers add column if not exists deleted_at timestamptz;

create table if not exists public.customer_addresses (
  id uuid primary key,
  operation_id uuid not null unique,
  customer_id uuid not null,
  label text,
  full_name text,
  phone text,
  email text,
  address_line1 text,
  address_line2 text,
  area text,
  city text,
  state text,
  postal_code text,
  country text default 'Pakistan',
  landmark text,
  latitude numeric,
  longitude numeric,
  is_default boolean not null default false,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_customer_addresses_customer on public.customer_addresses(customer_id);

create table if not exists public.channel_order_map (
  id uuid primary key default gen_random_uuid(),
  store_order_id uuid not null unique,
  store_order_number text,
  pos_sale_id uuid unique,
  invoice_number text,
  channel text not null default 'online',
  sync_status text not null default 'pending',
  last_error text,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_channel_order_map_store on public.channel_order_map(store_order_id);
create index if not exists idx_channel_order_map_pos on public.channel_order_map(pos_sale_id);

alter table public.customer_addresses enable row level security;
alter table public.channel_order_map enable row level security;
revoke all on table public.customer_addresses, public.channel_order_map from public, anon, authenticated;
grant all on table public.customer_addresses, public.channel_order_map to service_role;


-- ####### SOURCE: supabase/migrations/0046_order_sync.sql #######
-- 0046_order_sync.sql — Phase 2C POS -> e-store order outbox + mapping

create or replace function public.catalog_order_payload(p_sale uuid)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'pos_sale_id', s.id,
    'store_order_id', coalesce(m.store_order_id, s.id),
    'channel', s.channel,
    'invoice_number', s.invoice_number,
    'order_number', coalesce(s.order_number, s.invoice_number),
    'order_type', s.order_type,
    'status', s.status,
    'fulfillment_status', s.fulfillment_status,
    'payment_status', s.payment_status,
    'payment_method', s.payment_method,
    'customer_id', s.customer_id,
    'customer_name', s.customer_name,
    'customer_phone', c.phone,
    'customer_email', c.email,
    'subtotal', s.subtotal,
    'discount_amount', s.discount_amount,
    'discount_code', s.discount_code,
    'tax_amount', s.tax_amount,
    'shipping_amount', s.shipping_amount,
    'extra_charges', s.extra_charges,
    'total', s.total_amount,
    'paid_amount', greatest(coalesce(s.total_amount,0) - coalesce(s.due_amount,0), 0),
    'tendered_amount', s.tendered_amount,
    'change_amount', s.change_amount,
    'due_amount', s.due_amount,
    'refunded_amount', s.refunded_amount,
    'notes', s.customer_notes,
    'staff_notes', s.staff_notes,
    'courier_name', s.courier_name,
    'tracking_number', s.tracking_number,
    'tracking_url', s.tracking_url,
    'dispatched_at', s.dispatched_at,
    'delivered_at', s.delivered_at,
    'cancel_reason', s.cancel_reason,
    'shipping_address', s.shipping_address_json,
    'billing_address', s.billing_address_json,
    'deleted_at', s.deleted_at,
    'sold_at', s.sold_at,
    'updated_at', s.updated_at,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', si.id, 'product_id', si.product_id, 'variant_id', si.variant_id,
        'name', si.name, 'sku', si.sku, 'variant_label', si.variant_label,
        'image_url', si.image_url, 'quantity', si.quantity, 'unit_price', si.unit_price,
        'unit_cost', si.unit_cost, 'discount', si.discount, 'tax_amount', si.tax_amount,
        'line_total', si.total_price, 'notes', si.notes, 'modifiers', si.modifiers_json
      ) order by si.created_at)
      from public.sale_items si where si.sale_id = s.id
    ), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'mode', p.mode_code, 'amount', p.amount, 'paid_at', p.created_at))
      from public.payments p where p.sale_id = s.id
    ), '[]'::jsonb)
  )
  from public.sales s
  left join public.customers c on c.id = s.customer_id
  left join public.channel_order_map m on m.pos_sale_id = s.id
  where s.id = p_sale;
$$;

create or replace function public.enqueue_order_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_row record; v_sale uuid; v_store uuid; v_type text; v_payload jsonb;
begin
  if coalesce(current_setting('app.order_sync', true), '') = '1' then return coalesce(NEW, OLD); end if;
  if TG_TABLE_NAME = 'sales' then
    if TG_OP = 'DELETE' then
      v_sale := OLD.id;
      select store_order_id into v_store from channel_order_map where pos_sale_id = v_sale limit 1;
      if v_store is null then return OLD; end if;
      insert into channel_sync_outbox(event_type, payload)
      values ('order_delete', jsonb_build_object('type','order_delete','store_order_id',v_store,'pos_sale_id',v_sale));
      return OLD;
    end if;
    v_row := NEW;
    v_sale := v_row.id;
    v_store := coalesce(v_row.store_order_id, v_row.id);
    insert into channel_order_map(store_order_id, store_order_number, pos_sale_id, invoice_number, channel)
    values (v_store, v_row.invoice_number, v_row.id, v_row.invoice_number, coalesce(v_row.channel,'pos'))
    on conflict (store_order_id) do update set
      store_order_number = excluded.store_order_number,
      pos_sale_id = excluded.pos_sale_id,
      invoice_number = excluded.invoice_number,
      channel = excluded.channel,
      updated_at = now();
    v_payload := public.catalog_order_payload(v_row.id);
    v_type := case when v_row.deleted_at is not null or v_row.status in ('void','cancelled','deleted') then 'order_delete' else 'order_upsert' end;
    if v_type = 'order_delete' then
      v_payload := v_payload || jsonb_build_object('type','order_delete');
    else
      v_payload := v_payload || jsonb_build_object('type','order_upsert');
    end if;
    insert into channel_sync_outbox(event_type, payload) values (v_type, v_payload);
    return NEW;
  elsif TG_TABLE_NAME = 'sale_items' then
    if TG_OP = 'DELETE' then v_sale := OLD.sale_id; else v_sale := NEW.sale_id; end if;
    select store_order_id into v_store from channel_order_map where pos_sale_id = v_sale limit 1;
    if v_store is null then return coalesce(NEW, OLD); end if;
    v_payload := public.catalog_order_payload(v_sale) || jsonb_build_object('type','order_upsert');
    insert into channel_sync_outbox(event_type, payload) values ('order_upsert', v_payload);
    return coalesce(NEW, OLD);
  end if;
  return coalesce(NEW, OLD);
end; $$;

drop trigger if exists trg_order_sync_sales on public.sales;
create trigger trg_order_sync_sales after insert or update or delete on public.sales
  for each row execute function public.enqueue_order_change();
drop trigger if exists trg_order_sync_items on public.sale_items;
create trigger trg_order_sync_items after insert or update or delete on public.sale_items
  for each row execute function public.enqueue_order_change();

create or replace function public.channel_order_outbox_batch(p_limit integer default 50)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  with pending as (
    select id, event_type, payload from public.channel_sync_outbox
     where status = 'pending' and event_type in ('order_upsert','order_delete')
     order by created_at limit greatest(1, least(coalesce(p_limit, 50), 200))
  )
  select coalesce(jsonb_agg(jsonb_build_object('outbox_id', p.id, 'event_type', p.event_type, 'payload', p.payload)), '[]'::jsonb)
  from pending p;
$$;
revoke all on function public.channel_order_outbox_batch(integer) from public, anon, authenticated;
grant execute on function public.channel_order_outbox_batch(integer) to service_role;
revoke all on function public.catalog_order_payload(uuid) from public, anon, authenticated;
grant execute on function public.catalog_order_payload(uuid) to service_role;

-- ####### SOURCE: supabase/migrations/0047_order_mirror.sql #######
-- 0047_order_mirror.sql — Phase 2D e-store order -> POS mirrored sale (channel='online', no stock deduction here)
create or replace function public.online_order_mirror(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store uuid := nullif(p->>'store_order_id','')::uuid;
  v_sale uuid;
  v_del boolean := coalesce(p->>'action','upsert') = 'delete';
  v_status text := lower(coalesce(p->>'status','pending'));
  v_sale_status text;
  v_fulfill text := lower(coalesce(p->>'fulfillment_status','unfulfilled'));
  v_pay text := lower(coalesce(p->>'payment_status','unpaid'));
  v_invoice text;
  v_order_number text := nullif(p->>'order_number','');
  v_item jsonb; v_idx int := 0;
  v_pp uuid; v_pv uuid;
  v_product uuid; v_variant uuid;
  v_qty numeric; v_price numeric; v_total numeric;
  v_result jsonb;
  v_cust_name text := nullif(p->>'customer_name','');
begin
  if v_store is null or op is null then raise exception 'store_order_id/operation_id required' using errcode='22023'; end if;
  perform set_config('app.order_sync','1',true);
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;

  select pos_sale_id into v_sale from channel_order_map where store_order_id = v_store limit 1;

  if v_del then
    if v_sale is not null then
      update sales set deleted_at = now(), status = 'cancelled', fulfillment_status = 'cancelled', updated_at = now() where id = v_sale;
    end if;
    v_result := jsonb_build_object('ok',true,'pos_sale_id',v_sale,'deleted',true);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'order_delete',v_result) on conflict do nothing;
    return v_result;
  end if;

  v_sale_status := case
    when v_status in ('delivered','completed') then 'completed'
    when v_status in ('cancelled','canceled') then 'cancelled'
    when v_status in ('refunded','returned') then 'refunded'
    when v_status = 'void' then 'void'
    when v_status in ('shipped','out_for_delivery') then 'shipped'
    when v_status = 'confirmed' then 'confirmed'
    when v_status = 'processing' then 'processing'
    else 'pending' end;

  if v_sale is null then
    v_sale := gen_random_uuid();
    v_invoice := 'ONL-' || upper(coalesce(substring(nullif(p->>'order_number','') from 1 for 16), substring(v_store::text from 1 for 8))) || '-' || substring(op::text from 1 for 4);
    insert into channel_order_map(store_order_id, store_order_number, pos_sale_id, invoice_number, channel, sync_status, last_synced_at)
    values (v_store, v_order_number, v_sale, v_invoice, 'online', 'synced', now())
    on conflict (store_order_id) do update set pos_sale_id = excluded.pos_sale_id, store_order_number = excluded.store_order_number,
      invoice_number = excluded.invoice_number, channel = 'online', sync_status = 'synced', last_synced_at = now(), updated_at = now();
    insert into sales (
      id, operation_id, invoice_number, device_id, customer_id, customer_name, subtotal, discount_amount,
      tax_amount, extra_charges, total_amount, tendered_amount, change_amount, payment_method, status,
      refunded_amount, notes, sold_at, created_at, updated_at, channel, order_type, fulfillment_status,
      payment_status, due_amount, order_number, store_order_id, shipping_amount, discount_code,
      customer_notes, staff_notes, courier_name, tracking_number, tracking_url, delivered_at, cancel_reason,
      shipping_address_json, billing_address_json
    ) values (
      v_sale, op, v_invoice, 'estore', null, coalesce(v_cust_name,'Online Customer'),
      coalesce((p->>'subtotal')::numeric,0), coalesce((p->>'discount_amount')::numeric,0),
      coalesce((p->>'tax_amount')::numeric,0), coalesce((p->>'extra_charges')::numeric,0),
      coalesce((p->>'total')::numeric,0), coalesce((p->>'tendered_amount')::numeric, coalesce((p->>'paid_amount')::numeric,0)),
      0, coalesce(nullif(p->>'payment_method',''),'online'), v_sale_status,
      coalesce((p->>'refunded_amount')::numeric,0), p->>'notes', coalesce((p->>'sold_at')::timestamptz, now()), now(), now(),
      'online', 'delivery', v_fulfill, v_pay, coalesce((p->>'due_amount')::numeric,0),
      coalesce(v_order_number, p->>'invoice_number'), v_store, coalesce((p->>'shipping_amount')::numeric,0),
      p->>'discount_code', p->>'notes', p->>'staff_notes', p->>'courier_name', p->>'tracking_number', p->>'tracking_url',
      nullif(p->>'delivered_at','')::timestamptz, p->>'cancel_reason', p->'shipping_address', p->'billing_address'
    );
  else
    update sales set
      customer_name = coalesce(v_cust_name, customer_name),
      subtotal = coalesce((p->>'subtotal')::numeric, subtotal),
      discount_amount = coalesce((p->>'discount_amount')::numeric, discount_amount),
      tax_amount = coalesce((p->>'tax_amount')::numeric, tax_amount),
      extra_charges = coalesce((p->>'extra_charges')::numeric, extra_charges),
      total_amount = coalesce((p->>'total')::numeric, total_amount),
      tendered_amount = coalesce((p->>'tendered_amount')::numeric, tendered_amount),
      payment_method = coalesce(nullif(p->>'payment_method',''), payment_method),
      status = v_sale_status,
      refunded_amount = coalesce((p->>'refunded_amount')::numeric, refunded_amount),
      notes = coalesce(p->>'notes', notes),
      channel = 'online',
      fulfillment_status = v_fulfill,
      payment_status = v_pay,
      due_amount = coalesce((p->>'due_amount')::numeric, due_amount),
      order_number = coalesce(v_order_number, order_number),
      shipping_amount = coalesce((p->>'shipping_amount')::numeric, shipping_amount),
      discount_code = coalesce(p->>'discount_code', discount_code),
      staff_notes = coalesce(p->>'staff_notes', staff_notes),
      courier_name = coalesce(p->>'courier_name', courier_name),
      tracking_number = coalesce(p->>'tracking_number', tracking_number),
      tracking_url = coalesce(p->>'tracking_url', tracking_url),
      delivered_at = coalesce(nullif(p->>'delivered_at','')::timestamptz, delivered_at),
      cancel_reason = coalesce(p->>'cancel_reason', cancel_reason),
      shipping_address_json = coalesce(p->'shipping_address', shipping_address_json),
      billing_address_json = coalesce(p->'billing_address', billing_address_json),
      deleted_at = null,
      sync_version = coalesce(sync_version,1) + 1,
      updated_at = now()
    where id = v_sale;
  end if;

  -- Mirror line items (replace snapshot; stock ledger is untouched here).
  delete from sale_items where sale_id = v_sale;
  for v_item in select value from jsonb_array_elements(coalesce(p->'items', '[]'::jsonb)) loop
    v_idx := v_idx + 1;
    v_pp := nullif(v_item->>'product_id','')::uuid;
    v_pv := nullif(v_item->>'variant_id','')::uuid;
    v_product := null; v_variant := null;
    if v_pp is not null then
      select m.pos_product_id, m.pos_variant_id into v_product, v_variant
        from channel_catalog_map m
       where m.store_product_id = v_pp
         and (v_pv is null or m.store_variant_id = v_pv or m.store_variant_id is null)
       order by (m.store_variant_id is not null) desc limit 1;
    end if;
    v_qty := coalesce((v_item->>'quantity')::numeric, 1);
    v_price := coalesce((v_item->>'unit_price')::numeric, 0);
    v_total := coalesce((v_item->>'line_total')::numeric, v_qty * v_price);
    insert into sale_items (
      id, operation_id, sale_id, product_id, variant_id, name, quantity, unit_price, unit_cost,
      discount, total_price, notes, sku, variant_label, image_url, modifiers_json, tax_amount, created_at
    ) values (
      gen_random_uuid(), md5(op::text || ':item:' || v_idx::text)::uuid, v_sale, v_product, coalesce(v_variant, v_pv),
      coalesce(nullif(v_item->>'name',''), 'Item'), v_qty, v_price, coalesce((v_item->>'unit_cost')::numeric,0),
      coalesce((v_item->>'discount')::numeric,0), v_total, v_item->>'notes', v_item->>'sku',
      v_item->>'variant_label', v_item->>'image_url', v_item->'modifiers', coalesce((v_item->>'tax_amount')::numeric,0), now()
    );
  end loop;

  -- Mirror a single payment summary row when paid (idempotent per operation).
  if coalesce((p->>'paid_amount')::numeric, 0) > 0 then
    insert into payments(id, operation_id, sale_id, mode_code, amount, reference, device_id, created_at)
    values (gen_random_uuid(), md5(op::text || ':payment')::uuid, v_sale,
      coalesce(nullif(p->>'payment_method',''), 'online'), (p->>'paid_amount')::numeric,
      nullif(p->>'order_number',''), 'estore', now())
    on conflict (operation_id) do nothing;
  end if;

  v_result := jsonb_build_object('ok',true,'pos_sale_id',v_sale,'invoice_number',coalesce(v_invoice,(select invoice_number from sales where id=v_sale)));
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'order_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;
revoke all on function public.online_order_mirror(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.online_order_mirror(jsonb, uuid) to service_role;


-- ####### SOURCE: supabase/migrations/0048_customer_sync.sql #######
-- 0048_customer_sync.sql — Phase 3A e-store customer/profile -> POS customer mapping (no auth/password sync)
create table if not exists public.channel_customer_map (
  id uuid primary key default gen_random_uuid(),
  store_customer_id uuid not null unique,
  pos_customer_id uuid not null unique,
  phone_normalized text,
  email_normalized text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_channel_customer_map_phone on public.channel_customer_map(phone_normalized);
create index if not exists idx_channel_customer_map_email on public.channel_customer_map(email_normalized);
alter table public.channel_customer_map enable row level security;
revoke all on table public.channel_customer_map from public, anon, authenticated;
grant all on table public.channel_customer_map to service_role;

create or replace function public.norm_phone(p text)
returns text language sql immutable as $$
  select nullif(regexp_replace(coalesce(p,''), '[^0-9]', '', 'g'), '');
$$;

create or replace function public.catalog_customer_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sid uuid := nullif(p->>'store_customer_id','')::uuid;
  pid uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
  nm text := nullif(btrim(coalesce(p->>'name','')), '');
  ph text := nullif(btrim(coalesce(p->>'phone','')), '');
  nph text := public.norm_phone(ph);
  em text := nullif(lower(btrim(coalesce(p->>'email',''))), '');
  ad text := nullif(btrim(coalesce(p->>'address','')), '');
  v_result jsonb;
begin
  if sid is null or op is null then raise exception 'store_customer_id/operation_id required' using errcode='22023'; end if;
  perform set_config('app.catalog_sync','1',true);
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;
  select pos_customer_id into pid from channel_customer_map where store_customer_id = sid limit 1;
  if del then
    if pid is not null then update customers set active = 0, deleted_at = now(), updated_at = now() where id = pid; end if;
    v_result := jsonb_build_object('ok',true,'pos_customer_id',pid);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'customer_delete',v_result) on conflict do nothing;
    return v_result;
  end if;
  if nm is null then raise exception 'name required' using errcode='22023'; end if;

  if pid is null then
    select c.id into pid from customers c
      where c.deleted_at is null and (
        (nph is not null and public.norm_phone(c.phone) = nph) or
        (em is not null and lower(c.email) = em)
      )
      order by created_at limit 1;
  end if;
  if pid is null then
    pid := gen_random_uuid();
    insert into customers(id, operation_id, name, phone, email, address, credit_limit, current_balance, active, created_at, updated_at)
    values (pid, op, nm, ph, em, ad, 0, 0, 1, now(), now());
  else
    update customers set
      name = coalesce(nm, name),
      phone = coalesce(ph, phone),
      email = coalesce(em, email),
      address = coalesce(ad, address),
      active = 1,
      deleted_at = null,
      updated_at = now()
    where id = pid;
  end if;
  insert into channel_customer_map(store_customer_id, pos_customer_id, phone_normalized, email_normalized)
  values (sid, pid, nph, em)
  on conflict (store_customer_id) do update set
    pos_customer_id = excluded.pos_customer_id,
    phone_normalized = excluded.phone_normalized,
    email_normalized = excluded.email_normalized,
    updated_at = now();
  v_result := jsonb_build_object('ok',true,'pos_customer_id',pid);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'customer_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;

revoke all on function public.catalog_customer_upsert(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.catalog_customer_upsert(jsonb, uuid) to service_role;


-- ####### SOURCE: supabase/migrations/0049_customer_push.sql #######
-- 0049_customer_push.sql — Phase 3A POS -> e-store customer profile push (no passwords/auth)
create or replace function public.enqueue_customer_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store uuid; v_type text; v_payload jsonb;
begin
  if coalesce(current_setting('app.catalog_sync', true), '') = '1' then return coalesce(NEW, OLD); end if;
  if TG_OP = 'DELETE' then
    select store_customer_id into v_store from channel_customer_map where pos_customer_id = OLD.id limit 1;
    if v_store is null then return OLD; end if;
    insert into channel_sync_outbox(event_type, payload)
    values ('customer_push', jsonb_build_object('type','customer_delete','store_customer_id',v_store,'pos_customer_id',OLD.id));
    return OLD;
  end if;
  if TG_OP = 'INSERT' then
    if not exists (select 1 from channel_customer_map where pos_customer_id = NEW.id) then
      insert into channel_customer_map(store_customer_id, pos_customer_id, phone_normalized, email_normalized)
      values (NEW.id, NEW.id, public.norm_phone(NEW.phone), nullif(lower(coalesce(NEW.email,'')),''))
      on conflict do nothing;
    end if;
  end if;
  select store_customer_id into v_store from channel_customer_map where pos_customer_id = NEW.id limit 1;
  if v_store is null then return NEW; end if;
  v_type := case when NEW.deleted_at is not null or coalesce(NEW.active,1) = 0 then 'customer_delete' else 'customer_upsert' end;
  v_payload := jsonb_build_object(
    'type', v_type, 'store_customer_id', v_store, 'pos_customer_id', NEW.id,
    'name', NEW.name, 'phone', NEW.phone, 'email', NEW.email, 'address', NEW.address,
    'active', NEW.active, 'deleted_at', NEW.deleted_at, 'updated_at', NEW.updated_at
  );
  insert into channel_sync_outbox(event_type, payload) values ('customer_push', v_payload);
  return NEW;
end; $$;

drop trigger if exists trg_customer_sync_push on public.customers;
create trigger trg_customer_sync_push after insert or update or delete on public.customers
  for each row execute function public.enqueue_customer_change();

create or replace function public.channel_customer_outbox_batch(p_limit integer default 50)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  with pending as (
    select id, event_type, payload from public.channel_sync_outbox
     where status = 'pending' and event_type = 'customer_push'
     order by created_at limit greatest(1, least(coalesce(p_limit, 50), 200))
  )
  select coalesce(jsonb_agg(jsonb_build_object('outbox_id', p.id, 'event_type', p.event_type, 'payload', p.payload)), '[]'::jsonb)
  from pending p;
$$;
revoke all on function public.channel_customer_outbox_batch(integer) from public, anon, authenticated;
grant execute on function public.channel_customer_outbox_batch(integer) to service_role;


-- ####### SOURCE: supabase/migrations/0050_credit_ledger_sync.sql #######
-- 0050_credit_ledger_sync.sql — Phase 3B e-store order credit/payment/refund events -> POS customer_ledger (central)
create or replace function public.online_customer_credit_event(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store uuid := nullif(p->>'store_customer_id','')::uuid;
  v_pos uuid;
  v_sale uuid;
  v_op uuid;
  v_amount numeric := coalesce((p->>'amount')::numeric, 0);
  v_type text := coalesce(nullif(p->>'ledger_type',''), 'sale');
  v_result jsonb;
begin
  if v_store is null or op is null then raise exception 'store_customer_id/operation_id required' using errcode='22023'; end if;
  perform set_config('app.catalog_sync','1',true);
  v_op := md5(op::text || ':credit')::uuid;
  if exists (select 1 from customer_ledger where operation_id = v_op) then
    return jsonb_build_object('ok',true,'idempotent',true);
  end if;
  select pos_customer_id into v_pos from channel_customer_map where store_customer_id = v_store limit 1;
  if v_pos is null then raise exception 'customer_mapping_missing: %', v_store using errcode='P0001'; end if;
  select pos_sale_id into v_sale from channel_order_map where store_order_id = nullif(p->>'store_order_id','')::uuid limit 1;
  insert into customer_ledger(id, operation_id, customer_id, type, amount, sale_id, payment_mode, notes, device_id, user_id, created_at)
  values (gen_random_uuid(), v_op, v_pos, v_type, v_amount, v_sale,
    coalesce(nullif(p->>'payment_mode',''),'online'), nullif(p->>'notes',''), 'estore', 'estore',
    coalesce(nullif(p->>'created_at','')::timestamptz, now()));
  update customers c set current_balance = coalesce((
    select sum(l.amount) from customer_ledger l where l.customer_id = v_pos
  ), 0), updated_at = now() where c.id = v_pos;
  v_result := jsonb_build_object('ok',true,'pos_customer_id',v_pos,'amount',v_amount,'type',v_type);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'credit_event',v_result) on conflict do nothing;
  return v_result;
end; $$;
revoke all on function public.online_customer_credit_event(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.online_customer_credit_event(jsonb, uuid) to service_role;


-- ####### SOURCE: supabase/migrations/0051_discount_sync.sql #######
-- 0051_discount_sync.sql — Phase 3C POS central discounts/coupons mapping + sync RPCs/outbox
alter table public.discounts add column if not exists code text;
alter table public.discounts add column if not exists min_cart_amount numeric;
alter table public.discounts add column if not exists usage_limit integer;
alter table public.discounts add column if not exists used_count integer not null default 0;
alter table public.discounts add column if not exists per_customer_limit integer;
alter table public.discounts add column if not exists stackable integer not null default 0;
alter table public.discounts add column if not exists channels text not null default 'pos,online';
alter table public.discounts add column if not exists deleted_at timestamptz;
create index if not exists idx_discounts_code on public.discounts(lower(code));
create index if not exists idx_discounts_code_active on public.discounts(code, active, deleted_at);

create table if not exists public.channel_discount_map (
  id uuid primary key default gen_random_uuid(),
  store_coupon_id uuid not null unique,
  pos_discount_id uuid not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.channel_discount_map enable row level security;
revoke all on table public.channel_discount_map from public, anon, authenticated;
grant all on table public.channel_discount_map to service_role;

create or replace function public.catalog_discount_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sid uuid := nullif(p->>'store_coupon_id','')::uuid;
  pid uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
  v_code text := upper(nullif(btrim(coalesce(p->>'code','')), ''));
  v_type text := case when lower(coalesce(p->>'discount_type', p->>'type','percentage')) in ('fixed','flat') then 'fixed' else 'percentage' end;
  v_val numeric := coalesce((p->>'value')::numeric, 0);
  v_min numeric := coalesce((p->>'min_cart_amount')::numeric, 0);
  v_active integer := case when (p->>'active') in ('false','0') then 0 else 1 end;
  v_existing uuid;
  v_result jsonb;
begin
  if sid is null or op is null then raise exception 'store_coupon_id/operation_id required' using errcode='22023'; end if;
  perform set_config('app.catalog_sync','1',true);
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;
  select pos_discount_id into pid from channel_discount_map where store_coupon_id = sid limit 1;
  if del then
    if pid is not null then update discounts set active = 0, deleted_at = now(), updated_at = now() where id = pid; end if;
    v_result := jsonb_build_object('ok',true,'pos_discount_id',pid);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'discount_delete',v_result) on conflict do nothing;
    return v_result;
  end if;
  if v_code is null then raise exception 'code required' using errcode='22023'; end if;
  if pid is null then
    select id into v_existing from discounts where upper(code) = v_code and (deleted_at is null) limit 1;
    if v_existing is not null then
      raise exception 'coupon_code_conflict: code % already belongs to another discount', v_code using errcode='23505';
    end if;
    pid := gen_random_uuid();
    insert into channel_discount_map(store_coupon_id, pos_discount_id) values (sid, pid);
    insert into discounts(id, operation_id, name, description, type, value, conditions, min_amount, min_cart_amount, code, active, channels, created_at, updated_at)
    values (pid, op, coalesce(nullif(p->>'name',''), v_code), coalesce(p->>'description',''), v_type, v_val, '[]', v_min, v_min, v_code, v_active, 'pos,online', now(), now());
  else
    update discounts set code = v_code, type = v_type, value = v_val, min_amount = v_min, min_cart_amount = v_min,
      description = coalesce(p->>'description', description), active = v_active, deleted_at = null, updated_at = now() where id = pid;
  end if;
  v_result := jsonb_build_object('ok',true,'pos_discount_id',pid);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'discount_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;
revoke all on function public.catalog_discount_upsert(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.catalog_discount_upsert(jsonb, uuid) to service_role;

create or replace function public.enqueue_discount_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_store uuid; v_type text; v_payload jsonb;
begin
  if coalesce(current_setting('app.catalog_sync', true), '') = '1' then return coalesce(NEW, OLD); end if;
  if TG_OP = 'DELETE' then
    select store_coupon_id into v_store from channel_discount_map where pos_discount_id = OLD.id limit 1;
    if v_store is null then return OLD; end if;
    insert into channel_sync_outbox(event_type, payload)
    values ('discount_delete', jsonb_build_object('type','discount_delete','store_coupon_id',v_store,'pos_discount_id',OLD.id));
    return OLD;
  end if;
  if TG_OP = 'INSERT' and not exists (select 1 from channel_discount_map where pos_discount_id = NEW.id) then
    insert into channel_discount_map(store_coupon_id, pos_discount_id) values (NEW.id, NEW.id) on conflict do nothing;
  end if;
  select store_coupon_id into v_store from channel_discount_map where pos_discount_id = NEW.id limit 1;
  if v_store is null then return NEW; end if;
  v_type := case when NEW.deleted_at is not null or coalesce(NEW.active,1) = 0 then 'discount_delete' else 'discount_upsert' end;
  v_payload := jsonb_build_object('type', v_type, 'store_coupon_id', v_store, 'pos_discount_id', NEW.id,
    'code', NEW.code, 'name', NEW.name, 'description', NEW.description,
    'discount_type', NEW.type, 'value', NEW.value, 'min_cart_amount', coalesce(NEW.min_cart_amount, NEW.min_amount, 0),
    'active', NEW.active, 'usage_limit', NEW.usage_limit, 'used_count', NEW.used_count, 'updated_at', NEW.updated_at);
  insert into channel_sync_outbox(event_type, payload) values ('discount_push', v_payload);
  return NEW;
end; $$;
drop trigger if exists trg_discount_sync_push on public.discounts;
create trigger trg_discount_sync_push after insert or update or delete on public.discounts
  for each row execute function public.enqueue_discount_change();

create or replace function public.channel_discount_outbox_batch(p_limit integer default 50)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  with pending as (
    select id, event_type, payload from public.channel_sync_outbox
     where status = 'pending' and event_type = 'discount_push'
     order by created_at limit greatest(1, least(coalesce(p_limit, 50), 200))
  )
  select coalesce(jsonb_agg(jsonb_build_object('outbox_id', p.id, 'event_type', p.event_type, 'payload', p.payload)), '[]'::jsonb)
  from pending p;
$$;
revoke all on function public.channel_discount_outbox_batch(integer) from public, anon, authenticated;
grant execute on function public.channel_discount_outbox_batch(integer) to service_role;


-- ####### SOURCE: supabase/migrations/0052_discount_usage.sql #######
-- 0052_discount_usage.sql — Phase 3C central coupon validation + usage counters (idempotent)
create or replace function public.catalog_discount_consume(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store uuid := nullif(p->>'store_coupon_id','')::uuid;
  v_code text := upper(nullif(btrim(coalesce(p->>'code','')), ''));
  v_subtotal numeric := coalesce((p->>'subtotal')::numeric, 0);
  v_discount record;
  v_result jsonb;
begin
  if op is null then raise exception 'operation_id required' using errcode='22023'; end if;
  perform set_config('app.catalog_sync','1',true);
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;

  select d.* into v_discount from public.discounts d
   left join public.channel_discount_map m on m.pos_discount_id = d.id
   where (v_store is not null and m.store_coupon_id = v_store)
      or (v_code is not null and upper(d.code) = v_code)
   order by (d.deleted_at is null) desc limit 1
   for update of d;

  if v_discount.id is null then
    return jsonb_build_object('ok', false, 'error', 'coupon_not_found');
  end if;
  if coalesce(v_discount.active,0) <> 1 or v_discount.deleted_at is not null then
    return jsonb_build_object('ok', false, 'error', 'coupon_inactive');
  end if;
  if v_discount.valid_to is not null and v_discount.valid_to <> '' and (v_discount.valid_to)::timestamptz < now() then
    return jsonb_build_object('ok', false, 'error', 'coupon_expired');
  end if;
  if v_discount.min_cart_amount is not null and v_subtotal > 0 and v_subtotal < v_discount.min_cart_amount then
    return jsonb_build_object('ok', false, 'error', 'min_cart_not_met');
  end if;
  if v_discount.usage_limit is not null and coalesce(v_discount.used_count,0) >= v_discount.usage_limit then
    return jsonb_build_object('ok', false, 'error', 'usage_limit_reached');
  end if;

  update public.discounts set used_count = coalesce(used_count,0) + 1, updated_at = now() where id = v_discount.id;
  v_result := jsonb_build_object('ok', true, 'pos_discount_id', v_discount.id, 'code', v_discount.code,
    'type', v_discount.type, 'value', v_discount.value, 'used_count', coalesce(v_discount.used_count,0) + 1);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'discount_consume',v_result) on conflict do nothing;
  return v_result;
end; $$;

create or replace function public.catalog_discount_release(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store uuid := nullif(p->>'store_coupon_id','')::uuid;
  v_code text := upper(nullif(btrim(coalesce(p->>'code','')), ''));
  v_id uuid;
  v_result jsonb;
begin
  if op is null then raise exception 'operation_id required' using errcode='22023'; end if;
  perform set_config('app.catalog_sync','1',true);
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;
  select d.id into v_id from public.discounts d
   left join public.channel_discount_map m on m.pos_discount_id = d.id
   where (v_store is not null and m.store_coupon_id = v_store)
      or (v_code is not null and upper(d.code) = v_code)
   limit 1;
  if v_id is null then return jsonb_build_object('ok', true, 'released', false); end if;
  update public.discounts set used_count = greatest(coalesce(used_count,0) - 1, 0), updated_at = now() where id = v_id;
  v_result := jsonb_build_object('ok', true, 'pos_discount_id', v_id, 'released', true);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'discount_release',v_result) on conflict do nothing;
  return v_result;
end; $$;
revoke all on function public.catalog_discount_consume(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.catalog_discount_release(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.catalog_discount_consume(jsonb, uuid) to service_role;
grant execute on function public.catalog_discount_release(jsonb, uuid) to service_role;


-- ####### SOURCE: supabase/migrations/0053_reconciliation.sql #######
-- 0053_reconciliation.sql — Phase 4C health expansion + ledger-only repair + outbox replay
create or replace function public.channel_sync_health()
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'products_total', (select count(*) from public.products where deleted_at is null),
    'products_mapped', (select count(distinct pos_product_id) from public.channel_catalog_map where store_variant_id is null),
    'variants_total', (select count(*) from public.product_variants where deleted_at is null),
    'variants_mapped', (select count(distinct pos_variant_id) from public.channel_catalog_map where store_variant_id is not null),
    'categories_total', (select count(*) from public.categories where deleted_at is null),
    'categories_mapped', (select count(*) from public.channel_category_map),
    'customers_total', (select count(*) from public.customers where deleted_at is null),
    'customers_mapped', (select count(*) from public.channel_customer_map),
    'orders_mapped', (select count(*) from public.channel_order_map),
    'discounts_total', (select count(*) from public.discounts where deleted_at is null),
    'discounts_mapped', (select count(*) from public.channel_discount_map),
    'stock_cache_mismatch', (
      select count(*) from public.products p
       where p.stock <> coalesce((select sum(l.quantity) from public.inventory_ledger l where l.product_id::text = p.id::text), 0)
    ),
    'variant_cache_mismatch', (
      select count(*) from public.product_variants v
       where v.stock <> coalesce((select sum(l.quantity) from public.inventory_ledger l
                                   where l.product_id::text = v.product_id::text and l.variant_id::text = v.id::text), 0)
    ),
    'outbox_pending', (select count(*) from public.channel_sync_outbox where status = 'pending'),
    'outbox_failed', (select count(*) from public.channel_sync_outbox where status = 'failed'),
    'outbox_by_type', coalesce((
      select jsonb_object_agg(event_type, cnt) from (
        select event_type, count(*) as cnt from public.channel_sync_outbox where status in ('pending','failed') group by event_type
      ) t
    ), '{}'::jsonb),
    'last_outbox_sent_at', (select max(processed_at) from public.channel_sync_outbox where status = 'sent')
  );
$$;

-- Staff-readable health wrapper (authenticated staff only; counts only, no PII/secrets).
create or replace function public.channel_sync_health_staff()
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  select public.channel_sync_health();
$$;

-- Replay failed/pending outbox events (service_role/cron or staff RPC wrapper).
create or replace function public.channel_sync_outbox_replay(p_id uuid default null, p_status text default 'failed')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_count int;
begin
  if p_id is not null then
    update public.channel_sync_outbox set status = 'pending', attempts = 0, last_error = null
      where id = p_id and status in ('failed','pending');
    get diagnostics v_count = row_count;
  else
    update public.channel_sync_outbox set status = 'pending', attempts = 0, last_error = null
      where status = coalesce(p_status, 'failed');
    get diagnostics v_count = row_count;
  end if;
  return jsonb_build_object('ok', true, 'replayed', v_count);
end; $$;

-- Repair stock caches strictly from ledger sums (never direct edits).
create or replace function public.channel_sync_reconcile_stock()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_products int; v_variants int;
begin
  perform set_config('app.catalog_sync','1',true);
  perform set_config('app.order_sync','1',true);
  update public.products p set stock = coalesce((
    select sum(l.quantity) from public.inventory_ledger l where l.product_id::text = p.id::text
  ), 0), updated_at = now()
  where p.stock <> coalesce((select sum(l.quantity) from public.inventory_ledger l where l.product_id::text = p.id::text), 0);
  get diagnostics v_products = row_count;
  update public.product_variants v set stock = coalesce((
    select sum(l.quantity) from public.inventory_ledger l
     where l.product_id::text = v.product_id::text and l.variant_id::text = v.id::text
  ), 0), updated_at = now()
  where v.stock <> coalesce((select sum(l.quantity) from public.inventory_ledger l
     where l.product_id::text = v.product_id::text and l.variant_id::text = v.id::text), 0);
  get diagnostics v_variants = row_count;
  return jsonb_build_object('ok', true, 'products_repaired', v_products, 'variants_repaired', v_variants);
end; $$;

revoke all on function public.channel_sync_health_staff() from public, anon, authenticated;
revoke all on function public.channel_sync_outbox_replay(uuid, text) from public, anon, authenticated;
revoke all on function public.channel_sync_reconcile_stock() from public, anon, authenticated;
grant execute on function public.channel_sync_health_staff() to authenticated;
grant execute on function public.channel_sync_outbox_replay(uuid, text) to service_role;
grant execute on function public.channel_sync_reconcile_stock() to service_role;


-- ####### SOURCE: supabase/migrations/0054_security_ttl.sql #######
-- 0054_security_ttl.sql — Phase 5A/5B reservation TTL config + admin role-gating of sync config/health
alter table public.channel_sync_config add column if not exists order_ttl_hours integer not null default 24;

create or replace function public.pos_staff_role()
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select su.role from public.staff_users su
   where su.is_active = 1
     and su.id::text = substring(coalesce(auth.jwt()->>'email','') from '^staff-([0-9a-fA-F-]+)@staff\.zpos\.local$')
   limit 1;
$$;

create or replace function public.pos_require_admin()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if lower(coalesce(public.pos_staff_role(),'')) <> 'admin' then
    raise exception 'admin role required' using errcode='42501';
  end if;
end; $$;

create or replace function public.get_channel_sync_config()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.pos_require_admin();
  return (
    select jsonb_build_object(
      'estore_url', estore_url, 'estore_secret', estore_secret, 'pos_sync_secret', pos_sync_secret,
      'enabled', enabled, 'order_ttl_hours', order_ttl_hours, 'updated_at', updated_at
    ) from public.channel_sync_config where id = 1
  );
end; $$;

create or replace function public.set_channel_sync_config(
  p_estore_url text, p_estore_secret text, p_pos_sync_secret text, p_enabled boolean
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.pos_require_admin();
  insert into public.channel_sync_config (id, estore_url, estore_secret, pos_sync_secret, enabled, updated_at)
  values (1, nullif(p_estore_url, ''), nullif(p_estore_secret, ''), nullif(p_pos_sync_secret, ''), coalesce(p_enabled, false), now())
  on conflict (id) do update set
    estore_url = excluded.estore_url, estore_secret = excluded.estore_secret,
    pos_sync_secret = excluded.pos_sync_secret, enabled = excluded.enabled, updated_at = now();
  return public.get_channel_sync_config();
end; $$;

create or replace function public.set_channel_sync_order_ttl(p_hours integer)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.pos_require_admin();
  update public.channel_sync_config set order_ttl_hours = greatest(1, least(coalesce(p_hours, 24), 720)), updated_at = now() where id = 1;
  return public.get_channel_sync_config();
end; $$;

create or replace function public.channel_sync_health_staff()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.pos_require_admin();
  return public.channel_sync_health();
end; $$;

create or replace function public.channel_sync_outbox_replay_staff(p_id uuid default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.pos_require_admin();
  return public.channel_sync_outbox_replay(p_id, 'failed');
end; $$;

revoke all on function public.pos_require_admin() from public, anon, authenticated;
grant execute on function public.set_channel_sync_order_ttl(integer) to authenticated;
grant execute on function public.channel_sync_outbox_replay_staff(uuid) to authenticated;


-- ####### SOURCE: supabase/migrations/0055_security_audit.sql #######
-- 0055_security_audit.sql — Phase 5B audit trail for sync config changes (secrets never logged)
create or replace function public.set_channel_sync_config(
  p_estore_url text, p_estore_secret text, p_pos_sync_secret text, p_enabled boolean
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.pos_require_admin();
  insert into public.channel_sync_config (id, estore_url, estore_secret, pos_sync_secret, enabled, updated_at)
  values (1, nullif(p_estore_url, ''), nullif(p_estore_secret, ''), nullif(p_pos_sync_secret, ''), coalesce(p_enabled, false), now())
  on conflict (id) do update set
    estore_url = excluded.estore_url, estore_secret = excluded.estore_secret,
    pos_sync_secret = excluded.pos_sync_secret, enabled = excluded.enabled, updated_at = now();
  insert into public.audit_logs(id, operation_id, action, entity_type, details, created_at)
  values (gen_random_uuid(), gen_random_uuid(), 'sync_config_update', 'channel_sync_config',
    jsonb_build_object('enabled', coalesce(p_enabled,false), 'estore_url_set', nullif(p_estore_url,'') is not null,
      'estore_secret_rotated', nullif(p_estore_secret,'') is not null,
      'pos_secret_rotated', nullif(p_pos_sync_secret,'') is not null)::text, now());
  return public.get_channel_sync_config();
end; $$;

create or replace function public.set_channel_sync_order_ttl(p_hours integer)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.pos_require_admin();
  update public.channel_sync_config set order_ttl_hours = greatest(1, least(coalesce(p_hours, 24), 720)), updated_at = now() where id = 1;
  insert into public.audit_logs(id, operation_id, action, entity_type, details, created_at)
  values (gen_random_uuid(), gen_random_uuid(), 'sync_ttl_update', 'channel_sync_config',
    jsonb_build_object('order_ttl_hours', greatest(1, least(coalesce(p_hours,24),720)))::text, now());
  return public.get_channel_sync_config();
end; $$;

create or replace function public.channel_sync_outbox_replay_staff(p_id uuid default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_res jsonb;
begin
  perform public.pos_require_admin();
  v_res := public.channel_sync_outbox_replay(p_id, 'failed');
  insert into public.audit_logs(id, operation_id, action, entity_type, details, created_at)
  values (gen_random_uuid(), gen_random_uuid(), 'sync_outbox_replay', 'channel_sync_outbox',
    jsonb_build_object('outbox_id', p_id, 'result', v_res)::text, now());
  return v_res;
end; $$;


-- ####### SOURCE: supabase/migrations/0056_customer_addresses_sync.sql #######
-- 0056_customer_addresses_sync.sql — Phase 3A structured customer addresses from e-store orders
create or replace function public.catalog_customer_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sid uuid := nullif(p->>'store_customer_id','')::uuid;
  pid uuid; del boolean := coalesce(p->>'action','upsert') = 'delete';
  nm text := nullif(btrim(coalesce(p->>'name','')), '');
  ph text := nullif(btrim(coalesce(p->>'phone','')), '');
  nph text := public.norm_phone(ph);
  em text := nullif(lower(btrim(coalesce(p->>'email',''))), '');
  ad text := nullif(btrim(coalesce(p->>'address','')), '');
  v_addr jsonb; v_idx int := 0; v_result jsonb;
begin
  if sid is null or op is null then raise exception 'store_customer_id/operation_id required' using errcode='22023'; end if;
  perform set_config('app.catalog_sync','1',true);
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;
  select pos_customer_id into pid from channel_customer_map where store_customer_id = sid limit 1;
  if del then
    if pid is not null then update customers set active = 0, deleted_at = now(), updated_at = now() where id = pid; end if;
    v_result := jsonb_build_object('ok',true,'pos_customer_id',pid);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'customer_delete',v_result) on conflict do nothing;
    return v_result;
  end if;
  if nm is null then raise exception 'name required' using errcode='22023'; end if;
  if pid is null then
    select c.id into pid from customers c where c.deleted_at is null and (
      (nph is not null and public.norm_phone(c.phone) = nph) or (em is not null and lower(c.email) = em)
    ) order by created_at limit 1;
  end if;
  if pid is null then
    pid := gen_random_uuid();
    insert into customers(id, operation_id, name, phone, email, address, credit_limit, current_balance, active, created_at, updated_at)
    values (pid, op, nm, ph, em, ad, 0, 0, 1, now(), now());
  else
    update customers set name = coalesce(nm, name), phone = coalesce(ph, phone), email = coalesce(em, email),
      address = coalesce(ad, address), active = 1, deleted_at = null, updated_at = now() where id = pid;
  end if;
  insert into channel_customer_map(store_customer_id, pos_customer_id, phone_normalized, email_normalized)
  values (sid, pid, nph, em)
  on conflict (store_customer_id) do update set pos_customer_id = excluded.pos_customer_id,
    phone_normalized = excluded.phone_normalized, email_normalized = excluded.email_normalized, updated_at = now();

  if jsonb_typeof(coalesce(p->'addresses','[]'::jsonb)) = 'array' then
    for v_addr in select value from jsonb_array_elements(p->'addresses') loop
      v_idx := v_idx + 1;
      insert into customer_addresses(id, operation_id, customer_id, label, full_name, phone, email, address_line1, address_line2, area, city, state, postal_code, country, landmark, latitude, longitude, is_default, created_at, updated_at)
      values (gen_random_uuid(), md5(op::text || ':addr:' || v_idx::text)::uuid, pid,
        nullif(v_addr->>'label',''), coalesce(nullif(v_addr->>'full_name',''), nm), coalesce(nullif(v_addr->>'phone',''), ph),
        coalesce(nullif(v_addr->>'email',''), em), v_addr->>'address_line1', v_addr->>'address_line2', v_addr->>'area',
        v_addr->>'city', v_addr->>'state', v_addr->>'postal_code', coalesce(nullif(v_addr->>'country',''),'Pakistan'),
        v_addr->>'landmark', nullif(v_addr->>'latitude','')::numeric, nullif(v_addr->>'longitude','')::numeric,
        coalesce((v_addr->>'is_default')::boolean, v_idx = 1), now(), now())
      on conflict (operation_id) do update set full_name = excluded.full_name, phone = excluded.phone,
        address_line1 = excluded.address_line1, address_line2 = excluded.address_line2, city = excluded.city,
        postal_code = excluded.postal_code, updated_at = now();
    end loop;
  end if;
  v_result := jsonb_build_object('ok',true,'pos_customer_id',pid);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'customer_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;
revoke all on function public.catalog_customer_upsert(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.catalog_customer_upsert(jsonb, uuid) to service_role;


-- ####### SOURCE: supabase/migrations/0057_variant_stock_link.sql #######
-- 0057_variant_stock_link.sql — Variant stock fully linked to inventory_ledger (product + variants + timeline)
create or replace function public.sync_variant_stock_from_ledger()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_prod_stock numeric;
  v_var_stock numeric;
begin
  -- Product stock cache = sum of ALL ledger rows for the product (variant + product-level).
  select coalesce(sum(l.quantity),0) into v_prod_stock
    from public.inventory_ledger l where l.product_id::text = NEW.product_id::text;
  update public.products set stock = v_prod_stock, updated_at = now()
   where id::text = NEW.product_id::text;

  if NEW.variant_id is not null then
    select coalesce(sum(l.quantity),0) into v_var_stock
      from public.inventory_ledger l
     where l.product_id::text = NEW.product_id::text
       and l.variant_id::text = NEW.variant_id::text;
    update public.product_variants set stock = v_var_stock, updated_at = now()
     where id::text = NEW.variant_id::text;
    update public.products p
       set variant_data_json = (
         select jsonb_agg(case when e->>'id' = NEW.variant_id::text
                               then jsonb_set(e, '{stock}', to_jsonb(v_var_stock))
                               else e end)::text
           from jsonb_array_elements(p.variant_data_json::jsonb) e
       )
     where p.id::text = NEW.product_id::text
       and p.variant_data_json is not null
       and p.variant_data_json::text not in ('', 'null')
       and p.variant_data_json::text like '%' || NEW.variant_id::text || '%';
  end if;
  return NEW;
end; $$;

drop trigger if exists trg_variant_stock_from_ledger on public.inventory_ledger;
create trigger trg_variant_stock_from_ledger after insert on public.inventory_ledger
  for each row execute function public.sync_variant_stock_from_ledger();

-- One-time backfill: give every variant its own ledger baseline (from existing variant stock)
-- and sync product_variants + variant_data_json + products.stock from ledger truth.
do $$
declare
  p record; v jsonb; vid uuid; v_stock numeric; v_sum numeric; v_cnt int; v_newjson text;
begin
  perform set_config('app.catalog_sync','1',true);
  for p in
    select id, variant_data_json from public.products
     where variant_data_json is not null and variant_data_json::text not in ('', 'null', '[]')
       and variant_data_json::text like '%"id"%'
  loop
    begin
      for v in select value from jsonb_array_elements(p.variant_data_json::jsonb) loop
        vid := nullif(v->>'id','')::uuid;
        if vid is null then continue; end if;
        v_stock := coalesce((v->>'stock')::numeric, 0);
        select count(*), coalesce(sum(quantity),0) into v_cnt, v_sum
          from public.inventory_ledger
         where product_id::text = p.id::text and variant_id::text = vid::text;
        if v_cnt = 0 then
          if v_stock <> 0 then
            insert into public.inventory_ledger(id, operation_id, product_id, variant_id, type, quantity, reference_type, reference_id, user_id, actor_id, notes, created_at)
            values (gen_random_uuid(), md5('variant-baseline:'||p.id::text||':'||vid::text)::uuid, p.id, vid,
              'INITIAL', v_stock, 'AUDIT', p.id::text, 'system', null,
              'Variant initial baseline (migrated from variant stock)', now())
            on conflict (operation_id) do nothing;
          end if;
          v_sum := v_stock;
        end if;
        insert into public.product_variants(id, operation_id, product_id, name, sku, cost_price, retail_price, stock, inventory_threshold, active, created_at, updated_at)
        values (vid, md5('variant-row:'||vid::text)::uuid, p.id,
          coalesce(nullif(v->>'cardTitle',''), nullif(v->>'option1',''), 'Default'),
          nullif(v->>'sku',''), coalesce((v->>'cost')::numeric,0), coalesce((v->>'price')::numeric,0),
          v_sum, 0, 1, now(), now())
        on conflict (id) do update set stock = excluded.stock, updated_at = now();
        select jsonb_agg(case when e->>'id' = vid::text then jsonb_set(e, '{stock}', to_jsonb(v_sum)) else e end)::text
          into v_newjson
          from jsonb_array_elements(p.variant_data_json::jsonb) e;
      end loop;
    exception when others then
      continue;
    end;
    update public.products
       set variant_data_json = coalesce(v_newjson, variant_data_json),
           stock = coalesce((select sum(l.quantity) from public.inventory_ledger l where l.product_id::text = p.id::text), 0),
           updated_at = now()
     where id = p.id;
  end loop;
end $$;


-- ####### SOURCE: supabase/migrations/0058_product_storefront_flags.sql #######
-- 0058_product_storefront_flags.sql — swatch/featured flags linked POS -> e-store storefront
alter table public.products add column if not exists enable_swatches boolean not null default true;
alter table public.products add column if not exists show_swatches_on_archive boolean not null default true;
alter table public.products add column if not exists is_featured boolean not null default false;
create or replace function public.enqueue_catalog_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store_pid uuid; v_store_vid uuid; v_type text; v_payload jsonb; v_store_parent uuid;
begin
  if coalesce(current_setting('app.catalog_sync', true), '') = '1' then return coalesce(NEW, OLD); end if;
  if TG_TABLE_NAME = 'products' then
    select store_product_id into v_store_pid from channel_catalog_map where pos_product_id = NEW.id and store_variant_id is null limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null then 'product_delete' else 'product_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'store_product_id', v_store_pid, 'pos_product_id', NEW.id,
      'name', NEW.name, 'sku', NEW.sku, 'barcode', NEW.barcode,
      'price', NEW.retail_price, 'compare_price', NEW.compare_price, 'cost', NEW.cost_price,
      'description', NEW.description, 'short_description', NEW.short_description,
      'store_slug', NEW.store_slug, 'tags_json', NEW.tags_json, 'active', NEW.active,
      'is_service', NEW.is_service, 'is_featured', NEW.is_featured,
      'enable_swatches', NEW.enable_swatches, 'show_swatches_on_archive', NEW.show_swatches_on_archive,
      'min_stock_alert', NEW.min_stock_alert,
      'image_hash', NEW.image_hash, 'variants_json', NEW.variants_json, 'variant_data_json', NEW.variant_data_json,
      'category_ids', public.catalog_product_category_ids(NEW.id),
      'primary_category_id', public.catalog_product_primary_category(NEW.id));
  elsif TG_TABLE_NAME = 'product_variants' then
    select store_product_id, store_variant_id into v_store_pid, v_store_vid from channel_catalog_map where pos_variant_id = NEW.id limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null or NEW.active = 0 then 'variant_delete' else 'variant_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'store_product_id', v_store_pid,
      'store_variant_id', v_store_vid, 'variant_id', v_store_vid, 'name', NEW.name, 'sku', NEW.sku,
      'barcode', NEW.barcode, 'price', NEW.retail_price, 'compare_price', NEW.compare_price,
      'stock', NEW.stock, 'color', NEW.color, 'color_hex', NEW.color_hex, 'size', NEW.size, 'material', NEW.material,
      'custom_option', NEW.custom_option, 'custom_value', NEW.custom_value,
      'sort_order', NEW.sort_order, 'image_url', NEW.image_url, 'image_hash', NEW.image_hash,
      'inventory_threshold', NEW.inventory_threshold, 'active', NEW.active);
  elsif TG_TABLE_NAME = 'categories' then
    select store_category_id into v_store_pid from channel_category_map where pos_category_id = NEW.id limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null then 'category_delete' else 'category_upsert' end;
    if NEW.parent_id is not null then select store_category_id into v_store_parent from channel_category_map where pos_category_id = NEW.parent_id limit 1; end if;
    v_payload := jsonb_build_object('type', v_type, 'store_category_id', v_store_pid,
      'name', NEW.name, 'slug', NEW.slug, 'description', NEW.description,
      'image_url', NEW.image_url, 'store_parent_id', v_store_parent,
      'sort_order', NEW.sort_order, 'active', NEW.active);
  elsif TG_TABLE_NAME = 'variant_presets' then
    v_type := case when NEW.deleted_at is not null then 'preset_delete' else 'preset_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'preset_id', NEW.id, 'name', NEW.name,
      'attribute', NEW.attribute, 'values', NEW.values_json, 'options_json', NEW.options_json);
  elsif TG_TABLE_NAME = 'product_images' then
    if TG_OP = 'DELETE' then
      select store_product_id into v_store_pid from channel_catalog_map where pos_product_id = OLD.product_id and store_variant_id is null limit 1;
      if v_store_pid is null then return OLD; end if;
      v_payload := jsonb_build_object('type', 'image_delete', 'store_product_id', v_store_pid,
        'image_hash', OLD.image_hash, 'storage_path', OLD.storage_path, 'mime_type', OLD.mime_type, 'file_size', OLD.file_size);
    else
      select store_product_id into v_store_pid from channel_catalog_map where pos_product_id = NEW.product_id and store_variant_id is null limit 1;
      if v_store_pid is null then return NEW; end if;
      v_payload := jsonb_build_object('type', 'image_upsert', 'store_product_id', v_store_pid,
        'image_hash', NEW.image_hash, 'storage_path', NEW.storage_path, 'mime_type', NEW.mime_type,
        'file_size', NEW.file_size,
        'is_primary', coalesce((select image_hash = NEW.image_hash from products where id = NEW.product_id), false));
    end if;
  else
    return coalesce(NEW, OLD);
  end if;
  insert into channel_sync_outbox (event_type, payload) values (v_type, v_payload);
  return coalesce(NEW, OLD);
end; $$;


-- ####### SOURCE: supabase/migrations/0059_variant_swatch_parity.sql #######
-- 0059_variant_swatch_parity.sql — variant swatch/image parity POS <-> e-store
alter table public.product_variants add column if not exists show_image_swatch boolean not null default false;
create or replace function public.enqueue_catalog_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store_pid uuid; v_store_vid uuid; v_type text; v_payload jsonb; v_store_parent uuid;
begin
  if coalesce(current_setting('app.catalog_sync', true), '') = '1' then return coalesce(NEW, OLD); end if;
  if TG_TABLE_NAME = 'products' then
    select store_product_id into v_store_pid from channel_catalog_map where pos_product_id = NEW.id and store_variant_id is null limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null then 'product_delete' else 'product_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'store_product_id', v_store_pid, 'pos_product_id', NEW.id,
      'name', NEW.name, 'sku', NEW.sku, 'barcode', NEW.barcode,
      'price', NEW.retail_price, 'compare_price', NEW.compare_price, 'cost', NEW.cost_price,
      'description', NEW.description, 'short_description', NEW.short_description,
      'store_slug', NEW.store_slug, 'tags_json', NEW.tags_json, 'active', NEW.active,
      'is_service', NEW.is_service, 'is_featured', NEW.is_featured,
      'enable_swatches', NEW.enable_swatches, 'show_swatches_on_archive', NEW.show_swatches_on_archive,
      'min_stock_alert', NEW.min_stock_alert,
      'image_hash', NEW.image_hash, 'variants_json', NEW.variants_json, 'variant_data_json', NEW.variant_data_json,
      'category_ids', public.catalog_product_category_ids(NEW.id),
      'primary_category_id', public.catalog_product_primary_category(NEW.id));
  elsif TG_TABLE_NAME = 'product_variants' then
    select store_product_id, store_variant_id into v_store_pid, v_store_vid from channel_catalog_map where pos_variant_id = NEW.id limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null or NEW.active = 0 then 'variant_delete' else 'variant_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'store_product_id', v_store_pid,
      'store_variant_id', v_store_vid, 'variant_id', v_store_vid, 'name', NEW.name, 'sku', NEW.sku,
      'barcode', NEW.barcode, 'price', NEW.retail_price, 'compare_price', NEW.compare_price,
      'stock', NEW.stock, 'color', NEW.color, 'color_hex', NEW.color_hex, 'size', NEW.size, 'material', NEW.material,
      'custom_option', NEW.custom_option, 'custom_value', NEW.custom_value,
      'sort_order', NEW.sort_order, 'image_url', NEW.image_url, 'image_hash', NEW.image_hash,
      'show_image_swatch', NEW.show_image_swatch,
      'inventory_threshold', NEW.inventory_threshold, 'active', NEW.active);
  elsif TG_TABLE_NAME = 'categories' then
    select store_category_id into v_store_pid from channel_category_map where pos_category_id = NEW.id limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null then 'category_delete' else 'category_upsert' end;
    if NEW.parent_id is not null then select store_category_id into v_store_parent from channel_category_map where pos_category_id = NEW.parent_id limit 1; end if;
    v_payload := jsonb_build_object('type', v_type, 'store_category_id', v_store_pid,
      'name', NEW.name, 'slug', NEW.slug, 'description', NEW.description,
      'image_url', NEW.image_url, 'store_parent_id', v_store_parent,
      'sort_order', NEW.sort_order, 'active', NEW.active);
  elsif TG_TABLE_NAME = 'variant_presets' then
    v_type := case when NEW.deleted_at is not null then 'preset_delete' else 'preset_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'preset_id', NEW.id, 'name', NEW.name,
      'attribute', NEW.attribute, 'values', NEW.values_json, 'options_json', NEW.options_json);
  elsif TG_TABLE_NAME = 'product_images' then
    if TG_OP = 'DELETE' then
      select store_product_id into v_store_pid from channel_catalog_map where pos_product_id = OLD.product_id and store_variant_id is null limit 1;
      if v_store_pid is null then return OLD; end if;
      v_payload := jsonb_build_object('type', 'image_delete', 'store_product_id', v_store_pid,
        'image_hash', OLD.image_hash, 'storage_path', OLD.storage_path, 'mime_type', OLD.mime_type, 'file_size', OLD.file_size);
    else
      select store_product_id into v_store_pid from channel_catalog_map where pos_product_id = NEW.product_id and store_variant_id is null limit 1;
      if v_store_pid is null then return NEW; end if;
      v_payload := jsonb_build_object('type', 'image_upsert', 'store_product_id', v_store_pid,
        'image_hash', NEW.image_hash, 'storage_path', NEW.storage_path, 'mime_type', NEW.mime_type,
        'file_size', NEW.file_size,
        'is_primary', coalesce((select image_hash = NEW.image_hash from products where id = NEW.product_id), false));
    end if;
  else
    return coalesce(NEW, OLD);
  end if;
  insert into channel_sync_outbox (event_type, payload) values (v_type, v_payload);
  return coalesce(NEW, OLD);
end; $$;


-- ####### SOURCE: supabase/migrations/0060_variant_compare_price.sql #######
-- 0060_variant_compare_price.sql — variant compare_price column (required by outbox trigger + e-store parity)
alter table public.product_variants add column if not exists compare_price numeric;


-- ####### SOURCE: supabase/migrations/0061_operator_names.sql #######
-- 0061_operator_names.sql — never show 'system' as operator; normalize legacy rows
update public.inventory_ledger set user_id = 'Administrator'
 where lower(coalesce(user_id, '')) in ('', 'system', 'unknown', 'null');
update public.variant_stock_history set cashier_name = 'Administrator'
 where lower(coalesce(cashier_name, '')) in ('', 'system', 'unknown', 'null');
update public.purchase_records set added_by = 'Administrator'
 where lower(coalesce(added_by, '')) in ('', 'system', 'unknown', 'null');


-- ####### SOURCE: supabase/migrations/0062_order_mirror_customer.sql #######
-- 0062_order_mirror_customer.sql — map e-store customer_id -> POS customer in mirrored online orders
create or replace function public.online_order_mirror(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store uuid := nullif(p->>'store_order_id','')::uuid;
  v_sale uuid;
  v_del boolean := coalesce(p->>'action','upsert') = 'delete';
  v_status text := lower(coalesce(p->>'status','pending'));
  v_sale_status text;
  v_fulfill text := lower(coalesce(p->>'fulfillment_status','unfulfilled'));
  v_pay text := lower(coalesce(p->>'payment_status','unpaid'));
  v_invoice text;
  v_order_number text := nullif(p->>'order_number','');
  v_item jsonb; v_idx int := 0;
  v_pp uuid; v_pv uuid;
  v_product uuid; v_variant uuid;
  v_qty numeric; v_price numeric; v_total numeric;
  v_result jsonb;
  v_cust_name text := nullif(p->>'customer_name','');
  v_pos_customer uuid;
begin
  if v_store is null or op is null then raise exception 'store_order_id/operation_id required' using errcode='22023'; end if;
  perform set_config('app.order_sync','1',true);
  if nullif(p->>'customer_id','') is not null then
    select pos_customer_id into v_pos_customer from channel_customer_map where store_customer_id = (p->>'customer_id')::uuid limit 1;
  end if;
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;

  select pos_sale_id into v_sale from channel_order_map where store_order_id = v_store limit 1;

  if v_del then
    if v_sale is not null then
      update sales set deleted_at = now(), status = 'cancelled', fulfillment_status = 'cancelled', updated_at = now() where id = v_sale;
    end if;
    v_result := jsonb_build_object('ok',true,'pos_sale_id',v_sale,'deleted',true);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'order_delete',v_result) on conflict do nothing;
    return v_result;
  end if;

  v_sale_status := case
    when v_status in ('delivered','completed') then 'completed'
    when v_status in ('cancelled','canceled') then 'cancelled'
    when v_status in ('refunded','returned') then 'refunded'
    when v_status = 'void' then 'void'
    when v_status in ('shipped','out_for_delivery') then 'shipped'
    when v_status = 'confirmed' then 'confirmed'
    when v_status = 'processing' then 'processing'
    else 'pending' end;

  if v_sale is null then
    v_sale := gen_random_uuid();
    v_invoice := 'ONL-' || upper(coalesce(substring(nullif(p->>'order_number','') from 1 for 16), substring(v_store::text from 1 for 8))) || '-' || substring(op::text from 1 for 4);
    insert into channel_order_map(store_order_id, store_order_number, pos_sale_id, invoice_number, channel, sync_status, last_synced_at)
    values (v_store, v_order_number, v_sale, v_invoice, 'online', 'synced', now())
    on conflict (store_order_id) do update set pos_sale_id = excluded.pos_sale_id, store_order_number = excluded.store_order_number,
      invoice_number = excluded.invoice_number, channel = 'online', sync_status = 'synced', last_synced_at = now(), updated_at = now();
    insert into sales (
      id, operation_id, invoice_number, device_id, customer_id, customer_name, subtotal, discount_amount,
      tax_amount, extra_charges, total_amount, tendered_amount, change_amount, payment_method, status,
      refunded_amount, notes, sold_at, created_at, updated_at, channel, order_type, fulfillment_status,
      payment_status, due_amount, order_number, store_order_id, shipping_amount, discount_code,
      customer_notes, staff_notes, courier_name, tracking_number, tracking_url, delivered_at, cancel_reason,
      shipping_address_json, billing_address_json
    ) values (
      v_sale, op, v_invoice, 'estore', v_pos_customer, coalesce(v_cust_name,'Online Customer'),
      coalesce((p->>'subtotal')::numeric,0), coalesce((p->>'discount_amount')::numeric,0),
      coalesce((p->>'tax_amount')::numeric,0), coalesce((p->>'extra_charges')::numeric,0),
      coalesce((p->>'total')::numeric,0), coalesce((p->>'tendered_amount')::numeric, coalesce((p->>'paid_amount')::numeric,0)),
      0, coalesce(nullif(p->>'payment_method',''),'online'), v_sale_status,
      coalesce((p->>'refunded_amount')::numeric,0), p->>'notes', coalesce((p->>'sold_at')::timestamptz, now()), now(), now(),
      'online', 'delivery', v_fulfill, v_pay, coalesce((p->>'due_amount')::numeric,0),
      coalesce(v_order_number, p->>'invoice_number'), v_store, coalesce((p->>'shipping_amount')::numeric,0),
      p->>'discount_code', p->>'notes', p->>'staff_notes', p->>'courier_name', p->>'tracking_number', p->>'tracking_url',
      nullif(p->>'delivered_at','')::timestamptz, p->>'cancel_reason', p->'shipping_address', p->'billing_address'
    );
  else
    update sales set
      customer_id = coalesce(v_pos_customer, customer_id),
      customer_name = coalesce(v_cust_name, customer_name),
      subtotal = coalesce((p->>'subtotal')::numeric, subtotal),
      discount_amount = coalesce((p->>'discount_amount')::numeric, discount_amount),
      tax_amount = coalesce((p->>'tax_amount')::numeric, tax_amount),
      extra_charges = coalesce((p->>'extra_charges')::numeric, extra_charges),
      total_amount = coalesce((p->>'total')::numeric, total_amount),
      tendered_amount = coalesce((p->>'tendered_amount')::numeric, tendered_amount),
      payment_method = coalesce(nullif(p->>'payment_method',''), payment_method),
      status = v_sale_status,
      refunded_amount = coalesce((p->>'refunded_amount')::numeric, refunded_amount),
      notes = coalesce(p->>'notes', notes),
      channel = 'online',
      fulfillment_status = v_fulfill,
      payment_status = v_pay,
      due_amount = coalesce((p->>'due_amount')::numeric, due_amount),
      order_number = coalesce(v_order_number, order_number),
      shipping_amount = coalesce((p->>'shipping_amount')::numeric, shipping_amount),
      discount_code = coalesce(p->>'discount_code', discount_code),
      staff_notes = coalesce(p->>'staff_notes', staff_notes),
      courier_name = coalesce(p->>'courier_name', courier_name),
      tracking_number = coalesce(p->>'tracking_number', tracking_number),
      tracking_url = coalesce(p->>'tracking_url', tracking_url),
      delivered_at = coalesce(nullif(p->>'delivered_at','')::timestamptz, delivered_at),
      cancel_reason = coalesce(p->>'cancel_reason', cancel_reason),
      shipping_address_json = coalesce(p->'shipping_address', shipping_address_json),
      billing_address_json = coalesce(p->'billing_address', billing_address_json),
      deleted_at = null,
      sync_version = coalesce(sync_version,1) + 1,
      updated_at = now()
    where id = v_sale;
  end if;

  -- Mirror line items (replace snapshot; stock ledger is untouched here).
  delete from sale_items where sale_id = v_sale;
  for v_item in select value from jsonb_array_elements(coalesce(p->'items', '[]'::jsonb)) loop
    v_idx := v_idx + 1;
    v_pp := nullif(v_item->>'product_id','')::uuid;
    v_pv := nullif(v_item->>'variant_id','')::uuid;
    v_product := null; v_variant := null;
    if v_pp is not null then
      select m.pos_product_id, m.pos_variant_id into v_product, v_variant
        from channel_catalog_map m
       where m.store_product_id = v_pp
         and (v_pv is null or m.store_variant_id = v_pv or m.store_variant_id is null)
       order by (m.store_variant_id is not null) desc limit 1;
    end if;
    v_qty := coalesce((v_item->>'quantity')::numeric, 1);
    v_price := coalesce((v_item->>'unit_price')::numeric, 0);
    v_total := coalesce((v_item->>'line_total')::numeric, v_qty * v_price);
    insert into sale_items (
      id, operation_id, sale_id, product_id, variant_id, name, quantity, unit_price, unit_cost,
      discount, total_price, notes, sku, variant_label, image_url, modifiers_json, tax_amount, created_at
    ) values (
      gen_random_uuid(), md5(op::text || ':item:' || v_idx::text)::uuid, v_sale, v_product, coalesce(v_variant, v_pv),
      coalesce(nullif(v_item->>'name',''), 'Item'), v_qty, v_price, coalesce((v_item->>'unit_cost')::numeric,0),
      coalesce((v_item->>'discount')::numeric,0), v_total, v_item->>'notes', v_item->>'sku',
      v_item->>'variant_label', v_item->>'image_url', v_item->'modifiers', coalesce((v_item->>'tax_amount')::numeric,0), now()
    );
  end loop;

  -- Mirror a single payment summary row when paid (idempotent per operation).
  if coalesce((p->>'paid_amount')::numeric, 0) > 0 then
    insert into payments(id, operation_id, sale_id, mode_code, amount, reference, device_id, created_at)
    values (gen_random_uuid(), md5(op::text || ':payment')::uuid, v_sale,
      coalesce(nullif(p->>'payment_method',''), 'online'), (p->>'paid_amount')::numeric,
      nullif(p->>'order_number',''), 'estore', now())
    on conflict (operation_id) do nothing;
  end if;

  v_result := jsonb_build_object('ok',true,'pos_sale_id',v_sale,'invoice_number',coalesce(v_invoice,(select invoice_number from sales where id=v_sale)));
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'order_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;
revoke all on function public.online_order_mirror(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.online_order_mirror(jsonb, uuid) to service_role;


-- ####### SOURCE: supabase/migrations/0063_sync_tables_grants.sql #######
-- 0063_sync_tables_grants.sql — pull-sync support for product_categories + customer_addresses
alter table public.product_categories add column if not exists updated_at timestamptz not null default now();
drop trigger if exists trg_product_categories_updated_at on public.product_categories;
create trigger trg_product_categories_updated_at before insert or update on public.product_categories
  for each row execute function public.set_updated_at();

grant select on public.customer_addresses to authenticated;
drop policy if exists customer_addresses_staff_read on public.customer_addresses;
create policy customer_addresses_staff_read on public.customer_addresses
  for select to authenticated using (true);

-- ensure variant_presets pull works
grant select on public.variant_presets to authenticated;
drop policy if exists variant_presets_staff_read on public.variant_presets;
create policy variant_presets_staff_read on public.variant_presets
  for select to authenticated using (true);


-- ####### SOURCE: supabase/migrations/0064_order_payload_store_ids.sql #######
-- 0064_order_payload_store_ids.sql — map order item products/variants to store ids for e-store FK safety
create or replace function public.catalog_order_payload(p_sale uuid)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'pos_sale_id', s.id,
    'store_order_id', coalesce(m.store_order_id, s.id),
    'channel', s.channel,
    'invoice_number', s.invoice_number,
    'order_number', coalesce(s.order_number, s.invoice_number),
    'order_type', s.order_type,
    'status', s.status,
    'fulfillment_status', s.fulfillment_status,
    'payment_status', s.payment_status,
    'payment_method', s.payment_method,
    'customer_id', s.customer_id,
    'customer_name', s.customer_name,
    'customer_phone', c.phone,
    'customer_email', c.email,
    'subtotal', s.subtotal,
    'discount_amount', s.discount_amount,
    'discount_code', s.discount_code,
    'tax_amount', s.tax_amount,
    'shipping_amount', s.shipping_amount,
    'extra_charges', s.extra_charges,
    'total', s.total_amount,
    'paid_amount', greatest(coalesce(s.total_amount,0) - coalesce(s.due_amount,0), 0),
    'tendered_amount', s.tendered_amount,
    'change_amount', s.change_amount,
    'due_amount', s.due_amount,
    'refunded_amount', s.refunded_amount,
    'notes', s.customer_notes,
    'staff_notes', s.staff_notes,
    'courier_name', s.courier_name,
    'tracking_number', s.tracking_number,
    'tracking_url', s.tracking_url,
    'dispatched_at', s.dispatched_at,
    'delivered_at', s.delivered_at,
    'cancel_reason', s.cancel_reason,
    'shipping_address', s.shipping_address_json,
    'billing_address', s.billing_address_json,
    'deleted_at', s.deleted_at,
    'sold_at', s.sold_at,
    'updated_at', s.updated_at,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', si.id,
        'product_id', coalesce(mv.store_product_id, mp.store_product_id),
        'variant_id', coalesce(mv.store_variant_id, nullif(si.variant_id,'')::uuid),
        'pos_product_id', si.product_id, 'pos_variant_id', si.variant_id,
        'name', si.name, 'sku', si.sku, 'variant_label', si.variant_label,
        'image_url', si.image_url, 'quantity', si.quantity, 'unit_price', si.unit_price,
        'unit_cost', si.unit_cost, 'discount', si.discount, 'tax_amount', si.tax_amount,
        'line_total', si.total_price, 'notes', si.notes, 'modifiers', si.modifiers_json
      ) order by si.created_at)
      from public.sale_items si
      left join public.channel_catalog_map mv on mv.pos_variant_id::text = si.variant_id::text
      left join public.channel_catalog_map mp on mp.pos_product_id::text = si.product_id::text and mp.store_variant_id is null
      where si.sale_id = s.id
    ), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'mode', p.mode_code, 'amount', p.amount, 'paid_at', p.created_at))
      from public.payments p where p.sale_id = s.id
    ), '[]'::jsonb)
  )
  from public.sales s
  left join public.customers c on c.id = s.customer_id
  left join public.channel_order_map m on m.pos_sale_id = s.id
  where s.id = p_sale;
$$;


-- Requeue failed/pending POS->e-store order events with refreshed mapped payload
update public.channel_sync_outbox o
   set payload = public.catalog_order_payload((o.payload->>'pos_sale_id')::uuid) || jsonb_build_object('type', o.event_type),
       status = 'pending', attempts = 0, last_error = null
 where o.event_type in ('order_upsert','order_delete')
   and o.status in ('failed','pending')
   and nullif(o.payload->>'pos_sale_id','') is not null;


-- ####### SOURCE: supabase/migrations/0065_catalog_field_parity.sql #######
-- 0065_catalog_field_parity.sql — full field parity for e-store -> POS product/variant catalog sync
create or replace function public.catalog_product_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sid uuid := nullif(p->>'store_product_id','')::uuid;
  pid uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
  nm text := nullif(p->>'name','');
  v_sku text := nullif(btrim(coalesce(p->>'sku','')), '');
  v_cat uuid := nullif(p->>'store_category_id','')::uuid;
  v_pos_cat uuid;
  v_existing_sku uuid;
  v_result jsonb;
begin
  perform set_config('app.catalog_sync','1',true);
  if sid is null or op is null then raise exception 'store_product_id/operation_id required' using errcode='22023'; end if;
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;

  select pos_product_id into pid from channel_catalog_map where store_product_id=sid and store_variant_id is null limit 1;
  if del then
    if pid is not null then update products set deleted_at=now(), active=0, updated_at=now() where id=pid; end if;
    v_result := jsonb_build_object('ok',true,'pos_product_id',pid);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'product_delete',v_result) on conflict do nothing;
    return v_result;
  end if;
  if nm is null then raise exception 'name required' using errcode='22023'; end if;

  if v_sku is not null then
    select id into v_existing_sku from products where lower(sku) = lower(v_sku) and (pid is null or id <> pid) limit 1;
    if v_existing_sku is not null then
      raise exception 'sku_conflict: SKU % already belongs to another POS product', v_sku using errcode='23505';
    end if;
  end if;

  if v_cat is not null then
    select pos_category_id into v_pos_cat from channel_category_map where store_category_id = v_cat limit 1;
  end if;

  if pid is null then
    pid := gen_random_uuid();
    insert into channel_catalog_map (id,store_product_id,store_variant_id,pos_product_id,pos_variant_id,sku,mapping_key)
    values (gen_random_uuid(),sid,null,pid,null,v_sku,'store:'||sid::text) on conflict (mapping_key) do nothing;
    insert into products (id,operation_id,name,sku,barcode,cost_price,retail_price,compare_price,stock,min_stock_alert,track_inventory,image_hash,is_service,product_type,description,short_description,tags_json,store_slug,active,category_id,is_featured,enable_swatches,show_swatches_on_archive,created_at,updated_at)
    values (pid,op,nm,v_sku,nullif(p->>'barcode',''),coalesce((p->>'cost_price')::numeric,0),coalesce((p->>'retail_price')::numeric,0),nullif(p->>'compare_price','')::numeric,0,coalesce((p->>'min_stock_alert')::numeric,5),1,nullif(p->>'image_hash',''),coalesce((p->>'is_service')::int,0),'simple',p->>'description',p->>'short_description',p->'tags_json',p->>'store_slug',coalesce((p->>'active')::int,1),v_pos_cat,coalesce((p->>'is_featured')::boolean,false),coalesce((p->>'enable_swatches')::boolean,true),coalesce((p->>'show_swatches_on_archive')::boolean,true),now(),now());
  else
    update products set name=nm, sku=coalesce(v_sku,sku), barcode=coalesce(nullif(p->>'barcode',''),barcode),
      cost_price=coalesce((p->>'cost_price')::numeric,cost_price), retail_price=coalesce((p->>'retail_price')::numeric,retail_price),
      compare_price=coalesce(nullif(p->>'compare_price','')::numeric,compare_price),
      description=coalesce(p->>'description',description), short_description=coalesce(p->>'short_description',short_description),
      tags_json=coalesce(p->'tags_json',tags_json), store_slug=coalesce(p->>'store_slug',store_slug),
      image_hash=coalesce(nullif(p->>'image_hash',''),image_hash), active=coalesce((p->>'active')::int,active),
      is_service=coalesce((p->>'is_service')::int,is_service),
      is_featured=coalesce((p->>'is_featured')::boolean,is_featured),
      enable_swatches=coalesce((p->>'enable_swatches')::boolean,enable_swatches),
      show_swatches_on_archive=coalesce((p->>'show_swatches_on_archive')::boolean,show_swatches_on_archive),
      category_id=coalesce(v_pos_cat,category_id),
      sync_version=coalesce(sync_version,1)+1, updated_at=now() where id=pid;
  end if;

  if v_pos_cat is not null then
    insert into product_categories (id,product_id,category_id,is_primary,sort_order)
    values (gen_random_uuid(),pid,v_pos_cat,true,0)
    on conflict (product_id,category_id) do nothing;
  end if;
  v_result := jsonb_build_object('ok',true,'pos_product_id',pid);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'product_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;

-- ---------- catalog_variant_upsert (idempotent, resolves POS variant via mapping) ----------
create or replace function public.catalog_variant_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sp uuid := nullif(p->>'store_product_id','')::uuid;
  pp uuid := nullif(p->>'pos_product_id','')::uuid;
  svid uuid := nullif(coalesce(p->>'store_variant_id', p->>'variant_id'),'')::uuid;
  vid uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
  v_sku text := nullif(btrim(coalesce(p->>'sku','')), '');
  v_existing_sku uuid;
  v_result jsonb;
begin
  perform set_config('app.catalog_sync','1',true);
  if op is null or svid is null then raise exception 'variant_id/operation_id required' using errcode='22023'; end if;
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;

  select pos_variant_id into vid from channel_catalog_map where store_variant_id = svid limit 1;
  if pp is null and sp is not null then
    select pos_product_id into pp from channel_catalog_map where store_product_id=sp and store_variant_id is null limit 1;
  end if;
  if pp is null then raise exception 'pos product mapping required' using errcode='P0001'; end if;
  if vid is null then vid := svid; end if;

  if del then
    update product_variants set deleted_at=now(), active=0, updated_at=now() where id=vid;
    v_result := jsonb_build_object('ok',true,'variant_id',vid);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'variant_delete',v_result) on conflict do nothing;
    return v_result;
  end if;

  if v_sku is not null then
    select id into v_existing_sku from product_variants where lower(sku) = lower(v_sku) and id <> vid limit 1;
    if v_existing_sku is not null then
      raise exception 'sku_conflict: variant SKU % already belongs to another POS variant', v_sku using errcode='23505';
    end if;
  end if;

  if sp is not null then
    insert into channel_catalog_map (id,store_product_id,store_variant_id,pos_product_id,pos_variant_id,sku,mapping_key)
    values (gen_random_uuid(),sp,svid,pp,vid,v_sku,'store:'||sp::text||':'||svid::text) on conflict (mapping_key) do nothing;
  end if;
  insert into product_variants (id,operation_id,product_id,name,sku,barcode,cost_price,retail_price,compare_price,stock,color,color_hex,size,material,custom_option,custom_value,sort_order,image_url,image_hash,show_image_swatch,inventory_threshold,active,created_at,updated_at)
  values (vid,op,pp,coalesce(nullif(p->>'name',''),'Default'),v_sku,nullif(p->>'barcode',''),nullif(p->>'cost_price','')::numeric,nullif(p->>'retail_price','')::numeric,nullif(p->>'compare_price','')::numeric,coalesce((p->>'stock')::numeric,0),p->>'color',p->>'color_hex',p->>'size',p->>'material',p->>'custom_option',p->>'custom_value',coalesce((p->>'sort_order')::int,0),p->>'image_url',p->>'image_hash',coalesce((p->>'show_image_swatch')::boolean,false),coalesce((p->>'inventory_threshold')::int,0),coalesce((p->>'active')::int,1),now(),now())
  on conflict (id) do update set name=excluded.name,sku=excluded.sku,barcode=excluded.barcode,cost_price=excluded.cost_price,retail_price=excluded.retail_price,compare_price=excluded.compare_price,color=excluded.color,color_hex=excluded.color_hex,size=excluded.size,material=excluded.material,custom_option=excluded.custom_option,custom_value=excluded.custom_value,sort_order=excluded.sort_order,image_url=excluded.image_url,image_hash=excluded.image_hash,show_image_swatch=excluded.show_image_swatch,inventory_threshold=excluded.inventory_threshold,active=excluded.active,updated_at=now();

  v_result := jsonb_build_object('ok',true,'variant_id',vid,'pos_product_id',pp);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'variant_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;
