-- Cloud reset epoch: bumped whenever the cloud DB is wiped out-of-band (TRUNCATE/storage
-- clear). Pull-capable devices compare this epoch with their local one and wipe their local
-- mirror + sync queue on mismatch, so stale cached rows never survive a cloud wipe.
create table if not exists public.sync_meta (
  id integer primary key check (id = 1),
  reset_epoch bigint not null default 0,
  updated_at timestamptz not null default now()
);

insert into public.sync_meta (id, reset_epoch)
values (1, 0)
on conflict (id) do nothing;

alter table public.sync_meta enable row level security;
drop policy if exists sync_meta_read on public.sync_meta;
create policy sync_meta_read on public.sync_meta
  for select to authenticated using (true);

grant select on table public.sync_meta to authenticated;
