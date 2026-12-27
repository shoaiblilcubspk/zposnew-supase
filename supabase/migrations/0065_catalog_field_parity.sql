-- 0065_catalog_field_parity.sql — full field parity for e-store -> POS product/variant catalog sync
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
    insert into products (id,operation_id,name,sku,barcode,cost_price,retail_price,compare_price,stock,min_stock_alert,track_inventory,image_hash,is_service,product_type,description,short_description,tags_json,store_slug,active,category_id,is_featured,enable_swatches,show_swatches_on_archive,created_at,updated_at)
    values (pid,op,nm,v_sku,nullif(p->>'barcode',''),coalesce((p->>'cost_price')::numeric,0),coalesce((p->>'retail_price')::numeric,0),nullif(p->>'compare_price','')::numeric,0,coalesce((p->>'min_stock_alert')::numeric,5),1,nullif(p->>'image_hash',''),coalesce((p->>'is_service')::int,0),'simple',p->>'description',p->>'short_description',p->'tags_json',p->>'store_slug',coalesce((p->>'active')::int,1),v_pos_cat,coalesce((p->>'is_featured')::boolean,false),coalesce((p->>'enable_swatches')::boolean,true),coalesce((p->>'show_swatches_on_archive')::boolean,true),now(),now());
  else
    update products set name=nm, sku=coalesce(v_sku,sku), barcode=coalesce(nullif(p->>'barcode',''),barcode),
      cost_price=coalesce((p->>'cost_price')::numeric,cost_price), retail_price=coalesce((p->>'retail_price')::numeric,retail_price),
      compare_price=coalesce(nullif(p->>'compare_price','')::numeric,compare_price),
      description=coalesce(p->>'description',description), short_description=coalesce(p->>'short_description',short_description),
      tags_json=coalesce(p->'tags_json',tags_json), store_slug=coalesce(p->>'store_slug',store_slug),
      image_hash=coalesce(nullif(p->>'image_hash',''),image_hash), active=coalesce((p->>'active')::int,active),
      is_service=coalesce((p->>'is_service')::int,is_service),
      is_featured=coalesce((p->>'is_featured')::boolean,is_featured),
      enable_swatches=coalesce((p->>'enable_swatches')::boolean,enable_swatches),
      show_swatches_on_archive=coalesce((p->>'show_swatches_on_archive')::boolean,show_swatches_on_archive),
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
  insert into product_variants (id,operation_id,product_id,name,sku,barcode,cost_price,retail_price,compare_price,stock,color,color_hex,size,material,custom_option,custom_value,sort_order,image_url,image_hash,show_image_swatch,inventory_threshold,active,created_at,updated_at)
  values (vid,op,pp,coalesce(nullif(p->>'name',''),'Default'),v_sku,nullif(p->>'barcode',''),nullif(p->>'cost_price','')::numeric,nullif(p->>'retail_price','')::numeric,nullif(p->>'compare_price','')::numeric,coalesce((p->>'stock')::numeric,0),p->>'color',p->>'color_hex',p->>'size',p->>'material',p->>'custom_option',p->>'custom_value',coalesce((p->>'sort_order')::int,0),p->>'image_url',p->>'image_hash',coalesce((p->>'show_image_swatch')::boolean,false),coalesce((p->>'inventory_threshold')::int,0),coalesce((p->>'active')::int,1),now(),now())
  on conflict (id) do update set name=excluded.name,sku=excluded.sku,barcode=excluded.barcode,cost_price=excluded.cost_price,retail_price=excluded.retail_price,compare_price=excluded.compare_price,color=excluded.color,color_hex=excluded.color_hex,size=excluded.size,material=excluded.material,custom_option=excluded.custom_option,custom_value=excluded.custom_value,sort_order=excluded.sort_order,image_url=excluded.image_url,image_hash=excluded.image_hash,show_image_swatch=excluded.show_image_swatch,inventory_threshold=excluded.inventory_threshold,active=excluded.active,updated_at=now();

  v_result := jsonb_build_object('ok',true,'variant_id',vid,'pos_product_id',pp);
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'variant_upsert',v_result) on conflict do nothing;
  return v_result;
end; $$;

