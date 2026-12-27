-- 0042_catalog_outbox.sql — Phase 1D POS catalog change outbox (apply after 0040/0041)
create or replace function public.enqueue_catalog_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store_pid uuid; v_store_vid uuid; v_type text; v_payload jsonb;
begin
  if TG_TABLE_NAME = 'products' then
    select store_product_id into v_store_pid from channel_catalog_map where pos_product_id = NEW.id and store_variant_id is null limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null then 'product_delete' else 'product_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'store_product_id', v_store_pid,
      'name', NEW.name, 'sku', NEW.sku, 'barcode', NEW.barcode,
      'price', NEW.retail_price, 'compare_price', NEW.compare_price, 'cost', NEW.cost_price,
      'description', NEW.description, 'short_description', NEW.short_description,
      'store_slug', NEW.store_slug, 'tags_json', NEW.tags_json, 'active', NEW.active,
      'image_hash', NEW.image_hash, 'variants_json', NEW.variants_json, 'variant_data_json', NEW.variant_data_json);
  elsif TG_TABLE_NAME = 'product_variants' then
    select store_product_id, store_variant_id into v_store_pid, v_store_vid
      from channel_catalog_map where pos_variant_id = NEW.id limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null or NEW.active = 0 then 'variant_delete' else 'variant_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'store_product_id', v_store_pid,
      'store_variant_id', v_store_vid, 'variant_id', NEW.id, 'name', NEW.name, 'sku', NEW.sku,
      'barcode', NEW.barcode, 'price', NEW.retail_price, 'compare_price', NEW.compare_price,
      'stock', NEW.stock, 'color', NEW.color, 'size', NEW.size, 'material', NEW.material,
      'custom_option', NEW.custom_option, 'custom_value', NEW.custom_value,
      'sort_order', NEW.sort_order, 'image_url', NEW.image_url, 'active', NEW.active);
  elsif TG_TABLE_NAME = 'categories' then
    select store_category_id into v_store_pid from channel_category_map where pos_category_id = NEW.id limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null then 'category_delete' else 'category_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'store_category_id', v_store_pid,
      'name', NEW.name, 'slug', NEW.slug, 'description', NEW.description,
      'image_url', NEW.image_url, 'parent_id', NEW.parent_id, 'sort_order', NEW.sort_order, 'active', NEW.active);
  end if;
  insert into channel_sync_outbox (event_type, payload) values (v_type, v_payload);
  return NEW;
end; $$;

drop trigger if exists trg_catalog_products_outbox on public.products;
create trigger trg_catalog_products_outbox after update on public.products
  for each row when (OLD.updated_at is distinct from NEW.updated_at) execute function public.enqueue_catalog_change();
drop trigger if exists trg_catalog_variants_outbox on public.product_variants;
create trigger trg_catalog_variants_outbox after update on public.product_variants
  for each row execute function public.enqueue_catalog_change();
drop trigger if exists trg_catalog_categories_outbox on public.categories;
create trigger trg_catalog_categories_outbox after update on public.categories
  for each row execute function public.enqueue_catalog_change();
