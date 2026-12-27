-- 0050_credit_ledger_sync.sql — Phase 3B e-store order credit/payment/refund events -> POS customer_ledger (central)
create or replace function public.online_customer_credit_event(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store uuid := nullif(p->>'store_customer_id','')::uuid;
  v_pos uuid;
  v_sale uuid;
  v_op uuid;
  v_amount numeric := coalesce((p->>'amount')::numeric, 0);
  v_type text := coalesce(nullif(p->>'ledger_type',''), 'sale');
  v_result jsonb;
begin
  if v_store is null or op is null then raise exception 'store_customer_id/operation_id required' using errcode='22023'; end if;
  perform set_config('app.catalog_sync','1',true);
  v_op := md5(op::text || ':credit')::uuid;
  if exists (select 1 from customer_ledger where operation_id = v_op) then
    return jsonb_build_object('ok',true,'idempotent',true);
  end if;
  select pos_customer_id into v_pos from channel_customer_map where store_customer_id = v_store limit 1;
  if v_pos is null then raise exception 'customer_mapping_missing: %', v_store using errcode='P0001'; end if;
  select pos_sale_id into v_sale from channel_order_map where store_order_id = nullif(p->>'store_order_id','')::uuid limit 1;
  insert into customer_ledger(id, operation_id, customer_id, type, amount, sale_id, payment_mode, notes, device_id, user_id, created_at)
  values (gen_random_uuid(), v_op, v_pos, v_type, v_amount, v_sale,
    coalesce(nullif(p->>'payment_mode',''),'online'), nullif(p->>'notes',''), 'estore', 'estore',
    coalesce(nullif(p->>'created_at','')::timestamptz, now()));
  update customers c set current_balance = coalesce((
    select sum(l.amount) from customer_ledger l where l.customer_id = v_pos
  ), 0), updated_at = now() where c.id = v_pos;
  v_result := jsonb_build_object('ok',true,'pos_customer_id',v_pos,'amount',v_amount,'type',v_type);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'credit_event',v_result) on conflict do nothing;
  return v_result;
end; $$;
revoke all on function public.online_customer_credit_event(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.online_customer_credit_event(jsonb, uuid) to service_role;
