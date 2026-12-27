-- 0043_catalog_sync_complete.sql — Phase 1 catalog sync completion (apply after 0040-0042)
-- Adds: idempotency log, SKU conflict guard, category/preset/image RPCs, auto-mapping on
-- POS-created records, full outbox events (inserts + categories + presets + images), catalog batch.

create table if not exists public.catalog_operation_log (
  operation_id uuid primary key,
  event_type text not null,
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.catalog_operation_log enable row level security;
revoke all on table public.catalog_operation_log from public, anon, authenticated;
grant all on table public.catalog_operation_log to service_role;

alter table public.product_variants add column if not exists color_hex text;
grant select on public.variant_presets, public.product_categories to authenticated;
drop policy if exists catalog_shared_read on public.variant_presets;
create policy catalog_shared_read on public.variant_presets for select to authenticated using (true);
drop policy if exists catalog_shared_read on public.product_categories;
create policy catalog_shared_read on public.product_categories for select to authenticated using (true);
alter table public.variant_presets add column if not exists attribute text;
alter table public.variant_presets add column if not exists values_json jsonb;
alter table public.variant_presets add column if not exists deleted_at timestamptz;

-- ---------- product_categories helper: category ids (mapped) for a POS product ----------
create or replace function public.catalog_product_category_ids(p_pos uuid)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(distinct cm.store_category_id::text), '[]'::jsonb)
    from public.product_categories pc
    join public.channel_category_map cm on cm.pos_category_id = pc.category_id
   where pc.product_id = p_pos;
$$;

create or replace function public.catalog_product_primary_category(p_pos uuid)
returns uuid language sql security definer set search_path = public, pg_temp as $$
  select cm.store_category_id
    from public.products p
    join public.channel_category_map cm on cm.pos_category_id = coalesce(
      (select pc.category_id from public.product_categories pc where pc.product_id = p_pos and pc.is_primary limit 1),
      p.category_id
    )
   where p.id = p_pos
   limit 1;
$$;

-- ---------- catalog_product_upsert (idempotent, SKU conflict reject, category map) ----------
create or replace function public.catalog_product_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sid uuid := nullif(p->>'store_product_id','')::uuid;
  pid uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
  nm text := nullif(p->>'name','');
  v_sku text := nullif(btrim(coalesce(p->>'sku','')), '');
  v_cat uuid := nullif(p->>'store_category_id','')::uuid;
  v_pos_cat uuid;
  v_existing_sku uuid;
  v_result jsonb;
