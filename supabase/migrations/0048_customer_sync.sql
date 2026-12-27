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
