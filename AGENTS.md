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

## Shared UI interaction rules (mandatory)
- Always use the shared click-response system (`src/shared/ui/clickOrigin.ts` + `.click-respond` / `Button` / `role="button"` / `.cursor-pointer`) — never build custom per-page click effects.
- Always use the shared navigation memory (`src/shared/navigation/navigationMemory.ts` → `useSessionState` / `readMemory`) to preserve route, filters, pagination, open modals/timelines across drill-down and Back; never reset to defaults on Back.
- Always use shared `Pagination`, `Modal` and `DateRangePicker`; modals stay fixed size with internal scroll.
- Add/update behavior in shared modules so every screen gets it automatically (no per-page patches).

## Coding rules
- Permanent root-cause fix; no band-aids, no per-shop patches.
- Make small, focused changes; touch only related files.
- Read only files needed for the task; avoid broad scans.
- Never bypass bundle/sync layer or edit applied migrations.
- Do not read `.env` / secrets files.
- After work: run typecheck + lint; fix errors yourself.
- STRICT ERROR RULE: never swallow errors silently — every catch must log via console.error (with context) and surface user feedback; global window error/unhandledrejection logging in `src/main.tsx` must stay active.
- Answer short, direct (Roman Urdu ok).

## Low-usage mode
- No progress narration; final answer max 8 lines unless user asks detail.
- Never dump full logs/file contents; filter output (grep -n -m, tail -30, head -80).
- One focused tool call at a time; no broad repo scans; no subagents unless explicitly requested.
- Prefer targeted reads (offset/limit) and small diffs; use `git diff --stat` instead of full diffs.
- Cache-friendly: keep related follow-ups in the same session (stable prefix); start a new session for unrelated tasks; do not re-paste large files.

- DB usage MUST be need-based and optimized: no unnecessary/extra queries, writes, polls, or full-table scans; batch/aggregate reads, debounce/dedupe outbox events, reuse cached data, and only touch rows/tables required by the task.

- CREDENTIAL SYNC RULE (all clones/POS devices): after any cloud-verified login or staff password change, immediately update the local `staff_users.password_hash` cache and never block login on a stale local hash; login must always fall back to cloud verification when online, then refresh local hash + pull. Same behavior must exist in every clone via shared localSchema/migrations/auth code.