begin
  perform set_config('app.catalog_sync','1',true);
  if sid is null or op is null then raise exception 'store_product_id/operation_id required' using errcode='22023'; end if;
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;

  select pos_product_id into pid from channel_catalog_map where store_product_id=sid and store_variant_id is null limit 1;
  if del then
    if pid is not null then update products set deleted_at=now(), active=0, updated_at=now() where id=pid; end if;
    v_result := jsonb_build_object('ok',true,'pos_product_id',pid);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'product_delete',v_result) on conflict do nothing;
    return v_result;
  end if;
  if nm is null then raise exception 'name required' using errcode='22023'; end if;

  if v_sku is not null then
    select id into v_existing_sku from products where lower(sku) = lower(v_sku) and (pid is null or id <> pid) limit 1;
    if v_existing_sku is not null then
      raise exception 'sku_conflict: SKU % already belongs to another POS product', v_sku using errcode='23505';
    end if;
  end if;

  if v_cat is not null then
    select pos_category_id into v_pos_cat from channel_category_map where store_category_id = v_cat limit 1;
  end if;

  if pid is null then
    pid := gen_random_uuid();
    insert into channel_catalog_map (id,store_product_id,store_variant_id,pos_product_id,pos_variant_id,sku,mapping_key)
    values (gen_random_uuid(),sid,null,pid,null,v_sku,'store:'||sid::text) on conflict (mapping_key) do nothing;
    insert into products (id,operation_id,name,sku,barcode,cost_price,retail_price,compare_price,stock,min_stock_alert,track_inventory,image_hash,is_service,product_type,description,short_description,tags_json,store_slug,active,category_id,created_at,updated_at)
    values (pid,op,nm,v_sku,nullif(p->>'barcode',''),coalesce((p->>'cost_price')::numeric,0),coalesce((p->>'retail_price')::numeric,0),nullif(p->>'compare_price','')::numeric,0,coalesce((p->>'min_stock_alert')::numeric,5),1,nullif(p->>'image_hash',''),coalesce((p->>'is_service')::int,0),'simple',p->>'description',p->>'short_description',p->'tags_json',p->>'store_slug',coalesce((p->>'active')::int,1),v_pos_cat,now(),now());
  else
    update products set name=nm, sku=coalesce(v_sku,sku), barcode=coalesce(nullif(p->>'barcode',''),barcode),
      cost_price=coalesce((p->>'cost_price')::numeric,cost_price), retail_price=coalesce((p->>'retail_price')::numeric,retail_price),
      compare_price=coalesce(nullif(p->>'compare_price','')::numeric,compare_price),
      description=coalesce(p->>'description',description), short_description=coalesce(p->>'short_description',short_description),
      tags_json=coalesce(p->'tags_json',tags_json), store_slug=coalesce(p->>'store_slug',store_slug),
      image_hash=coalesce(nullif(p->>'image_hash',''),image_hash), active=coalesce((p->>'active')::int,active),
      category_id=coalesce(v_pos_cat,category_id),
      sync_version=coalesce(sync_version,1)+1, updated_at=now() where id=pid;
  end if;

  if v_pos_cat is not null then
    insert into product_categories (id,product_id,category_id,is_primary,sort_order)
    values (gen_random_uuid(),pid,v_pos_cat,true,0)
    on conflict (product_id,category_id) do nothing;
  end if;
  v_result := jsonb_build_object('ok',true,'pos_product_id',pid);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'product_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;

-- ---------- catalog_variant_upsert (idempotent, resolves POS variant via mapping) ----------
create or replace function public.catalog_variant_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sp uuid := nullif(p->>'store_product_id','')::uuid;
  pp uuid := nullif(p->>'pos_product_id','')::uuid;
  svid uuid := nullif(coalesce(p->>'store_variant_id', p->>'variant_id'),'')::uuid;
  vid uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
  v_sku text := nullif(btrim(coalesce(p->>'sku','')), '');
  v_existing_sku uuid;
  v_result jsonb;
begin
  perform set_config('app.catalog_sync','1',true);
  if op is null or svid is null then raise exception 'variant_id/operation_id required' using errcode='22023'; end if;
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;

  select pos_variant_id into vid from channel_catalog_map where store_variant_id = svid limit 1;
  if pp is null and sp is not null then
    select pos_product_id into pp from channel_catalog_map where store_product_id=sp and store_variant_id is null limit 1;
  end if;
  if pp is null then raise exception 'pos product mapping required' using errcode='P0001'; end if;
  if vid is null then vid := svid; end if;

  if del then
    update product_variants set deleted_at=now(), active=0, updated_at=now() where id=vid;
    v_result := jsonb_build_object('ok',true,'variant_id',vid);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'variant_delete',v_result) on conflict do nothing;
    return v_result;
  end if;

  if v_sku is not null then
    select id into v_existing_sku from product_variants where lower(sku) = lower(v_sku) and id <> vid limit 1;
    if v_existing_sku is not null then
      raise exception 'sku_conflict: variant SKU % already belongs to another POS variant', v_sku using errcode='23505';
    end if;
  end if;

  if sp is not null then
    insert into channel_catalog_map (id,store_product_id,store_variant_id,pos_product_id,pos_variant_id,sku,mapping_key)
    values (gen_random_uuid(),sp,svid,pp,vid,v_sku,'store:'||sp::text||':'||svid::text) on conflict (mapping_key) do nothing;
  end if;
  insert into product_variants (id,operation_id,product_id,name,sku,barcode,cost_price,retail_price,stock,color,color_hex,size,material,custom_option,custom_value,sort_order,image_url,image_hash,inventory_threshold,active,created_at,updated_at)
  values (vid,op,pp,coalesce(nullif(p->>'name',''),'Default'),v_sku,nullif(p->>'barcode',''),nullif(p->>'cost_price','')::numeric,nullif(p->>'retail_price','')::numeric,coalesce((p->>'stock')::numeric,0),p->>'color',p->>'color_hex',p->>'size',p->>'material',p->>'custom_option',p->>'custom_value',coalesce((p->>'sort_order')::int,0),p->>'image_url',p->>'image_hash',coalesce((p->>'inventory_threshold')::int,0),coalesce((p->>'active')::int,1),now(),now())
  on conflict (id) do update set name=excluded.name,sku=excluded.sku,barcode=excluded.barcode,cost_price=excluded.cost_price,retail_price=excluded.retail_price,color=excluded.color,color_hex=excluded.color_hex,size=excluded.size,material=excluded.material,custom_option=excluded.custom_option,custom_value=excluded.custom_value,sort_order=excluded.sort_order,image_url=excluded.image_url,image_hash=excluded.image_hash,inventory_threshold=excluded.inventory_threshold,active=excluded.active,updated_at=now();

  v_result := jsonb_build_object('ok',true,'variant_id',vid,'pos_product_id',pp);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'variant_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;

