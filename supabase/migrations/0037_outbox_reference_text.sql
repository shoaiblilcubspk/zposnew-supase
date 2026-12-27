-- 0037: outbox reference_id may carry non-UUID reference_type ids (product/invoice ids)
alter table public.channel_sync_outbox alter column reference_id type text;
