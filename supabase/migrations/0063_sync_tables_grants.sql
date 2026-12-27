-- 0063_sync_tables_grants.sql — pull-sync support for product_categories + customer_addresses
alter table public.product_categories add column if not exists updated_at timestamptz not null default now();
drop trigger if exists trg_product_categories_updated_at on public.product_categories;
create trigger trg_product_categories_updated_at before insert or update on public.product_categories
  for each row execute function public.set_updated_at();

grant select on public.customer_addresses to authenticated;
drop policy if exists customer_addresses_staff_read on public.customer_addresses;
create policy customer_addresses_staff_read on public.customer_addresses
  for select to authenticated using (true);

-- ensure variant_presets pull works
grant select on public.variant_presets to authenticated;
drop policy if exists variant_presets_staff_read on public.variant_presets;
create policy variant_presets_staff_read on public.variant_presets
  for select to authenticated using (true);
