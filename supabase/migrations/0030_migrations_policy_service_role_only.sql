-- 0030_migrations_policy_service_role_only.sql
-- ============================================================================
-- EXPLICIT POLICY ON INFRA TABLE `_migrations` (AGENTS.md Rule 5)
-- ============================================================================
-- Migration 0029 enabled RLS on `_migrations` with no client policy so the anon /
-- authenticated keys can never read or tamper with the applied-migration ledger.
-- Rule 5 requires every RLS-enabled table to carry an explicit policy: add a
-- service_role-only SELECT policy (service_role already bypasses RLS; this keeps
-- the intent explicit while anon/authenticated still have zero access).
-- ============================================================================

drop policy if exists migrations_service_role_read on public._migrations;
create policy migrations_service_role_read on public._migrations
  for select to service_role using (true);
