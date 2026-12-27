-- 0055_security_audit.sql — Phase 5B audit trail for sync config changes (secrets never logged)
create or replace function public.set_channel_sync_config(
  p_estore_url text, p_estore_secret text, p_pos_sync_secret text, p_enabled boolean
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.pos_require_admin();
  insert into public.channel_sync_config (id, estore_url, estore_secret, pos_sync_secret, enabled, updated_at)
  values (1, nullif(p_estore_url, ''), nullif(p_estore_secret, ''), nullif(p_pos_sync_secret, ''), coalesce(p_enabled, false), now())
  on conflict (id) do update set
    estore_url = excluded.estore_url, estore_secret = excluded.estore_secret,
    pos_sync_secret = excluded.pos_sync_secret, enabled = excluded.enabled, updated_at = now();
  insert into public.audit_logs(id, operation_id, action, entity_type, details, created_at)
  values (gen_random_uuid(), gen_random_uuid(), 'sync_config_update', 'channel_sync_config',
    jsonb_build_object('enabled', coalesce(p_enabled,false), 'estore_url_set', nullif(p_estore_url,'') is not null,
      'estore_secret_rotated', nullif(p_estore_secret,'') is not null,
      'pos_secret_rotated', nullif(p_pos_sync_secret,'') is not null)::text, now());
  return public.get_channel_sync_config();
end; $$;

create or replace function public.set_channel_sync_order_ttl(p_hours integer)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.pos_require_admin();
  update public.channel_sync_config set order_ttl_hours = greatest(1, least(coalesce(p_hours, 24), 720)), updated_at = now() where id = 1;
  insert into public.audit_logs(id, operation_id, action, entity_type, details, created_at)
  values (gen_random_uuid(), gen_random_uuid(), 'sync_ttl_update', 'channel_sync_config',
    jsonb_build_object('order_ttl_hours', greatest(1, least(coalesce(p_hours,24),720)))::text, now());
  return public.get_channel_sync_config();
end; $$;

create or replace function public.channel_sync_outbox_replay_staff(p_id uuid default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_res jsonb;
begin
  perform public.pos_require_admin();
  v_res := public.channel_sync_outbox_replay(p_id, 'failed');
  insert into public.audit_logs(id, operation_id, action, entity_type, details, created_at)
  values (gen_random_uuid(), gen_random_uuid(), 'sync_outbox_replay', 'channel_sync_outbox',
    jsonb_build_object('outbox_id', p_id, 'result', v_res)::text, now());
  return v_res;
end; $$;
