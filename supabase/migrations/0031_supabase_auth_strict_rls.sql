-- 0031_supabase_auth_strict_rls.sql
-- ============================================================================
-- SUPABASE AUTH SESSIONS + STRICT AUTHENTICATED-ONLY RLS (clone-ready)
-- ============================================================================
-- Before: single-shop permissive policies granted `anon` (and authenticated) full CRUD on
-- every business table + storage buckets, because the client had no Supabase Auth session.
-- Now: the app acquires a real Supabase Auth session via the `staff-auth` Edge Function
-- (which verifies the synced staff_users PBKDF2 hash server-side). Local/offline staff
-- login is unchanged; only cloud push/pull/storage require the authenticated JWT.
--
-- This migration:
--   1. Makes apply_bundle SECURITY DEFINER (pinned search_path) so ALL business writes still
--      flow through the ONE atomic bundle RPC even though direct table writes are revoked.
--   2. Enables RLS on every public table with explicit policies:
--        - business/synced tables: SELECT for authenticated only (read mirror/pull).
--        - infra tables (_migrations, bundle_operations, repair_quarantine,
--          sequence_registry): service_role-only policy, zero client access.
--   3. Revokes ALL privileges from anon (tables, sequences, functions, schema usage) and
--      makes future postgres-created objects default-closed for anon/authenticated until a
--      migration explicitly grants + policies them (complete-ship rule §1.5.12).
--   4. Revokes INSERT/UPDATE/DELETE from authenticated on every public table — the ONLY
--      write entry is the SECURITY DEFINER apply_bundle RPC (plus service_role server jobs).
--   5. Tightens both storage buckets to authenticated-only policies (drops legacy anon ones).
-- ============================================================================

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. apply_bundle (same logic as 0027) — SECURITY DEFINER, owner-run, pinned path
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.apply_bundle(
  p_operation_id text,
  p_action       text,
  p_rows         jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $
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
begin
  select true, result into v_found, v_existing from public.bundle_operations where operation_id = p_operation_id;
  if v_found then return coalesce(v_existing, jsonb_build_object('replayed', true)); end if;

  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_table := v_row->>'table'; v_op := v_row->>'op'; v_payload := v_row->'payload';

    if v_table is null or v_table = any(v_denied) or to_regclass('public.' || v_table) is null then
      raise exception 'apply_bundle: table % not allowed', v_table;
    end if;
    if v_payload is null then raise exception 'apply_bundle: null payload for table %', v_table; end if;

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

  v_result := jsonb_build_object('ok', true, 'action', p_action, 'rows_applied', v_count, 'renumbered', v_renumbered);
  insert into public.bundle_operations (operation_id, action, result) values (p_operation_id, p_action, v_result) on conflict (operation_id) do nothing;
  return v_result;
end;
$$;

grant execute on function public.apply_bundle(text, text, jsonb) to anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Lock down schema + functions
-- ─────────────────────────────────────────────────────────────────────────────
revoke all on schema public from public;
revoke all on schema public from anon;
grant usage on schema public to authenticated, service_role;

revoke all on all functions in schema public from public;
revoke all on all functions in schema public from anon;
revoke all on all functions in schema public from authenticated;
grant execute on all functions in schema public to service_role;
grant execute on function public.apply_bundle(text, text, jsonb) to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Table privileges + RLS policies (business = authenticated SELECT; infra = service_role)
--    Every public table ends with RLS enabled and at least one explicit policy (Rule 5).
-- ─────────────────────────────────────────────────────────────────────────────
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke all on all sequences in schema public from authenticated;

do $$
declare
  t record;
  p record;
  v_infra text[] := array['_migrations','bundle_operations','repair_quarantine','sequence_registry'];
begin
  for t in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
    order by c.relname
  loop
    execute format('alter table public.%I enable row level security;', t.relname);

    -- Drop every prior policy on the table so anon/authenticated never inherit stale access.
    for p in
      select policyname from pg_policies
      where schemaname = 'public' and tablename = t.relname
    loop
      execute format('drop policy %I on public.%I;', p.policyname, t.relname);
    end loop;

    if t.relname = any(v_infra) then
      execute format('revoke all on table public.%I from anon, authenticated;', t.relname);
      execute format(
        'create policy service_role_read on public.%I for select to service_role using (true);',
        t.relname
      );
    else
      execute format('revoke all on table public.%I from anon;', t.relname);
      execute format('revoke all on table public.%I from authenticated;', t.relname);
      execute format('grant select on table public.%I to authenticated;', t.relname);
      execute format(
        'create policy authenticated_read on public.%I for select to authenticated using (true);',
        t.relname
      );
    end if;
  end loop;
end;
$$;

-- Future objects created by migrations default-closed for client roles. A new table must ship
-- its own RLS policy + explicit `grant select ... to authenticated` (and bundle support).
alter default privileges for role postgres in schema public revoke all on tables from public;
alter default privileges for role postgres in schema public revoke all on tables from anon;
alter default privileges for role postgres in schema public revoke all on tables from authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from public;
alter default privileges for role postgres in schema public revoke all on sequences from anon;
alter default privileges for role postgres in schema public revoke all on sequences from authenticated;
alter default privileges for role postgres in schema public revoke all on functions from public;
alter default privileges for role postgres in schema public revoke all on functions from anon;
alter default privileges for role postgres in schema public revoke all on functions from authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Storage policies — authenticated only (product-images + pos-backups)
-- ─────────────────────────────────────────────────────────────────────────────
drop policy if exists "Allow Anon Read Backups"   on storage.objects;
drop policy if exists "Allow Anon Upload Backups" on storage.objects;
drop policy if exists "Allow Anon Update Backups" on storage.objects;
drop policy if exists "Allow Anon Delete Backups" on storage.objects;

drop policy if exists "pos_backups_read"   on storage.objects;
drop policy if exists "pos_backups_insert" on storage.objects;
drop policy if exists "pos_backups_update" on storage.objects;
drop policy if exists "pos_backups_delete" on storage.objects;

create policy "pos_backups_read" on storage.objects
  for select to authenticated
  using (bucket_id = 'pos-backups');

create policy "pos_backups_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'pos-backups');

create policy "pos_backups_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'pos-backups')
  with check (bucket_id = 'pos-backups');

create policy "pos_backups_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'pos-backups');

drop policy if exists "product_images_read"   on storage.objects;
drop policy if exists "product_images_insert" on storage.objects;
drop policy if exists "product_images_update" on storage.objects;
drop policy if exists "product_images_delete" on storage.objects;

create policy "product_images_read" on storage.objects
  for select to authenticated
  using (bucket_id = 'product-images');

create policy "product_images_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'product-images');

create policy "product_images_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'product-images')
  with check (bucket_id = 'product-images');

create policy "product_images_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'product-images');
