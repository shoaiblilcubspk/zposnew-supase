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
