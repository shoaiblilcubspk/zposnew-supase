-- 0053_reconciliation.sql — Phase 4C health expansion + ledger-only repair + outbox replay
create or replace function public.channel_sync_health()
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'products_total', (select count(*) from public.products where deleted_at is null),
    'products_mapped', (select count(distinct pos_product_id) from public.channel_catalog_map where store_variant_id is null),
    'variants_total', (select count(*) from public.product_variants where deleted_at is null),
    'variants_mapped', (select count(distinct pos_variant_id) from public.channel_catalog_map where store_variant_id is not null),
    'categories_total', (select count(*) from public.categories where deleted_at is null),
    'categories_mapped', (select count(*) from public.channel_category_map),
    'customers_total', (select count(*) from public.customers where deleted_at is null),
    'customers_mapped', (select count(*) from public.channel_customer_map),
    'orders_mapped', (select count(*) from public.channel_order_map),
    'discounts_total', (select count(*) from public.discounts where deleted_at is null),
    'discounts_mapped', (select count(*) from public.channel_discount_map),
    'stock_cache_mismatch', (
      select count(*) from public.products p
       where p.stock <> coalesce((select sum(l.quantity) from public.inventory_ledger l where l.product_id::text = p.id::text), 0)
    ),
    'variant_cache_mismatch', (
      select count(*) from public.product_variants v
       where v.stock <> coalesce((select sum(l.quantity) from public.inventory_ledger l
                                   where l.product_id::text = v.product_id::text and l.variant_id::text = v.id::text), 0)
    ),
    'outbox_pending', (select count(*) from public.channel_sync_outbox where status = 'pending'),
    'outbox_failed', (select count(*) from public.channel_sync_outbox where status = 'failed'),
    'outbox_by_type', coalesce((
      select jsonb_object_agg(event_type, cnt) from (
        select event_type, count(*) as cnt from public.channel_sync_outbox where status in ('pending','failed') group by event_type
      ) t
    ), '{}'::jsonb),
    'last_outbox_sent_at', (select max(processed_at) from public.channel_sync_outbox where status = 'sent')
  );
$$;

-- Staff-readable health wrapper (authenticated staff only; counts only, no PII/secrets).
create or replace function public.channel_sync_health_staff()
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  select public.channel_sync_health();
$$;

-- Replay failed/pending outbox events (service_role/cron or staff RPC wrapper).
create or replace function public.channel_sync_outbox_replay(p_id uuid default null, p_status text default 'failed')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_count int;
begin
  if p_id is not null then
    update public.channel_sync_outbox set status = 'pending', attempts = 0, last_error = null
      where id = p_id and status in ('failed','pending');
    get diagnostics v_count = row_count;
  else
    update public.channel_sync_outbox set status = 'pending', attempts = 0, last_error = null
      where status = coalesce(p_status, 'failed');
    get diagnostics v_count = row_count;
  end if;
  return jsonb_build_object('ok', true, 'replayed', v_count);
end; $$;

-- Repair stock caches strictly from ledger sums (never direct edits).
create or replace function public.channel_sync_reconcile_stock()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_products int; v_variants int;
begin
  perform set_config('app.catalog_sync','1',true);
  perform set_config('app.order_sync','1',true);
  update public.products p set stock = coalesce((
    select sum(l.quantity) from public.inventory_ledger l where l.product_id::text = p.id::text
  ), 0), updated_at = now()
  where p.stock <> coalesce((select sum(l.quantity) from public.inventory_ledger l where l.product_id::text = p.id::text), 0);
  get diagnostics v_products = row_count;
  update public.product_variants v set stock = coalesce((
    select sum(l.quantity) from public.inventory_ledger l
     where l.product_id::text = v.product_id::text and l.variant_id::text = v.id::text
  ), 0), updated_at = now()
  where v.stock <> coalesce((select sum(l.quantity) from public.inventory_ledger l
     where l.product_id::text = v.product_id::text and l.variant_id::text = v.id::text), 0);
  get diagnostics v_variants = row_count;
  return jsonb_build_object('ok', true, 'products_repaired', v_products, 'variants_repaired', v_variants);
end; $$;

revoke all on function public.channel_sync_health_staff() from public, anon, authenticated;
revoke all on function public.channel_sync_outbox_replay(uuid, text) from public, anon, authenticated;
revoke all on function public.channel_sync_reconcile_stock() from public, anon, authenticated;
grant execute on function public.channel_sync_health_staff() to authenticated;
grant execute on function public.channel_sync_outbox_replay(uuid, text) to service_role;
grant execute on function public.channel_sync_reconcile_stock() to service_role;
