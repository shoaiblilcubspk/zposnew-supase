-- 0061_operator_names.sql — never show 'system' as operator; normalize legacy rows
update public.inventory_ledger set user_id = 'Administrator'
 where lower(coalesce(user_id, '')) in ('', 'system', 'unknown', 'null');
update public.variant_stock_history set cashier_name = 'Administrator'
 where lower(coalesce(cashier_name, '')) in ('', 'system', 'unknown', 'null');
update public.purchase_records set added_by = 'Administrator'
 where lower(coalesce(added_by, '')) in ('', 'system', 'unknown', 'null');
