-- 0057_variant_stock_link.sql — Variant stock fully linked to inventory_ledger (product + variants + timeline)
create or replace function public.sync_variant_stock_from_ledger()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_prod_stock numeric;
  v_var_stock numeric;
begin
  -- Product stock cache = sum of ALL ledger rows for the product (variant + product-level).
  select coalesce(sum(l.quantity),0) into v_prod_stock
    from public.inventory_ledger l where l.product_id::text = NEW.product_id::text;
  update public.products set stock = v_prod_stock, updated_at = now()
   where id::text = NEW.product_id::text;

  if NEW.variant_id is not null then
    select coalesce(sum(l.quantity),0) into v_var_stock
      from public.inventory_ledger l
     where l.product_id::text = NEW.product_id::text
       and l.variant_id::text = NEW.variant_id::text;
    update public.product_variants set stock = v_var_stock, updated_at = now()
     where id::text = NEW.variant_id::text;
    update public.products p
       set variant_data_json = (
         select jsonb_agg(case when e->>'id' = NEW.variant_id::text
                               then jsonb_set(e, '{stock}', to_jsonb(v_var_stock))
                               else e end)::text
           from jsonb_array_elements(p.variant_data_json::jsonb) e
       )
     where p.id::text = NEW.product_id::text
       and p.variant_data_json is not null
       and p.variant_data_json::text not in ('', 'null')
       and p.variant_data_json::text like '%' || NEW.variant_id::text || '%';
  end if;
  return NEW;
end; $$;

drop trigger if exists trg_variant_stock_from_ledger on public.inventory_ledger;
create trigger trg_variant_stock_from_ledger after insert on public.inventory_ledger
  for each row execute function public.sync_variant_stock_from_ledger();

-- One-time backfill: give every variant its own ledger baseline (from existing variant stock)
-- and sync product_variants + variant_data_json + products.stock from ledger truth.
do $$
declare
  p record; v jsonb; vid uuid; v_stock numeric; v_sum numeric; v_cnt int; v_newjson text;
begin
  perform set_config('app.catalog_sync','1',true);
  for p in
    select id, variant_data_json from public.products
     where variant_data_json is not null and variant_data_json::text not in ('', 'null', '[]')
       and variant_data_json::text like '%"id"%'
  loop
    begin
      for v in select value from jsonb_array_elements(p.variant_data_json::jsonb) loop
        vid := nullif(v->>'id','')::uuid;
        if vid is null then continue; end if;
        v_stock := coalesce((v->>'stock')::numeric, 0);
        select count(*), coalesce(sum(quantity),0) into v_cnt, v_sum
          from public.inventory_ledger
         where product_id::text = p.id::text and variant_id::text = vid::text;
        if v_cnt = 0 then
          if v_stock <> 0 then
            insert into public.inventory_ledger(id, operation_id, product_id, variant_id, type, quantity, reference_type, reference_id, user_id, actor_id, notes, created_at)
            values (gen_random_uuid(), md5('variant-baseline:'||p.id::text||':'||vid::text)::uuid, p.id, vid,
              'INITIAL', v_stock, 'AUDIT', p.id::text, 'system', null,
              'Variant initial baseline (migrated from variant stock)', now())
            on conflict (operation_id) do nothing;
          end if;
          v_sum := v_stock;
        end if;
        insert into public.product_variants(id, operation_id, product_id, name, sku, cost_price, retail_price, stock, inventory_threshold, active, created_at, updated_at)
        values (vid, md5('variant-row:'||vid::text)::uuid, p.id,
          coalesce(nullif(v->>'cardTitle',''), nullif(v->>'option1',''), 'Default'),
          nullif(v->>'sku',''), coalesce((v->>'cost')::numeric,0), coalesce((v->>'price')::numeric,0),
          v_sum, 0, 1, now(), now())
        on conflict (id) do update set stock = excluded.stock, updated_at = now();
        select jsonb_agg(case when e->>'id' = vid::text then jsonb_set(e, '{stock}', to_jsonb(v_sum)) else e end)::text
          into v_newjson
          from jsonb_array_elements(p.variant_data_json::jsonb) e;
      end loop;
    exception when others then
      continue;
    end;
    update public.products
       set variant_data_json = coalesce(v_newjson, variant_data_json),
           stock = coalesce((select sum(l.quantity) from public.inventory_ledger l where l.product_id::text = p.id::text), 0),
           updated_at = now()
     where id = p.id;
  end loop;
end $$;
