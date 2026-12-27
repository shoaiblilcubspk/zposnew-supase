# NEW CLONE SETUP — Stand Up Zaynahs POS for a New Shop

> **Audience:** an AI agent (or developer) provisioning a **fresh shop** from a clean `git clone`.
> **Promise:** follow this one doc and you get a fully working, cloud-direct POS for ANY shop —
> **no code edits, no per-shop patches, no manual Supabase dashboard clicks** (AGENTS.md §1.6, §2.9).
>
> The repo is a product. A new shop = a new Supabase project + a fresh `.env.local` + running the
> automated migration. Nothing shop-specific is ever hard-coded.

---

## 0. What you end up with
- A Supabase project containing the **complete schema** (all tables, strict RLS, RPCs, the
  `product-images` and private `pos-backups` storage buckets + policies, and generic seeds)
  built purely from `supabase/migrations/*`.
- **Supabase Auth hardening** applied automatically: public signups disabled, `staff-auth` Edge
  Function deployed, `anon` schema/table/function/storage access revoked, business tables
  readable only by `authenticated`, all writes through the `SECURITY DEFINER` `apply_bundle`
  RPC, and infra tables locked to `service_role`.
- The app booting, pulling from the cloud, and usable with the default admin login. Local
  login + local writes work fully offline; cloud push/pull resumes once an authenticated
  cloud session exists.
- Everything reproducible: re-running the migration on an empty project rebuilds the whole system.

---

## 1. Prerequisites
- Node.js 18+ and npm.
- `git clone <repo>` then `npm install`.
- A Supabase account (for a brand-new project) OR an existing empty Supabase project for this shop.

---

## 2. Credentials — `.env.local` (connection only, never committed)
`.env.local` is gitignored. It holds ONLY connection/config — never shop data. Keys:

| Key | Used by | Where to get it |
|---|---|---|
| `VITE_SUPABASE_URL` | app + scripts | Supabase → Project Settings → API → Project URL |
| `VITE_SUPABASE_ANON_KEY` | app (client) | Project Settings → API → anon/public key |
| `SUPABASE_SERVICE_ROLE_KEY` | maintenance scripts + Edge Function runtime | Project Settings → API → service_role key (**server-side only**) |
| `SUPABASE_MGMT_API_KEY` | migration runner | Supabase account → Access Tokens (Management API) |
| `SUPABASE_REF` | migration runner | Project ref (the subdomain in the project URL) |
| `SUPABASE_PROJECT_REGION` | provisioning (optional) | e.g. `ap-south-1` |

Example `.env.local`:
```
VITE_SUPABASE_URL=https://<ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<anon-key>
SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
SUPABASE_MGMT_API_KEY=<management-api-token>
SUPABASE_REF=<project-ref>
SUPABASE_PROJECT_REGION=ap-south-1
```

> The anon key ships to the client but has **no table/schema/function/storage access by itself**
> (migration 0031 revokes all `anon` grants/policies); a Supabase Auth session obtained through
> `staff-auth` is required for cloud reads/writes. The service-role key is used ONLY by local
> maintenance scripts and server-side Edge Function runtime (never imported into app code — Rule 6).

---

## 3. (Optional) Create a brand-new Supabase project
If the shop has no project yet, create one via the Management API:
```
node scripts/setup-supabase.mjs
```
This creates/configures the project (region from `SUPABASE_PROJECT_REGION`, default
`ap-south-1`), provisions the `pos-backups` bucket + storage policies, writes the resulting
URL/keys back into `.env.local`, and then runs the numbered migrations automatically
(idempotent). The migration runner also disables public signups and deploys the `staff-auth`
Edge Function. If you already created the project in the dashboard, skip this and just fill
`.env.local` (Section 2).

---

## 4. Provision the database (schema + RLS + bucket + RPCs + seeds + auth)
One command applies every numbered migration in order, idempotently:
```
node scripts/supabase-migrate.mjs
```
Check state any time:
```
node scripts/supabase-migrate.mjs --status
```
- Idempotent: a `_migrations` ledger prevents re-running an applied file. Safe to re-run.
- No dashboard clicks: tables, Row Level Security, the `product-images` and `pos-backups`
  buckets + storage policies, the `apply_bundle` RPC + `bundle_operations`,
  `repair_quarantine`, Auth config (`disable_signup: true`, email sign-in enabled, anonymous
  sign-in disabled), and the `staff-auth` Edge Function are ALL created by migrations + the
  runner.
