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
