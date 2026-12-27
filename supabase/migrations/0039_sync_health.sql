-- 0039_sync_health.sql
-- Read-only reconciliation/health snapshot for POS <-> e-store sync (service_role only).
create or replace function public.channel_sync_health()
returns jsonb
language sql
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'products_total', (select count(*) from public.products),
    'products_mapped', (select count(distinct pos_product_id) from public.channel_catalog_map where store_variant_id is null),
    'variants_total', (select count(*) from public.product_variants),
    'variants_mapped', (select count(distinct pos_variant_id) from public.channel_catalog_map where store_variant_id is not null),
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
    'outbox_failed', (select count(*) from public.channel_sync_outbox where status = 'failed')
  );
$$;

revoke all on function public.channel_sync_health() from public, anon, authenticated;
grant execute on function public.channel_sync_health() to service_role;