-- ---------- catalog_category_upsert ----------
create or replace function public.catalog_category_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sid uuid := nullif(p->>'store_category_id','')::uuid;
  pid uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
  nm text := nullif(p->>'name','');
  v_parent uuid;
  v_sparent uuid := nullif(p->>'store_parent_id','')::uuid;
  v_result jsonb;
begin
  perform set_config('app.catalog_sync','1',true);
  if sid is null or op is null then raise exception 'store_category_id/operation_id required' using errcode='22023'; end if;
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;
  select pos_category_id into pid from channel_category_map where store_category_id = sid limit 1;
  if del then
    if pid is not null then update categories set deleted_at=now(), active=0, updated_at=now() where id=pid; end if;
    v_result := jsonb_build_object('ok',true,'pos_category_id',pid);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'category_delete',v_result) on conflict do nothing;
    return v_result;
  end if;
  if nm is null then raise exception 'name required' using errcode='22023'; end if;
  if v_sparent is not null then select pos_category_id into v_parent from channel_category_map where store_category_id = v_sparent limit 1; end if;
  if pid is null then
    pid := gen_random_uuid();
    insert into channel_category_map(id,store_category_id,pos_category_id) values (gen_random_uuid(),sid,pid) on conflict do nothing;
    insert into categories(id,operation_id,name,slug,parent_id,sort_order,description,image_url,active,created_at,updated_at)
    values (pid,op,nm,coalesce(nullif(p->>'slug',''),lower(regexp_replace(nm,'[^a-zA-Z0-9]+','-','g'))),v_parent,coalesce((p->>'sort_order')::int,0),p->>'description',p->>'image_url',coalesce((p->>'active')::int,1),now(),now());
  else
    update categories set name=nm, slug=coalesce(nullif(p->>'slug',''),slug), parent_id=v_parent,
      sort_order=coalesce((p->>'sort_order')::int,sort_order), description=coalesce(p->>'description',description),
      image_url=coalesce(p->>'image_url',image_url), active=coalesce((p->>'active')::int,active), updated_at=now()
    where id=pid;
  end if;
  v_result := jsonb_build_object('ok',true,'pos_category_id',pid);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'category_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;

-- ---------- catalog_preset_upsert ----------
create or replace function public.catalog_preset_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  pid uuid := nullif(coalesce(p->>'preset_id', p->>'id'),'')::uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
  v_result jsonb;
begin
  perform set_config('app.catalog_sync','1',true);
  if pid is null or op is null then raise exception 'preset_id/operation_id required' using errcode='22023'; end if;
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;
  if del then
    update variant_presets set deleted_at=now(), updated_at=now() where id=pid;
    v_result := jsonb_build_object('ok',true,'preset_id',pid);
    insert into catalog_operation_log(operation_id,event_type,result) values (op,'preset_delete',v_result) on conflict do nothing;
    return v_result;
  end if;
  insert into variant_presets(id,name,options_json,attribute,values_json,updated_at)
  values (pid,coalesce(nullif(p->>'name',''),'Preset'),coalesce(p->'options_json','[]'::jsonb),p->>'attribute',p->'values')
  on conflict (id) do update set name=excluded.name, options_json=excluded.options_json,
    attribute=coalesce(excluded.attribute,variant_presets.attribute),
    values_json=coalesce(excluded.values_json,variant_presets.values_json),
    deleted_at=null, updated_at=now();
  v_result := jsonb_build_object('ok',true,'preset_id',pid);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'preset_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;

