-- Row-Level Security as defence in depth (P11-2, docs/MULTI-TENANCY.md §8).
--
-- Every tenant-owned table of schema `billing` (organization_id NOT NULL) gets one policy keyed on two
-- transaction-local settings, set by the services' data layer with set_config(name, value, true):
--   app.current_organization_id  the tenant a request acts for  -> rows of that organization only
--   app.bypass_rls = 'on'        reviewed system paths only     -> all rows (admin lists, outbox/worker, ...)
-- With neither setting every read returns zero rows and every write is rejected (fail closed). The
-- expressions are wrapped in a sub-select so Postgres evaluates them once per statement (index-friendly).
-- FORCE makes the policy apply to the table owner (the migrator role) as well; superusers still bypass.
-- Data migrations that must cross tenants run `SELECT set_config('app.bypass_rls', 'on', true)` first.

ALTER TABLE "billing_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "billing_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "billing_accounts"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "organization_entitlement_overrides" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organization_entitlement_overrides" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "organization_entitlement_overrides"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "subscriptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "subscriptions"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "subscription_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "subscription_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "subscription_events"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "billing_customers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "billing_customers" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "billing_customers"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "payment_methods" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_methods" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "payment_methods"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoices" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "invoices"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "invoice_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoice_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "invoice_items"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "payments"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "refunds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "refunds" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "refunds"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "usage_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "usage_records" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "usage_records"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );

ALTER TABLE "usage_counters" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "usage_counters" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "usage_counters"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );
