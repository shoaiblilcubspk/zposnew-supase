# supabase/ — Cloud-Direct Backend (Zaynahs POS)

Supabase-only, server-authoritative backend. Everything here is reproducible from code —
no manual dashboard clicking (Rule 11 / Section 2.9).

## Files
| Path | Purpose |
|---|---|
| `migrations/000N_*.sql` | Numbered, append-only migrations. **Never edit an applied file** — fix forward with a new migration. |
| `MASTER_SCHEMA.sql` | Single complete runnable schema (Rule 10). Run on a fresh/empty project to build the whole DB in one shot. Regenerated after every migration. |
| `SCHEMA.md` | Human-readable schema doc. |
| `functions/staff-auth/index.ts` | Edge Function that verifies synced `staff_users` PBKDF2 passwords server-side and mints a Supabase Auth session. Deployed automatically by `scripts/supabase-migrate.mjs`. |

## Prerequisites
`.env.local` at the repo root (already populated — do **not** recreate the project):
```
VITE_SUPABASE_URL=            # project URL (client)
VITE_SUPABASE_ANON_KEY=       # anon/public key (client; no table access without a session)
SUPABASE_SERVICE_ROLE_KEY=    # server/sync only — never in client bundle
SUPABASE_MGMT_API_KEY=        # tooling (migrations/provisioning)
SUPABASE_REF=                 # project ref
SUPABASE_PROJECT_REGION=ap-south-1
```

## Common tasks

Apply pending migrations (idempotent, tracked in `public._migrations`):
```bash
node scripts/supabase-migrate.mjs
```
The runner also hardens Auth config (`disable_signup: true`, email sign-in enabled, anonymous
users disabled) and deploys/updates the `staff-auth` Edge Function from the repo source.

Show applied/pending:
```bash
node scripts/supabase-migrate.mjs --status
```

Fresh clone → fresh project (full provisioning, 100% API-driven):
```bash
node scripts/setup-supabase.mjs          # uses existing SUPABASE_REF, else creates one in
                                         # SUPABASE_PROJECT_REGION; provisions buckets +
                                         # policies; runs migrations + auth hardening
```
The provisioning script ends by running `node scripts/supabase-migrate.mjs` automatically
(idempotent — safe to re-run manually any time).

Build a brand-new empty project from the single master file instead of replaying history:
run `MASTER_SCHEMA.sql` once (via the SQL editor or the Management API `database/query`),
then run `node scripts/supabase-migrate.mjs` to apply the auth hardening config + deploy the
`staff-auth` Edge Function.

## Rules that govern this folder
- snake_case everywhere; every write carries a unique `operation_id` (Rules 3, 4).
- Append-only ledgers never overwritten; balances/stock are computed views (Rule 7).
- Every table has RLS enabled + ≥1 policy (Rule 5). Verify with:
  ```sql
  select c.relname from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname='public' and c.relkind='r' and (not c.relrowsecurity
    or not exists (select 1 from pg_policy p where p.polrelid=c.oid));
  -- must return zero rows
  ```
- After every migration, regenerate `MASTER_SCHEMA.sql` and update `SCHEMA.md` in the same
  commit (Rules 10, 14).

## Security model (migration 0031 + `staff-auth`)
- **Client key**: only the anon/public key ships to the app. It has **no schema/table/function
  privileges by itself** — `anon` access is fully revoked (no table grants, no policies on
  public or storage objects).
- **Sessions**: staff continue to log in locally/offline against the SQLite mirror
  (`staff_users.password_hash`, PBKDF2). When online, `src/data/cloudAuth.ts` calls the
  `staff-auth` Edge Function with the same credentials; the function verifies the synced cloud
  hash server-side, provisions/matches a deterministic `staff-<staff_id>@staff.zpos.local`
  Auth user with a server-only derived password, and returns session tokens that the client
  stores via `supabase.auth.setSession`. Public signups are disabled. Already-logged-in devices
  restore their cloud session automatically using the synced `staff_users.password_hash` proof
  (`{ staff_id, password_hash }` verified timing-safe server-side) via `ensureCloudSession()`.
- **Business tables**: RLS enabled, `SELECT` policy + `SELECT` grant for `authenticated` only
  (pull path). All writes flow through the single `SECURITY DEFINER`
  `public.apply_bundle(text, text, jsonb)` RPC (`search_path = public, pg_temp`), executable
  only by `authenticated` and `service_role`; direct table INSERT/UPDATE/DELETE grants and
  policies are revoked.
- **Infrastructure tables**: `_migrations`, `bundle_operations`, `repair_quarantine`,
  `sequence_registry` are `service_role` only (no client grants/policies) and excluded from
  `apply_bundle`.
- **Storage**: private `product-images` and `pos-backups` buckets allow `authenticated` only.
- **Backups**: encrypted AES-256 with per-device random secret or user-chosen password; secrets
  are never derived from public identifiers.
- Queued local bundles stay `pending` while unauthenticated/offline and drain once the project
  has an authenticated session; auth/RLS errors are retryable, never marked permanently failed.
- `apply_bundle` (0032) recomputes `products.stock` from `inventory_ledger` for every product
  touched by a ledger row in the bundle, so concurrent offline devices never drift stock.
- Migration 0033 adds actor trace columns (`actor_id`, `created_by_id`, `voided_by_id`,
  `refunded_by_id`, `performed_by_id`, `cashier_id`, `purchase_records.reference_id`) and the
  `sales.deleted_at` soft-delete tombstone; `apply_bundle` accepts them automatically through
  its `jsonb_populate_record` insert path.

- Migration 0065 (`0043_catalog_sync_complete.sql`) completes catalog sync: idempotency log, SKU conflict guards, category/preset/image RPCs, auto-mapping triggers, catalog outbox batch, shared catalog columns.
