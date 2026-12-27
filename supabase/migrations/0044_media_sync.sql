-- 0044_media_sync.sql — Phase 1F media pipeline: register imported e-store images into POS product_images
create or replace function public.catalog_image_register(p jsonb, op uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_hash text := nullif(p->>'image_hash','');
  v_url text := nullif(p->>'store_url','');
  v_path text := nullif(p->>'storage_path','');
  v_mime text := coalesce(nullif(p->>'mime_type',''), 'image/webp');
  v_size integer := coalesce((p->>'file_size')::int, 0);
  v_sp uuid := nullif(p->>'store_product_id','')::uuid;
  v_pp uuid := nullif(p->>'pos_product_id','')::uuid;
  v_primary boolean := coalesce((p->>'is_primary')::boolean, false);
  v_result jsonb;
begin
  if op is null or v_hash is null or v_url is null then raise exception 'image_hash/store_url/operation_id required' using errcode='22023'; end if;
  perform set_config('app.catalog_sync','1',true);
  select result into v_result from catalog_operation_log where operation_id = op;
  if v_result is not null then return v_result; end if;

  if v_pp is null and v_sp is not null then
    select pos_product_id into v_pp from channel_catalog_map where store_product_id = v_sp and store_variant_id is null limit 1;
  end if;

  insert into channel_media_map(pos_image_hash,store_url,mime_type,file_size)
  values (v_hash,v_url,v_mime,v_size)
  on conflict (pos_image_hash,store_url) do update set mime_type=excluded.mime_type, file_size=excluded.file_size;

  if v_pp is not null and v_path is not null then
    insert into product_images(id,operation_id,product_id,image_hash,storage_path,mime_type,file_size)
    values (gen_random_uuid(),op,v_pp,v_hash,v_path,v_mime,v_size)
    on conflict (operation_id) do nothing;
    if v_primary or not exists (select 1 from products where id = v_pp and image_hash is not null) then
      update products set image_hash = v_hash, updated_at = now() where id = v_pp;
    end if;
  end if;

  v_result := jsonb_build_object('ok',true,'image_hash',v_hash,'pos_product_id',v_pp,'stored',(v_path is not null));
  insert into catalog_operation_log(operation_id,event_type,result) values (op,'image_register',v_result) on conflict do nothing;
  return v_result;
end; $$;
revoke all on function public.catalog_image_register(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.catalog_image_register(jsonb, uuid) to service_role;
