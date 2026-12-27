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
