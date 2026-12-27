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