-- ---------- catalog_image_register ----------
create or replace function public.catalog_image_register(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_hash text := nullif(p->>'image_hash','');
  v_url text := nullif(p->>'store_url','');
  v_result jsonb;
begin
  perform set_config('app.catalog_sync','1',true);
  if op is null or v_hash is null or v_url is null then raise exception 'image_hash/store_url/operation_id required' using errcode='22023'; end if;
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;
  insert into channel_media_map(pos_image_hash,store_url,mime_type,file_size)
  values (v_hash,v_url,p->>'mime_type',(p->>'file_size')::int)
  on conflict (pos_image_hash,store_url) do update set mime_type=excluded.mime_type, file_size=excluded.file_size;
  v_result := jsonb_build_object('ok',true,'image_hash',v_hash);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'image_register',v_result) on conflict do nothing;
  return v_result;
end; $$;

-- ---------- auto-map POS-created records (before outbox triggers via trigger name order) ----------
create or replace function public.catalog_automap_product() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from channel_catalog_map where pos_product_id = NEW.id and store_variant_id is null) then
    insert into channel_catalog_map(id,store_product_id,store_variant_id,pos_product_id,pos_variant_id,sku,mapping_key)
    values (gen_random_uuid(),NEW.id,null,NEW.id,null,NEW.sku,'pos:'||NEW.id::text) on conflict do nothing;
  end if;
  return NEW;
end; $$;

create or replace function public.catalog_automap_variant() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_store uuid; v_pos uuid;
begin
  if exists (select 1 from channel_catalog_map where pos_variant_id = NEW.id) then return NEW; end if;
  select store_product_id, pos_product_id into v_store, v_pos from channel_catalog_map where pos_product_id = NEW.product_id and store_variant_id is null limit 1;
  if v_pos is null then v_store := NEW.product_id; v_pos := NEW.product_id; end if;
  insert into channel_catalog_map(id,store_product_id,store_variant_id,pos_product_id,pos_variant_id,sku,mapping_key)
  values (gen_random_uuid(),v_store,NEW.id,v_pos,NEW.id,NEW.sku,'pos:'||v_pos::text||':'||NEW.id::text) on conflict do nothing;
  return NEW;
end; $$;

create or replace function public.catalog_automap_category() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from channel_category_map where pos_category_id = NEW.id) then
    insert into channel_category_map(id,store_category_id,pos_category_id) values (gen_random_uuid(),NEW.id,NEW.id) on conflict do nothing;
  end if;
  return NEW;
end; $$;

-- ---------- unified outbox enqueue (INSERT + UPDATE) ----------
create or replace function public.enqueue_catalog_change() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store_pid uuid; v_store_vid uuid; v_type text; v_payload jsonb;
  v_store_parent uuid;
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
      'is_service', NEW.is_service, 'min_stock_alert', NEW.min_stock_alert,
      'image_hash', NEW.image_hash, 'variants_json', NEW.variants_json, 'variant_data_json', NEW.variant_data_json,
      'category_ids', public.catalog_product_category_ids(NEW.id),
      'primary_category_id', public.catalog_product_primary_category(NEW.id));
  elsif TG_TABLE_NAME = 'product_variants' then
    select store_product_id, store_variant_id into v_store_pid, v_store_vid
      from channel_catalog_map where pos_variant_id = NEW.id limit 1;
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
    return NEW;
  end if;
  insert into channel_sync_outbox (event_type, payload) values (v_type, v_payload);
  return NEW;
end; $$;

