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
