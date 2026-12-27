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
