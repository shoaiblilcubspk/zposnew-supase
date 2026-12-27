-- 0054_security_ttl.sql — Phase 5A/5B reservation TTL config + admin role-gating of sync config/health
alter table public.channel_sync_config add column if not exists order_ttl_hours integer not null default 24;

create or replace function public.pos_staff_role()
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select su.role from public.staff_users su
   where su.is_active = 1
     and su.id::text = substring(coalesce(auth.jwt()->>'email','') from '^staff-([0-9a-fA-F-]+)@staff\.zpos\.local$')
   limit 1;
$$;

create or replace function public.pos_require_admin()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if lower(coalesce(public.pos_staff_role(),'')) <> 'admin' then
    raise exception 'admin role required' using errcode='42501';
  end if;
end; $$;

create or replace function public.get_channel_sync_config()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.pos_require_admin();
  return (
    select jsonb_build_object(
      'estore_url', estore_url, 'estore_secret', estore_secret, 'pos_sync_secret', pos_sync_secret,
      'enabled', enabled, 'order_ttl_hours', order_ttl_hours, 'updated_at', updated_at
    ) from public.channel_sync_config where id = 1
  );
end; $$;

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
  return public.get_channel_sync_config();
end; $$;

create or replace function public.set_channel_sync_order_ttl(p_hours integer)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.pos_require_admin();
  update public.channel_sync_config set order_ttl_hours = greatest(1, least(coalesce(p_hours, 24), 720)), updated_at = now() where id = 1;
  return public.get_channel_sync_config();
end; $$;

create or replace function public.channel_sync_health_staff()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.pos_require_admin();
  return public.channel_sync_health();
end; $$;

create or replace function public.channel_sync_outbox_replay_staff(p_id uuid default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.pos_require_admin();
  return public.channel_sync_outbox_replay(p_id, 'failed');
end; $$;

revoke all on function public.pos_require_admin() from public, anon, authenticated;
grant execute on function public.set_channel_sync_order_ttl(integer) to authenticated;
grant execute on function public.channel_sync_outbox_replay_staff(uuid) to authenticated;
