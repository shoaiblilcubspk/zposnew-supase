-- 0049_customer_push.sql — Phase 3A POS -> e-store customer profile push (no passwords/auth)
create or replace function public.enqueue_customer_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_store uuid; v_type text; v_payload jsonb;
begin
  if coalesce(current_setting('app.catalog_sync', true), '') = '1' then return coalesce(NEW, OLD); end if;
  if TG_OP = 'DELETE' then
    select store_customer_id into v_store from channel_customer_map where pos_customer_id = OLD.id limit 1;
    if v_store is null then return OLD; end if;
    insert into channel_sync_outbox(event_type, payload)
    values ('customer_push', jsonb_build_object('type','customer_delete','store_customer_id',v_store,'pos_customer_id',OLD.id));
    return OLD;
  end if;
  if TG_OP = 'INSERT' then
    if not exists (select 1 from channel_customer_map where pos_customer_id = NEW.id) then
      insert into channel_customer_map(store_customer_id, pos_customer_id, phone_normalized, email_normalized)
      values (NEW.id, NEW.id, public.norm_phone(NEW.phone), nullif(lower(coalesce(NEW.email,'')),''))
      on conflict do nothing;
    end if;
  end if;
  select store_customer_id into v_store from channel_customer_map where pos_customer_id = NEW.id limit 1;
  if v_store is null then return NEW; end if;
  v_type := case when NEW.deleted_at is not null or coalesce(NEW.active,1) = 0 then 'customer_delete' else 'customer_upsert' end;
  v_payload := jsonb_build_object(
    'type', v_type, 'store_customer_id', v_store, 'pos_customer_id', NEW.id,
    'name', NEW.name, 'phone', NEW.phone, 'email', NEW.email, 'address', NEW.address,
    'active', NEW.active, 'deleted_at', NEW.deleted_at, 'updated_at', NEW.updated_at
  );
  insert into channel_sync_outbox(event_type, payload) values ('customer_push', v_payload);
  return NEW;
end; $$;

drop trigger if exists trg_customer_sync_push on public.customers;
create trigger trg_customer_sync_push after insert or update or delete on public.customers
  for each row execute function public.enqueue_customer_change();

create or replace function public.channel_customer_outbox_batch(p_limit integer default 50)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  with pending as (
    select id, event_type, payload from public.channel_sync_outbox
     where status = 'pending' and event_type = 'customer_push'
     order by created_at limit greatest(1, least(coalesce(p_limit, 50), 200))
  )
  select coalesce(jsonb_agg(jsonb_build_object('outbox_id', p.id, 'event_type', p.event_type, 'payload', p.payload)), '[]'::jsonb)
  from pending p;
$$;
revoke all on function public.channel_customer_outbox_batch(integer) from public, anon, authenticated;
grant execute on function public.channel_customer_outbox_batch(integer) to service_role;
