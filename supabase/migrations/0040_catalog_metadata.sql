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