-- product_categories changes → refresh product_upsert event
create or replace function public.enqueue_product_categories_change() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_pos uuid := coalesce(NEW.product_id, OLD.product_id);
begin
  update products set updated_at = now() where id = v_pos;
  return coalesce(NEW, OLD);
end; $$;

drop trigger if exists trg_catalog_map_products on public.products;
create trigger trg_catalog_map_products after insert on public.products for each row execute function public.catalog_automap_product();
drop trigger if exists trg_catalog_map_variants on public.product_variants;
create trigger trg_catalog_map_variants after insert on public.product_variants for each row execute function public.catalog_automap_variant();
drop trigger if exists trg_catalog_map_categories on public.categories;
create trigger trg_catalog_map_categories after insert on public.categories for each row execute function public.catalog_automap_category();

drop trigger if exists trg_catalog_products_outbox on public.products;
create trigger trg_catalog_products_outbox after insert or update on public.products
  for each row execute function public.enqueue_catalog_change();
drop trigger if exists trg_catalog_variants_outbox on public.product_variants;
create trigger trg_catalog_variants_outbox after insert or update on public.product_variants
  for each row execute function public.enqueue_catalog_change();
drop trigger if exists trg_catalog_categories_outbox on public.categories;
create trigger trg_catalog_categories_outbox after insert or update on public.categories
  for each row execute function public.enqueue_catalog_change();
drop trigger if exists trg_catalog_presets_outbox on public.variant_presets;
create trigger trg_catalog_presets_outbox after insert or update on public.variant_presets
  for each row execute function public.enqueue_catalog_change();
drop trigger if exists trg_catalog_images_outbox on public.product_images;
create trigger trg_catalog_images_outbox after insert or update or delete on public.product_images
  for each row execute function public.enqueue_catalog_change();
drop trigger if exists trg_catalog_product_categories on public.product_categories;
create trigger trg_catalog_product_categories after insert or update or delete on public.product_categories
  for each row execute function public.enqueue_product_categories_change();

-- ---------- outbox batch RPCs ----------
create or replace function public.channel_outbox_batch(p_limit integer default 50)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  with pending as (
    select id, payload from public.channel_sync_outbox
     where status = 'pending' and event_type = 'stock_delta'
     order by created_at limit greatest(1, least(coalesce(p_limit, 50), 200))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'outbox_id', p.id,
    'store_product_id', p.payload->>'store_product_id',
    'store_variant_id', nullif(p.payload->>'store_variant_id', ''),
    'stock', coalesce((
      select sum(l.quantity) from public.inventory_ledger l
       where l.product_id::text = p.payload->>'pos_product_id'
         and (nullif(p.payload->>'pos_variant_id', '') is null or l.variant_id::text = p.payload->>'pos_variant_id')
    ), 0)
  )), '[]'::jsonb) from pending p;
$$;

create or replace function public.channel_catalog_outbox_batch(p_limit integer default 50)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  with pending as (
    select id, event_type, payload from public.channel_sync_outbox
     where status = 'pending' and event_type in ('product_upsert','product_delete','variant_upsert','variant_delete',
       'category_upsert','category_delete','preset_upsert','preset_delete','image_upsert','image_delete')
     order by created_at limit greatest(1, least(coalesce(p_limit, 50), 200))
  )
  select coalesce(jsonb_agg(jsonb_build_object('outbox_id', p.id, 'event_type', p.event_type, 'payload', p.payload)), '[]'::jsonb)
  from pending p;
$$;

revoke all on function public.catalog_product_upsert(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.catalog_variant_upsert(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.catalog_category_upsert(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.catalog_preset_upsert(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.catalog_image_register(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.channel_catalog_outbox_batch(integer) from public, anon, authenticated;
grant execute on function public.catalog_product_upsert(jsonb, uuid) to service_role;
grant execute on function public.catalog_variant_upsert(jsonb, uuid) to service_role;
grant execute on function public.catalog_category_upsert(jsonb, uuid) to service_role;
grant execute on function public.catalog_preset_upsert(jsonb, uuid) to service_role;
grant execute on function public.catalog_image_register(jsonb, uuid) to service_role;
grant execute on function public.channel_catalog_outbox_batch(integer) to service_role;