- Equivalent single-file rebuild: running `supabase/MASTER_SCHEMA.sql` on an empty project
  produces the complete schema (use for a fresh project or a sanity check); then run
  `node scripts/supabase-migrate.mjs` to apply the auth hardening config + deploy the
  `staff-auth` Edge Function (migrations are skipped as already recorded only if `_migrations`
  is populated; on a fresh master-schema build the runner records/applies missing files and
  hardens auth). Prefer the normal migration runner for full automation.

---

## 5. What gets created (verify these exist)
- **Business tables** (snake_case, `id` uuid, `operation_id` uuid unique, server-clock
  `updated_at`) — products, categories, suppliers, inventory_ledger, sales, sale_items,
  payments, customers, customer_ledger, expenses, purchase_records, bundles, staff_users,
  roles, history/audit tables, etc. (see `supabase/SCHEMA.md`).
- **Actor trace & sale soft-delete (migration 0033)**: every synced write carries the
  logged-in staff UUID + real name (`actor_id`, `created_by_id`, `voided_by_id`,
  `refunded_by_id`, `performed_by_id`, `cashier_id`); deleting a sale is a tombstone
  (`sales.deleted_at` + `status = 'deleted'`) so refunded/partial deletes reverse only the
  remaining stock/money and the deletion propagates on pull.
- **RLS (migration 0031)**: enabled on every public table with explicit policies. Business
  tables: `SELECT` for `authenticated` only (pull path) + `SELECT` grant. Infra tables
  (`_migrations`, `bundle_operations`, `repair_quarantine`, `sequence_registry`):
  `service_role` only. No `anon` privileges or policies remain on public tables or storage.
- **Atomic Action Bundles**: `bundle_operations` (idempotency ledger) + `apply_bundle(text,text,jsonb)`
  RPC — `SECURITY DEFINER` with pinned `search_path = public, pg_temp`, executable by
  `authenticated` and `service_role` — the ONLY cloud write path for client actions
  (AGENTS.md §1.5). Direct client INSERT/UPDATE/DELETE grants are revoked.
- **Auth**: `staff-auth` Edge Function (`supabase/functions/staff-auth/index.ts`) deployed with
  `verify_jwt: false` (callers are not signed in yet); public signups disabled; deterministic
  `staff-<staff_id>@staff.zpos.local` Auth users are provisioned lazily on first successful
  staff sign-in using a server-only derived password. The client stores the returned session
  via `supabase.auth.setSession`.
- **Storage**: private `product-images` bucket + `authenticated`-only policies (migration 0009,
  tightened in 0031) and private `pos-backups` bucket + `authenticated`-only policies
  (migration 0029, tightened in 0031).
- **Images & avatars**: all images (product, bundle, staff avatar) are content-addressed —
  uploaded once to the `product-images` bucket, stored as a SHA-256 hash on the row
  (`products.image_hash`, `product_images`, `staff_users.avatar`), resolved for display via one
  shared path (bucket download + local cache, placeholder while loading), reused everywhere.
  (Store logo stays inline base64 for print receipts.)
- **Generic seeds** (every shop needs these — never shop-specific data):
  - Roles: `admin`, `manager`, `cashier`, `salesman`.
  - Payment modes: `cash`, `card`, `bank`, `udhar`.
  - Default admin staff user: **username `admin`, password `admin`** (change on first login).
- **Repair safety net**: `repair_quarantine` table (`service_role` only).

---

## 6. Run the app
```
npm run dev            # browser dev (WASM SQLite)
# or a packaged build: npm run electron:dev / android:sync / ios:sync
```
On boot the app initialises the local SQLite mirror, pulls from Supabase (requires a cloud
session), and starts the sync worker. The header sync indicator shows real pending/failed/synced
state from the queue.

**First login on a fresh device:** logging in with `admin` / `admin` first tries local SQLite
(the mirror may not have `staff_users` yet on a brand-new device). If local login fails while
online, the app calls the `staff-auth` Edge Function, pulls `staff_users` into the local mirror,
and retries local login. Once signed in, all POS features work offline; the Supabase Auth session
is persisted and auto-refreshed for cloud push/pull/storage.

---

## 7. First login + make it this shop's own (all in-app, no code)
1. Log in with **admin / admin**.
2. Change the admin password (Settings → Users / Password). The local hash updates in the
   bundle write path; the cloud session is refreshed with the new password.
3. Enter the shop's identity in-app: store name, phone, address, logo, currency, tax, invoice
   prefix, receipt layout (Settings). **All of this is runtime data — never hard-coded.**
4. Add staff, categories, suppliers, products, customers as normal. Every write flows through
   the bundle/sync system automatically.
5. If an existing device was already logged in before upgrading to strict Auth/RLS, its local
   session restores the cloud session automatically on the next boot / header hard refresh /
   pull-to-refresh via `ensureCloudSession()` (the `staff-auth` function verifies the device's
   synced `staff_users.password_hash` timing-safe against the active cloud row — no password
   prompt). Queued `pending` bundles drain on the next sync. Only if the device's local password
   hash no longer matches the cloud row (e.g. password changed elsewhere) does it need one
   manual sign-in from **Settings → Cloud Sync**.

---

## 8. Verification checklist (prove the clone works)
- [ ] `node scripts/supabase-migrate.mjs --status` → all migrations `[x]`.
- [ ] Migrations applied count includes `0031_supabase_auth_strict_rls.sql`,
      `0032_server_authoritative_stock_recompute.sql`,
      `0033_actor_trace_and_sale_soft_delete.sql` and
      `0058_product_storefront_flags.sql`.
- [ ] `sales.deleted_at` + actor-id columns exist; deleting a bill soft-deletes it and
      ledger/audit rows carry the logged-in staff name + id.
- [ ] App boots; login `admin/admin` works (fresh device triggers `staff-auth` + pull).
- [ ] Create a product (with an image) → it appears; image loads (resolves from the bucket).
- [ ] Make a sale → stock drops, payment recorded, appears in Sales.
- [ ] Void/refund a sale → stock restored, reversal recorded.
- [ ] Header sync indicator shows "Synced" when idle, "Queued N" offline, drains when online.
- [ ] Unauthenticated REST (`apikey: anon`, no auth header) to `products` / `staff_users` /
      `rpc/apply_bundle` returns 401/403; authenticated session reads succeed and direct table
      writes are denied (403) while `apply_bundle` succeeds.
- [ ] `node scripts/repair-halfsaved.mjs` (dry-run) → `Total issues found: 0` on a fresh shop.
- [ ] `npm test` → all suites pass (incl. `writeGuard` and `authRlsGuard`).

---

## 9. Health & repair (any time)
- Report only (safe): `node scripts/repair-halfsaved.mjs`
- Apply fixes + quarantine (never silent delete): `node scripts/repair-halfsaved.mjs --apply`
- Failed cloud pushes are shown in **Settings → Cloud Sync** with a **Retry** button.
- Cloud sign-in status / re-auth prompt is also in **Settings → Cloud Sync**.

## 9b. Backup & Restore (Settings → Backup)
- **Backup** = encrypted `.zpos` export of the live cloud-mirror (AES-256-GCM; staff password
  hashes excluded), domain-driven via `src/lib/backup/domainRegistry.ts`.
- **Import never replaces the database.** It verifies + previews, then writes rows through the
  bundle system (`atomicWrite → apply_bundle → sync`), so it reaches Supabase and every device.
  Idempotent (no duplicates on re-import); append-only rows are never edited/deleted (Rule 7).
- The **primary backup is Supabase itself** (source of truth); `.zpos` is for offline/portable copies.
- Cloud backups go to the private `pos-backups` bucket and require an authenticated session.

---

