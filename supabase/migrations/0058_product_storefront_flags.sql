-- 0058_product_storefront_flags.sql — swatch/featured flags linked POS -> e-store storefront
alter table public.products add column if not exists enable_swatches boolean not null default true;
alter table public.products add column if not exists show_swatches_on_archive boolean not null default true;
alter table public.products add column if not exists is_featured boolean not null default false;
create or replace function public.enqueue_catalog_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store_pid uuid; v_store_vid uuid; v_type text; v_payload jsonb; v_store_parent uuid;
begin
  if coalesce(current_setting('app.catalog_sync', true), '') = '1' then return coalesce(NEW, OLD); end if;
  if TG_TABLE_NAME = 'products' then
    select store_product_id into v_store_pid from channel_catalog_map where pos_product_id = NEW.id and store_variant_id is null limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null then 'product_delete' else 'product_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'store_product_id', v_store_pid, 'pos_product_id', NEW.id,
      'name', NEW.name, 'sku', NEW.sku, 'barcode', NEW.barcode,
      'price', NEW.retail_price, 'compare_price', NEW.compare_price, 'cost', NEW.cost_price,
      'description', NEW.description, 'short_description', NEW.short_description,
      'store_slug', NEW.store_slug, 'tags_json', NEW.tags_json, 'active', NEW.active,
      'is_service', NEW.is_service, 'is_featured', NEW.is_featured,
      'enable_swatches', NEW.enable_swatches, 'show_swatches_on_archive', NEW.show_swatches_on_archive,
      'min_stock_alert', NEW.min_stock_alert,
      'image_hash', NEW.image_hash, 'variants_json', NEW.variants_json, 'variant_data_json', NEW.variant_data_json,
      'category_ids', public.catalog_product_category_ids(NEW.id),
      'primary_category_id', public.catalog_product_primary_category(NEW.id));
  elsif TG_TABLE_NAME = 'product_variants' then
    select store_product_id, store_variant_id into v_store_pid, v_store_vid from channel_catalog_map where pos_variant_id = NEW.id limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null or NEW.active = 0 then 'variant_delete' else 'variant_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'store_product_id', v_store_pid,
      'store_variant_id', v_store_vid, 'variant_id', v_store_vid, 'name', NEW.name, 'sku', NEW.sku,
      'barcode', NEW.barcode, 'price', NEW.retail_price, 'compare_price', NEW.compare_price,
      'stock', NEW.stock, 'color', NEW.color, 'color_hex', NEW.color_hex, 'size', NEW.size, 'material', NEW.material,
      'custom_option', NEW.custom_option, 'custom_value', NEW.custom_value,
      'sort_order', NEW.sort_order, 'image_url', NEW.image_url, 'image_hash', NEW.image_hash,
      'inventory_threshold', NEW.inventory_threshold, 'active', NEW.active);
  elsif TG_TABLE_NAME = 'categories' then
    select store_category_id into v_store_pid from channel_category_map where pos_category_id = NEW.id limit 1;
    if v_store_pid is null then return NEW; end if;
    v_type := case when NEW.deleted_at is not null then 'category_delete' else 'category_upsert' end;
    if NEW.parent_id is not null then select store_category_id into v_store_parent from channel_category_map where pos_category_id = NEW.parent_id limit 1; end if;
    v_payload := jsonb_build_object('type', v_type, 'store_category_id', v_store_pid,
      'name', NEW.name, 'slug', NEW.slug, 'description', NEW.description,
      'image_url', NEW.image_url, 'store_parent_id', v_store_parent,
      'sort_order', NEW.sort_order, 'active', NEW.active);
  elsif TG_TABLE_NAME = 'variant_presets' then
    v_type := case when NEW.deleted_at is not null then 'preset_delete' else 'preset_upsert' end;
    v_payload := jsonb_build_object('type', v_type, 'preset_id', NEW.id, 'name', NEW.name,
      'attribute', NEW.attribute, 'values', NEW.values_json, 'options_json', NEW.options_json);
  elsif TG_TABLE_NAME = 'product_images' then
    if TG_OP = 'DELETE' then
      select store_product_id into v_store_pid from channel_catalog_map where pos_product_id = OLD.product_id and store_variant_id is null limit 1;
      if v_store_pid is null then return OLD; end if;
      v_payload := jsonb_build_object('type', 'image_delete', 'store_product_id', v_store_pid,
        'image_hash', OLD.image_hash, 'storage_path', OLD.storage_path, 'mime_type', OLD.mime_type, 'file_size', OLD.file_size);
    else
      select store_product_id into v_store_pid from channel_catalog_map where pos_product_id = NEW.product_id and store_variant_id is null limit 1;
      if v_store_pid is null then return NEW; end if;
      v_payload := jsonb_build_object('type', 'image_upsert', 'store_product_id', v_store_pid,
        'image_hash', NEW.image_hash, 'storage_path', NEW.storage_path, 'mime_type', NEW.mime_type,
        'file_size', NEW.file_size,
        'is_primary', coalesce((select image_hash = NEW.image_hash from products where id = NEW.product_id), false));
    end if;
  else
    return coalesce(NEW, OLD);
  end if;
  insert into channel_sync_outbox (event_type, payload) values (v_type, v_payload);
  return coalesce(NEW, OLD);
end; $$;
