-- 0032_server_authoritative_stock_recompute.sql
-- ============================================================================
-- SERVER-AUTHORITATIVE STOCK CACHE (Rule 7 / §1.7 cross-device correctness)
-- ============================================================================
-- `products.stock` is a fast-read cache of the append-only `inventory_ledger`
-- (stock truth = SUM(quantity)). Two offline devices that both sold/adjusted the
-- same product each compute their own cache value locally; when both bundles are
-- pushed, the last `products` upsert wins and the cache can drift from the
-- merged ledger (e.g. both devices started at 10 and each sold 1 -> ledger sum
-- is 8 while last writer's cache says 9 -> devices show mismatched stock).
--
-- Fix: inside the SAME atomic `apply_bundle` transaction, after all rows apply,
-- recompute `products.stock` from the ledger for every product that received an
-- `inventory_ledger` row in this bundle. The products row is updated in place,
-- the existing `updated_at` trigger stamps server time, and every other device
-- pulls the corrected cache on its next sync. The client payload stock is still
-- written for bundles that never touch the ledger (services / untracked items).
-- Additive / idempotent: CREATE OR REPLACE of the function only.
-- ============================================================================
create or replace function public.apply_bundle(
  p_operation_id text,
  p_action       text,
  p_rows         jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_denied text[] := array['bundle_operations','repair_quarantine','_migrations','sync_pull_cursor','sync_queue','sequence_registry'];
  v_append_only text[] := array[
    'inventory_ledger','sale_items','sale_voids','sale_refunds',
    'payments','customer_ledger','audit_logs',
    'stock_history','variant_stock_history','price_history','sale_audit_log',
    'barcode_print_log'
  ];
  v_existing jsonb; v_found boolean; v_row jsonb; v_table text; v_op text; v_payload jsonb;
  v_cols text; v_set text; v_count integer := 0; v_result jsonb;
  v_seq_col text; v_val text; v_num_txt text; v_prefix text; v_width int;
  v_maxnum bigint; v_newnum bigint; v_newval text; v_try int;
  v_renumbered jsonb := '[]'::jsonb;
  v_stock_pids text[] := array[]::text[];
  v_pid text;
begin
  select true, result into v_found, v_existing from public.bundle_operations where operation_id = p_operation_id;
  if v_found then return coalesce(v_existing, jsonb_build_object('replayed', true)); end if;

  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_table := v_row->>'table'; v_op := v_row->>'op'; v_payload := v_row->'payload';

    if v_table is null or v_table = any(v_denied) or to_regclass('public.' || v_table) is null then
      raise exception 'apply_bundle: table % not allowed', v_table;
    end if;
    if v_payload is null then raise exception 'apply_bundle: null payload for table %', v_table; end if;

    -- Track every product whose stock ledger moved in this bundle (for recompute below).
    if v_table = 'inventory_ledger' and v_op <> 'delete' and nullif(v_payload->>'product_id', '') is not null then
      v_stock_pids := v_stock_pids || (v_payload->>'product_id');
    end if;

    if v_op = 'delete' then
      execute format('delete from public.%I where id::text = $1', v_table) using (v_payload->>'id');
    else
      select string_agg(format('%I', k), ', ') into v_cols from jsonb_object_keys(v_payload) k;
      if v_cols is null then raise exception 'apply_bundle: empty payload for table %', v_table; end if;

      if v_table = any(v_append_only) then
        execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (operation_id) do nothing', v_table, v_cols, v_cols, v_table) using v_payload;
      else
        -- Is this table registered as carrying a cross-device sequence column?
        select column_name into v_seq_col from public.sequence_registry where table_name = v_table limit 1;

        select string_agg(format('%I = excluded.%I', k, k), ', ') into v_set from jsonb_object_keys(v_payload) k where k <> 'id';

        v_try := 0;
        loop
          begin
            if v_set is null then
              execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (id) do nothing', v_table, v_cols, v_cols, v_table) using v_payload;
            else
              execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (id) do update set %s', v_table, v_cols, v_cols, v_table, v_set) using v_payload;
            end if;
            exit; -- success
          exception when unique_violation then
            -- Only a registered sequence column may be auto-resolved; anything else is a real error.
            if v_seq_col is null then raise; end if;
            v_try := v_try + 1;
            if v_try > 100 then raise exception 'apply_bundle: could not allocate free %.% after 100 tries', v_table, v_seq_col; end if;

            v_val := v_payload->>v_seq_col;
            if v_val is null then raise; end if;

            -- Split into prefix + trailing numeric part (e.g. 'INV-1016' -> 'INV-' , '1016').
            v_num_txt := substring(v_val from '(\d+)$');
            if v_num_txt is null then raise; end if;
            v_prefix := left(v_val, length(v_val) - length(v_num_txt));
            v_width := length(v_num_txt);

            -- Next free value = max existing numeric suffix (same prefix) + 1, never below the client's.
            execute format(
              'select coalesce(max((substring(%I from ''(\d+)$''))::bigint), 0) from public.%I where %I like $1',
              v_seq_col, v_table, v_seq_col
            ) into v_maxnum using (v_prefix || '%');

            v_newnum := greatest(v_maxnum, v_num_txt::bigint) + 1;
            v_newval := v_prefix || lpad(v_newnum::text, v_width, '0');

            v_renumbered := v_renumbered || jsonb_build_object(
              'table', v_table, 'id', v_payload->>'id', 'column', v_seq_col,
              'old', v_val, 'new', v_newval
            );
            v_payload := jsonb_set(v_payload, array[v_seq_col], to_jsonb(v_newval));
          end;
        end loop;
      end if;
    end if;
    v_count := v_count + 1;
  end loop;

  -- Server-authoritative stock cache: ledger is the truth (Rule 7). Recompute for every
  -- product touched by an inventory_ledger row in this bundle so concurrent offline
  -- devices converge to the same stock on the server and on every pull.
  if array_length(v_stock_pids, 1) is not null then
    for v_pid in select distinct unnest(v_stock_pids) loop
      update public.products p
         set stock = coalesce((
               select sum(l.quantity)
                 from public.inventory_ledger l
                where l.product_id::text = p.id::text
             ), 0)
       where p.id::text = v_pid;
    end loop;
  end if;

  v_result := jsonb_build_object('ok', true, 'action', p_action, 'rows_applied', v_count, 'renumbered', v_renumbered);
  insert into public.bundle_operations (operation_id, action, result) values (p_operation_id, p_action, v_result) on conflict (operation_id) do nothing;
  return v_result;
end;
$$;

revoke all on function public.apply_bundle(text, text, jsonb) from public, anon;
grant execute on function public.apply_bundle(text, text, jsonb) to authenticated, service_role;
