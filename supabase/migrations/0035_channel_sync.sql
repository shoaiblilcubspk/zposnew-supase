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
