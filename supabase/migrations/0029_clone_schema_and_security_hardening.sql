-- 0029_clone_schema_and_security_hardening.sql
-- ============================================================================
-- CLONE-READY SCHEMA PARITY + SECURITY HARDENING (AGENTS.md §1.6, Rule 5)
-- ============================================================================
-- 1. products.topping_ids_json: product→topping associations were previously stored in
--    device localStorage only (lost on reinstall, never synced to other devices). Persist
--    them as a synced product column written inside the product update bundle.
-- 2. Provision the private `pos-backups` storage bucket + scoped storage policies in a
--    numbered migration (previously only created by an out-of-repo setup script, so a clone
--    applying migrations alone missed cloud/local backups).
-- 3. Enable RLS on infra tables that had none:
--      - `_migrations`: no client access policy (management API / service role only).
--      - `sequence_registry`: read-only for anon/authenticated (apply_bundle reads it);
--        no client write policy so sequence config can never be tampered with from anon.
-- ============================================================================

-- 1. Synced product→toppings association.
alter table public.products add column if not exists topping_ids_json text;

-- 2. Private backup bucket + policies (idempotent, clone-safe).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pos-backups', 'pos-backups', false, 52428800,
        array['application/json', 'application/octet-stream', 'application/zip'])
on conflict (id) do nothing;

drop policy if exists "pos_backups_read" on storage.objects;
create policy "pos_backups_read" on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'pos-backups');

drop policy if exists "pos_backups_insert" on storage.objects;
create policy "pos_backups_insert" on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'pos-backups');

drop policy if exists "pos_backups_update" on storage.objects;
create policy "pos_backups_update" on storage.objects
  for update to anon, authenticated
  using (bucket_id = 'pos-backups')
  with check (bucket_id = 'pos-backups');

drop policy if exists "pos_backups_delete" on storage.objects;
create policy "pos_backups_delete" on storage.objects
  for delete to anon, authenticated
  using (bucket_id = 'pos-backups');

-- 3. RLS on infra tables (Rule 5: every table has RLS enabled + explicit policy).
-- Ensure _migrations exists so this file also works when MASTER_SCHEMA.sql is run
-- standalone on an empty project (the migration runner creates it too).
create table if not exists public._migrations (
  name text primary key,
  applied_at timestamptz not null default now()
);
alter table public._migrations enable row level security;

alter table public.sequence_registry enable row level security;
drop policy if exists sequence_registry_read on public.sequence_registry;
create policy sequence_registry_read on public.sequence_registry
  for select to anon, authenticated using (true);
