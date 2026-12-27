-- 0046_order_sync.sql — Phase 2C POS -> e-store order outbox + mapping

create or replace function public.catalog_order_payload(p_sale uuid)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'pos_sale_id', s.id,
    'store_order_id', coalesce(m.store_order_id, s.id),
    'channel', s.channel,
    'invoice_number', s.invoice_number,
    'order_number', coalesce(s.order_number, s.invoice_number),
    'order_type', s.order_type,
    'status', s.status,
    'fulfillment_status', s.fulfillment_status,
    'payment_status', s.payment_status,
    'payment_method', s.payment_method,
    'customer_id', s.customer_id,
    'customer_name', s.customer_name,
    'customer_phone', c.phone,
    'customer_email', c.email,
    'subtotal', s.subtotal,
    'discount_amount', s.discount_amount,
    'discount_code', s.discount_code,
    'tax_amount', s.tax_amount,
    'shipping_amount', s.shipping_amount,
    'extra_charges', s.extra_charges,
    'total', s.total_amount,
    'paid_amount', greatest(coalesce(s.total_amount,0) - coalesce(s.due_amount,0), 0),
    'tendered_amount', s.tendered_amount,
    'change_amount', s.change_amount,
    'due_amount', s.due_amount,
    'refunded_amount', s.refunded_amount,
    'notes', s.customer_notes,
    'staff_notes', s.staff_notes,
    'courier_name', s.courier_name,
    'tracking_number', s.tracking_number,
    'tracking_url', s.tracking_url,
    'dispatched_at', s.dispatched_at,
    'delivered_at', s.delivered_at,
    'cancel_reason', s.cancel_reason,
    'shipping_address', s.shipping_address_json,
    'billing_address', s.billing_address_json,
    'deleted_at', s.deleted_at,
    'sold_at', s.sold_at,
    'updated_at', s.updated_at,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', si.id, 'product_id', si.product_id, 'variant_id', si.variant_id,
        'name', si.name, 'sku', si.sku, 'variant_label', si.variant_label,
        'image_url', si.image_url, 'quantity', si.quantity, 'unit_price', si.unit_price,
        'unit_cost', si.unit_cost, 'discount', si.discount, 'tax_amount', si.tax_amount,
        'line_total', si.total_price, 'notes', si.notes, 'modifiers', si.modifiers_json
      ) order by si.created_at)
      from public.sale_items si where si.sale_id = s.id
    ), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'mode', p.mode_code, 'amount', p.amount, 'paid_at', p.created_at))
      from public.payments p where p.sale_id = s.id
    ), '[]'::jsonb)
  )
  from public.sales s
  left join public.customers c on c.id = s.customer_id
  left join public.channel_order_map m on m.pos_sale_id = s.id
  where s.id = p_sale;
$$;

create or replace function public.enqueue_order_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_row record; v_sale uuid; v_store uuid; v_type text; v_payload jsonb;
begin
  if coalesce(current_setting('app.order_sync', true), '') = '1' then return coalesce(NEW, OLD); end if;
  if TG_TABLE_NAME = 'sales' then
    if TG_OP = 'DELETE' then
      v_sale := OLD.id;
      select store_order_id into v_store from channel_order_map where pos_sale_id = v_sale limit 1;
      if v_store is null then return OLD; end if;
      insert into channel_sync_outbox(event_type, payload)
      values ('order_delete', jsonb_build_object('type','order_delete','store_order_id',v_store,'pos_sale_id',v_sale));
      return OLD;
    end if;
    v_row := NEW;
    v_sale := v_row.id;
    v_store := coalesce(v_row.store_order_id, v_row.id);
    insert into channel_order_map(store_order_id, store_order_number, pos_sale_id, invoice_number, channel)
    values (v_store, v_row.invoice_number, v_row.id, v_row.invoice_number, coalesce(v_row.channel,'pos'))
    on conflict (store_order_id) do update set
      store_order_number = excluded.store_order_number,
      pos_sale_id = excluded.pos_sale_id,
      invoice_number = excluded.invoice_number,
      channel = excluded.channel,
      updated_at = now();
    v_payload := public.catalog_order_payload(v_row.id);
    v_type := case when v_row.deleted_at is not null or v_row.status in ('void','cancelled','deleted') then 'order_delete' else 'order_upsert' end;
    if v_type = 'order_delete' then
      v_payload := v_payload || jsonb_build_object('type','order_delete');
    else
      v_payload := v_payload || jsonb_build_object('type','order_upsert');
    end if;
    insert into channel_sync_outbox(event_type, payload) values (v_type, v_payload);
    return NEW;
  elsif TG_TABLE_NAME = 'sale_items' then
    if TG_OP = 'DELETE' then v_sale := OLD.sale_id; else v_sale := NEW.sale_id; end if;
    select store_order_id into v_store from channel_order_map where pos_sale_id = v_sale limit 1;
    if v_store is null then return coalesce(NEW, OLD); end if;
    v_payload := public.catalog_order_payload(v_sale) || jsonb_build_object('type','order_upsert');
    insert into channel_sync_outbox(event_type, payload) values ('order_upsert', v_payload);
    return coalesce(NEW, OLD);
  end if;
  return coalesce(NEW, OLD);
end; $$;

drop trigger if exists trg_order_sync_sales on public.sales;
create trigger trg_order_sync_sales after insert or update or delete on public.sales
  for each row execute function public.enqueue_order_change();
drop trigger if exists trg_order_sync_items on public.sale_items;
create trigger trg_order_sync_items after insert or update or delete on public.sale_items
  for each row execute function public.enqueue_order_change();

create or replace function public.channel_order_outbox_batch(p_limit integer default 50)
returns jsonb language sql security definer set search_path = public, pg_temp as $$
  with pending as (
    select id, event_type, payload from public.channel_sync_outbox
     where status = 'pending' and event_type in ('order_upsert','order_delete')
     order by created_at limit greatest(1, least(coalesce(p_limit, 50), 200))
  )
  select coalesce(jsonb_agg(jsonb_build_object('outbox_id', p.id, 'event_type', p.event_type, 'payload', p.payload)), '[]'::jsonb)
  from pending p;
$$;
revoke all on function public.channel_order_outbox_batch(integer) from public, anon, authenticated;
grant execute on function public.channel_order_outbox_batch(integer) to service_role;
revoke all on function public.catalog_order_payload(uuid) from public, anon, authenticated;
grant execute on function public.catalog_order_payload(uuid) to service_role;
