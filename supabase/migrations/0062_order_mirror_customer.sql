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
