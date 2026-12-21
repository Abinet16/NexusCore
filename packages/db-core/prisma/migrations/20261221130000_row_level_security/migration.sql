-- Row-Level Security as defence in depth (P11-2, docs/MULTI-TENANCY.md §8).
--
-- Every tenant-owned table of schema `core` (organization_id NOT NULL) gets one policy keyed on two
-- transaction-local settings, set by the services' data layer with set_config(name, value, true):
--   app.current_organization_id  the tenant a request acts for  -> rows of that organization only
--   app.bypass_rls = 'on'        reviewed system paths only     -> all rows (admin lists, outbox/worker, ...)
-- With neither setting every read returns zero rows and every write is rejected (fail closed). The
-- expressions are wrapped in a sub-select so Postgres evaluates them once per statement (index-friendly).
-- FORCE makes the policy apply to the table owner (the migrator role) as well; superusers still bypass.
-- Data migrations that must cross tenants run `SELECT set_config('app.bypass_rls', 'on', true)` first.

ALTER TABLE "memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "memberships"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "invitations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invitations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "invitations"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "membership_roles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "membership_roles" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "membership_roles"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "membership_permission_overrides" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "membership_permission_overrides" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "membership_permission_overrides"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "audit_exports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_exports" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "audit_exports"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "organization_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organization_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "organization_settings"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "module_installations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "module_installations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "module_installations"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "module_configurations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "module_configurations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "module_configurations"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "pm_projects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm_projects" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "pm_projects"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "pm_tasks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm_tasks" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "pm_tasks"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "ra_saved_reports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ra_saved_reports" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "ra_saved_reports"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );
