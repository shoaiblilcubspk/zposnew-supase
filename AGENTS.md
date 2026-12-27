# AGENTS.md — Zaynahs POS (compact)

Supabase-only, cloud-direct POS. Local SQLite = offline cache + sync queue.
All writes go through atomic bundles (`atomicWrite` + `apply_bundle`).
Full binding manual: `docs/AGENTS_FULL.md` — read only when needed.

## Stack & folders
- React 18 + TypeScript + Vite + Electron + Capacitor; no Prisma.
- `src/` UI, stores, shared, lib (data/sync in `src/data`, `src/lib`).
- `src-electron/` desktop main/preload. `supabase/` migrations + schema.
- `scripts/` tooling. `tests/*.mjs` guard/tests. `docs/` specs + `UI_RULES.md`.

## Commands
- Typecheck: `npm run typecheck`
- Lint: `npm run lint`
- Tests: `npm test`
- Build: `npm run build`
- Dev: `npm run dev`

## Coding rules
- Permanent root-cause fix; no band-aids, no per-shop patches.
- Make small, focused changes; touch only related files.
- Read only files needed for the task; avoid broad scans.
- Never bypass bundle/sync layer or edit applied migrations.
- Do not read `.env` / secrets files.
- After work: run typecheck + lint; fix errors yourself.
- Answer short, direct (Roman Urdu ok).
