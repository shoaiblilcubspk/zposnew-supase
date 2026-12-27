-- 0064_order_payload_store_ids.sql — map order item products/variants to store ids for e-store FK safety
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
        'id', si.id,
        'product_id', coalesce(mv.store_product_id, mp.store_product_id),
        'variant_id', coalesce(mv.store_variant_id, nullif(si.variant_id,'')::uuid),
        'pos_product_id', si.product_id, 'pos_variant_id', si.variant_id,
        'name', si.name, 'sku', si.sku, 'variant_label', si.variant_label,
        'image_url', si.image_url, 'quantity', si.quantity, 'unit_price', si.unit_price,
        'unit_cost', si.unit_cost, 'discount', si.discount, 'tax_amount', si.tax_amount,
        'line_total', si.total_price, 'notes', si.notes, 'modifiers', si.modifiers_json
      ) order by si.created_at)
      from public.sale_items si
      left join public.channel_catalog_map mv on mv.pos_variant_id::text = si.variant_id::text
      left join public.channel_catalog_map mp on mp.pos_product_id::text = si.product_id::text and mp.store_variant_id is null
      where si.sale_id = s.id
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


-- Requeue failed/pending POS->e-store order events with refreshed mapped payload
update public.channel_sync_outbox o
   set payload = public.catalog_order_payload((o.payload->>'pos_sale_id')::uuid) || jsonb_build_object('type', o.event_type),
       status = 'pending', attempts = 0, last_error = null
 where o.event_type in ('order_upsert','order_delete')
   and o.status in ('failed','pending')
   and nullif(o.payload->>'pos_sale_id','') is not null;
