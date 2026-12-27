-- 0060_variant_compare_price.sql — variant compare_price column (required by outbox trigger + e-store parity)
alter table public.product_variants add column if not exists compare_price numeric;
