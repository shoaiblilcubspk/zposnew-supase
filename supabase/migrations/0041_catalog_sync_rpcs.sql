-- 0041_catalog_sync_rpcs.sql — Phase 1C catalog sync RPCs (after 0040; service_role only)
create or replace function public.catalog_product_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sid uuid := nullif(p->>'store_product_id','')::uuid;
  pid uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
  nm text := nullif(p->>'name','');
begin
  if sid is null or op is null then raise exception 'store_product_id/operation_id required'; end if;
  select pos_product_id into pid from channel_catalog_map where store_product_id=sid and store_variant_id is null limit 1;
  if del then
    if pid is not null then update products set deleted_at=now(), active=0, updated_at=now() where id=pid; end if;
    return jsonb_build_object('ok',true,'pos_product_id',pid);
  end if;
  if nm is null then raise exception 'name required'; end if;
  if pid is null then
    pid := gen_random_uuid();
    insert into products (id,operation_id,name,sku,barcode,cost_price,retail_price,compare_price,stock,min_stock_alert,track_inventory,image_hash,is_service,product_type,description,short_description,tags_json,store_slug,active,created_at,updated_at)
    values (pid,op,nm,nullif(p->>'sku',''),nullif(p->>'barcode',''),coalesce((p->>'cost_price')::numeric,0),coalesce((p->>'retail_price')::numeric,0),nullif(p->>'compare_price','')::numeric,0,coalesce((p->>'min_stock_alert')::numeric,5),1,nullif(p->>'image_hash',''),coalesce((p->>'is_service')::int,0),'simple',p->>'description',p->>'short_description',p->'tags_json',p->>'store_slug',coalesce((p->>'active')::int,1),now(),now());
    insert into channel_catalog_map (id,store_product_id,store_variant_id,pos_product_id,pos_variant_id,sku,mapping_key)
    values (gen_random_uuid(),sid,null,pid,null,coalesce(p->>'sku',''),'store:'||sid::text) on conflict (mapping_key) do nothing;
  else
    update products set name=nm, sku=coalesce(nullif(p->>'sku',''),sku), barcode=coalesce(nullif(p->>'barcode',''),barcode),
      cost_price=coalesce((p->>'cost_price')::numeric,cost_price), retail_price=coalesce((p->>'retail_price')::numeric,retail_price),
      compare_price=coalesce(nullif(p->>'compare_price','')::numeric,compare_price),
      description=coalesce(p->>'description',description), short_description=coalesce(p->>'short_description',short_description),
      tags_json=coalesce(p->'tags_json',tags_json), store_slug=coalesce(p->>'store_slug',store_slug),
      image_hash=coalesce(nullif(p->>'image_hash',''),image_hash), active=coalesce((p->>'active')::int,active),
      sync_version=coalesce(sync_version,1)+1, updated_at=now() where id=pid;
  end if;
  return jsonb_build_object('ok',true,'pos_product_id',pid);
end; $$;

create or replace function public.catalog_variant_upsert(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  sp uuid := nullif(p->>'store_product_id','')::uuid;
  pp uuid := nullif(p->>'pos_product_id','')::uuid;
  vid uuid := nullif(p->>'variant_id','')::uuid;
  del boolean := coalesce(p->>'action','upsert') = 'delete';
begin
  if pp is null and sp is not null then select pos_product_id into pp from channel_catalog_map where store_product_id=sp and store_variant_id is null limit 1; end if;
  if pp is null or vid is null or op is null then raise exception 'product/variant_id/operation_id required'; end if;
  if del then
    update product_variants set deleted_at=now(), active=0, updated_at=now() where id=vid;
    return jsonb_build_object('ok',true,'variant_id',vid);
  end if;
  insert into product_variants (id,operation_id,product_id,name,sku,barcode,cost_price,retail_price,stock,color,size,material,custom_option,custom_value,sort_order,image_url,image_hash,inventory_threshold,active,created_at,updated_at)
  values (vid,op,pp,coalesce(nullif(p->>'name',''),'Default'),nullif(p->>'sku',''),nullif(p->>'barcode',''),nullif(p->>'cost_price','')::numeric,nullif(p->>'retail_price','')::numeric,coalesce((p->>'stock')::numeric,0),p->>'color',p->>'size',p->>'material',p->>'custom_option',p->>'custom_value',coalesce((p->>'sort_order')::int,0),p->>'image_url',p->>'image_hash',coalesce((p->>'inventory_threshold')::int,0),coalesce((p->>'active')::int,1),now(),now())
  on conflict (id) do update set name=excluded.name,sku=excluded.sku,barcode=excluded.barcode,cost_price=excluded.cost_price,retail_price=excluded.retail_price,color=excluded.color,size=excluded.size,material=excluded.material,custom_option=excluded.custom_option,custom_value=excluded.custom_value,sort_order=excluded.sort_order,image_url=excluded.image_url,image_hash=excluded.image_hash,inventory_threshold=excluded.inventory_threshold,active=excluded.active,updated_at=now();
  if sp is not null then
    insert into channel_catalog_map (id,store_product_id,store_variant_id,pos_product_id,pos_variant_id,sku,mapping_key)
    values (gen_random_uuid(),sp,vid,pp,vid,coalesce(p->>'sku',''),'store:'||sp::text||':'||vid::text) on conflict (mapping_key) do nothing;
  end if;
  return jsonb_build_object('ok',true,'variant_id',vid,'pos_product_id',pp);
end; $$;

revoke all on function public.catalog_product_upsert(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.catalog_variant_upsert(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.catalog_product_upsert(jsonb, uuid) to service_role;
grant execute on function public.catalog_variant_upsert(jsonb, uuid) to service_role;