## 9c. Security boundary (read before going live)
- **Offline login stays local**: staff verification runs on-device against the SQLite mirror
  `staff_users.password_hash` (PBKDF2-SHA256 100k, legacy fallbacks) so the POS works with zero
  connectivity and local login is instant.
- **Cloud access requires a Supabase Auth session**: the client ships only the anon key, which
  has no schema/table/function/storage privileges after migration 0031. On login (online), the
  `staff-auth` Edge Function verifies the same credentials against the synced cloud
  `staff_users` hash, maps each staff row 1:1 to a deterministic
  `staff-<staff_id>@staff.zpos.local` Auth user with a server-only derived password
  (`HMAC-SHA256(SUPABASE_SERVICE_ROLE_KEY, ...)`), and returns session tokens. Public signups
  are disabled (`disable_signup: true`). No service-role key ever reaches the client.
  Already-authenticated devices restore the cloud session without a password prompt by proving
  possession of their synced `staff_users.password_hash` (`staff-auth` `{ staff_id, password_hash }`,
  timing-safe compare against the active cloud row).
- **RLS + write path**: business tables allow `authenticated` `SELECT` only (pull path); all
  client writes go through the `SECURITY DEFINER` `apply_bundle` RPC (pinned search_path,
  executed only by `authenticated`/`service_role`); direct table INSERT/UPDATE/DELETE is
  denied. Infra tables (`_migrations`, `bundle_operations`, `repair_quarantine`,
  `sequence_registry`) are `service_role` only. Storage buckets are `authenticated` only.
  Local queued bundles stay `pending` while unauthenticated/offline and auth/42501 errors are
  retried, never marked permanently failed.
- **Shared shop staff model**: any active staff account that can log in locally becomes an
  `authenticated` user for that shop's data (full pull + bundle push), mirroring the previous
  single-shop permission model at the cloud boundary; RLS is per-shop, not per-role. Per-user
  UI/RBAC permissions still apply in-app. If stricter per-staff cloud scoping is ever needed,
  it would be a forward migration (e.g., JWT claims + row policies).
- **Backup secrets**: per-device random secret or user-chosen backup password; never derived
  from public identifiers.

## 10. Golden rules for every shop (AGENTS.md §1.6)
1. **No per-shop patches.** No shop name/id/catalog/prefix/keys in source. Fixes are generic.
2. **New shop = new `.env.local` + `node scripts/supabase-migrate.mjs`.** Nothing else.
3. **Schema lives in migrations.** Any change = a new numbered migration + `MASTER_SCHEMA.sql`
   + `SCHEMA.md` update. Never a dashboard-only change.
4. **All writes go through the bundle/sync system** (`atomicWrite` → `apply_bundle`). The
   `writeGuard` test enforces this.

---

## 11. Troubleshooting
- **App can't reach cloud / 401s or 403s:** check `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY`;
  then check whether the device has a cloud session — open **Settings → Cloud Sync** and sign in
  with the current staff password (or log out and log in while online). On a brand-new project,
  ensure `node scripts/supabase-migrate.mjs` completed the `auth hardening` step.
- **`staff-auth` 401 on valid credentials:** the cloud `staff_users` row may still hold an older
  password hash than the device (offline password change not yet pushed). Sign in online on the
  device that changed it so the bundle pushes, or verify the row in the cloud.
- **`staff-auth` 503 / deploy missing:** re-run `node scripts/supabase-migrate.mjs` (it
  re-deploys the function and re-applies the auth config via Management API); confirm
  `SUPABASE_MGMT_API_KEY` + `SUPABASE_REF`.
- **Migration fails:** verify `SUPABASE_MGMT_API_KEY` + `SUPABASE_REF`; re-run (idempotent).
- **Images show a placeholder:** the blob will hydrate from the bucket automatically; a
  placeholder (not a broken icon) is expected until the download completes.
- **Duplicated/half-saved rows from an older build:** run the repair script (Section 9). Never
  fix a specific row in code (§1.6.5).
- **Rebuild schema from scratch on an empty project:** run `supabase/MASTER_SCHEMA.sql`, then
  `node scripts/supabase-migrate.mjs` to apply auth config + deploy `staff-auth`.
