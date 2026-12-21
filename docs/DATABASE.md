# NexusCore — Database Design

Status: **Revision 2 — schema per service (2026-12-07)** · Owner: System Architect · Related: ADR-0008, ADR-0013, ADR-0015

Authoritative schemas (Prisma **6**):

| Postgres schema | Owner service | Prisma project | Env |
|---|---|---|---|
| `core` | core-api | [`packages/db-core/prisma/schema.prisma`](../packages/db-core/prisma/schema.prisma) | `CORE_DATABASE_URL=…?schema=core` |
| `billing` | billing-service | [`packages/db-billing/prisma/schema.prisma`](../packages/db-billing/prisma/schema.prisma) | `BILLING_DATABASE_URL=…?schema=billing` |

If this document and a schema file disagree, **the schema file wins** and this doc must be fixed. Diagrams: [ERD.md](./ERD.md).

---

## 1. Conventions

| Topic | Rule |
|---|---|
| Engine | One PostgreSQL 16 instance, database `nexuscore`, schemas `core` and `billing` |
| Ownership | A schema is read/written **only** by its owner service's code (the worker runs that code with that service's role). DB roles: `nexus_core` → `core` only; `nexus_billing` → `billing` only; separate migrator roles |
| Cross-service references | **No cross-schema FKs, joins or queries.** References are UUID columns + index (e.g. `billing.*.organization_id` = `core.organizations.id`; `actor_user_id`/`*_by_id` = `core.users.id`) |
| Mirrors | Data a service needs from another is mirrored by events and labelled MIRROR in the schema: `billing.billing_accounts.organization_name/organization_status`, `core.organizations.entitlements_version` |
| ORM / migrations | Prisma 6 per schema, separate migration folders (`packages/db-*/prisma/migrations`). Generated clients output to `packages/db-*/src/generated/client` (two clients coexist in the worker) |
| Naming | Models PascalCase singular; tables snake_case plural; columns snake_case; enums snake_case types (each schema defines its own enums) |
| Primary keys | native `uuid`, default `uuid(7)`; Better Auth `generateId: false` |
| Timestamps | `created_at`, `updated_at`; UTC |
| Tenant column | Every tenant-owned table has NOT NULL `organization_id`, denormalised onto child tables. In `billing`, tenant tables FK to `billing_accounts(organization_id)` |
| Soft references | `*_by_id` columns: attribution-only references to `core.users.id`, no FK, so user anonymisation never cascades into history |
| Money | `BigInt` minor units (`*_minor`) + `currency CHAR(3)`; tax in basis points |
| JSON | `jsonb` for schemaless-by-design data, always Zod-validated in code |
| Deletes | Financial tables and `audit_logs` use `Restrict`; organizations are soft-deleted |
| Optimistic locking | `billing.subscriptions.version` |
| Outbox / inbox | Each schema has `outbox_events` (with `traceparent`) and `inbox_events (event_id, consumer)` (ADR-0015) |

## 2. Domain map

| Schema | Domain | Tables | Owning module |
|---|---|---|---|
| core | Identity (Better Auth) | `users`, `sessions`, `accounts`, `verifications` | Auth / Users |
| core | Tenancy | `organizations`, `memberships`, `invitations`, `invitation_roles` | Organizations / Memberships / Invitations |
| core | Authorization | `roles`, `permissions`, `role_permissions`, `membership_roles`, `membership_permission_overrides` | Roles / Permissions |
| core | Audit | `audit_logs` (core events + billing `audit.record_requested`) | AuditLogs |
| core | Settings | `organization_settings`, `user_settings`, `platform_settings` | Settings |
| core | Notifications | `notifications`, `notification_preferences`, `notification_deliveries` | Notifications |
| core | Modules | `modules`, `module_versions`, `module_dependencies`, `module_installations`, `module_configurations` | ModulesRegistry / ModuleInstallations |
| core | Infra | `outbox_events`, `inbox_events`, `idempotency_keys` | Core |
| billing | Tenant anchor | `billing_accounts` (profile + `entitlements_version` + org mirrors) | Accounts |
| billing | Catalog & entitlements | `plans`, `plan_prices`, `features`, `plan_entitlements`, `organization_entitlement_overrides` | Billing / Entitlements |
| billing | Subscriptions | `subscriptions`, `subscription_events` | Subscriptions |
| billing | Payments & invoices | `billing_customers`, `payment_methods`, `invoices`, `invoice_items`, `invoice_number_sequences`, `payments`, `refunds`, `webhook_events` | Payments / Invoices |
| billing | Usage | `usage_records`, `usage_counters` | Usage |
| billing | Settings | `billing_settings` | Billing |
| billing | Infra | `outbox_events`, `inbox_events`, `idempotency_keys` | Core |

### 2.1 Tenant classification

| Class | Tables | Rule |
|---|---|---|
| Global | core: `users`, `sessions`, `accounts`, `verifications`, `permissions`, `modules`, `module_versions`, `module_dependencies`, `platform_settings`, outbox/inbox/idempotency · billing: `plans`, `plan_prices`, `features`, `plan_entitlements`, `invoice_number_sequences`, `webhook_events`, `billing_settings`, outbox/inbox/idempotency | not tenant-filtered; platform-admin/system writes only |
| Hybrid | core: `roles` (NULL org = system role), `audit_logs` (NULL org = platform event), `notifications` (NULL org = personal) | tenant queries filter by org (+ `IS NULL` for system roles) |
| User-owned | core: `user_settings`, `notification_preferences` | filter by `user_id` |
| Tenant-owned | all others in both schemas (incl. `billing_accounts`) | always filter `organization_id = ctx.organizationId` |

## 3. Identity (core, Better Auth)

Field names on `User`, `Session`, `Account`, `Verification` must match Better Auth. Additions (`additionalFields`, `input: false`): `platform_role`, `disabled_at`. Emails are lower-cased by the app (Better Auth normalises; verified in Phase 3) and protected by a `lower(email)` unique index.

## 4. Tenancy (core)

* `organizations` — `slug` unique; `status ACTIVE|SUSPENDED|DELETED`; `authz_version` (authoritative); `entitlements_version` (**MIRROR** of billing, updated by the `entitlements.changed` consumer; the live value is also in Redis `ent:ver:{orgId}`).
* `memberships` — unique `(organization_id, user_id)`; `ACTIVE|SUSPENDED|REMOVED`.
* `invitations` — lower-cased `email`, `token_hash` (SHA-256) unique, expiry, status; roles in `invitation_roles`; one PENDING per org+email (partial unique).

## 5. Authorization (core)

Unchanged from revision 1: global `permissions` (with `module_id` FK to `modules` — same schema), `roles` (system = NULL org), `role_permissions` (grants only), `membership_roles` and `membership_permission_overrides` with `(scope_type, scope_id)`; org-wide = `('organization', organization_id)` (CHECK). Semantics: [AUTHORIZATION.md](./AUTHORIZATION.md).

## 6. Billing schema

* `billing_accounts` — one per organization (`organization_id` unique = core org id), created by the provisioning saga or `ensure`. Holds billing profile (legal name, billing email, address, country, tax id, tax exempt, preferred provider/currency), `trial_used_at` (one trial per org), `entitlements_version` (**authoritative**), mirrors `organization_name`, `organization_status`, and `closed_at`. All billing tenant tables FK to `billing_accounts(organization_id)`.
* `plans`, `plan_prices` (immutable once referenced; one active price per plan/currency/interval), `features` (`module_key` text reference to `core.modules.key`), `plan_entitlements`, `organization_entitlement_overrides` — as revision 1.
* `subscriptions` (one live per org — partial unique; `version`), `subscription_events` (append-only).
* `billing_customers`, `payment_methods` (tokenised; one default active per org), `invoices` (number on finalisation; totals CHECKs; `metadata.intent`), `invoice_items`, `invoice_number_sequences`, `payments` (one row per attempt; unique `idempotency_key`, unique `(provider, provider_reference)`), `refunds`, `webhook_events` (unique `(provider, provider_event_id)`).
* `usage_records`, `usage_counters`.
* `billing_settings` — `billing.grace_period_days` (7), `billing.suspension_days` (30), `billing.payment_terms_days` (0), `billing.tax_rate_bps` (0), `billing.fallback_plan_key` (`free`), `billing.default_plan_key` (`free`), `billing.trial_reminder_days` (3), `billing.seller_details` (JSON).

## 7. Infra tables (both schemas)

* `outbox_events` — `type`, aggregate, `organization_id`, `payload`, `traceparent`, `status`, `attempts`, `available_at`; relayed with `FOR UPDATE SKIP LOCKED`.
* `inbox_events` — PK `(event_id, consumer)`; inserted **in the same transaction** as the consumer's effect; duplicate → skip.
* `idempotency_keys` — HTTP `Idempotency-Key` store (scope + key unique, request hash, cached response, 24 h).

## 8. Audit, settings, notifications, modules (core)

As revision 1. `audit_logs` additionally stores billing actions (received via `audit.record_requested` events; `actor_type` as reported, `metadata.source = "billing-service"`). Retention **400 days** (decided).

## 9. Raw-SQL constraints (MUST be in each initial migration)

### 9.1 `core` migration
```sql
CREATE UNIQUE INDEX roles_system_key_uq ON roles (key) WHERE organization_id IS NULL;
ALTER TABLE roles ADD CONSTRAINT roles_system_consistency_ck CHECK ((organization_id IS NULL) = is_system);
ALTER TABLE membership_roles ADD CONSTRAINT membership_roles_org_scope_ck
  CHECK (scope_type <> 'organization' OR scope_id = organization_id::text);
ALTER TABLE membership_permission_overrides ADD CONSTRAINT mpo_org_scope_ck
  CHECK (scope_type <> 'organization' OR scope_id = organization_id::text);
CREATE UNIQUE INDEX invitations_pending_uq ON invitations (organization_id, email) WHERE status = 'PENDING';
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));
CREATE UNIQUE INDEX organizations_slug_lower_uq ON organizations (lower(slug));
CREATE FUNCTION audit_logs_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_logs is append-only'; END $$;
CREATE TRIGGER audit_logs_no_update_delete BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();
```

### 9.2 `billing` migration
```sql
CREATE UNIQUE INDEX subscriptions_live_uq ON subscriptions (organization_id)
  WHERE status IN ('TRIALING','ACTIVE','PAST_DUE','SUSPENDED');
CREATE UNIQUE INDEX plan_prices_active_uq ON plan_prices (plan_id, currency, interval, interval_count) WHERE is_active;
ALTER TABLE plan_prices ADD CONSTRAINT plan_prices_amount_ck CHECK (amount_minor >= 0 AND interval_count >= 1);
CREATE UNIQUE INDEX payment_methods_default_uq ON payment_methods (organization_id) WHERE is_default AND status = 'ACTIVE';
ALTER TABLE invoices ADD CONSTRAINT invoices_totals_ck CHECK (
  total_minor = subtotal_minor - discount_minor + tax_minor
  AND amount_due_minor = total_minor - amount_paid_minor
  AND amount_paid_minor >= 0 AND tax_rate_bps BETWEEN 0 AND 10000);
ALTER TABLE invoice_items ADD CONSTRAINT invoice_items_amount_ck CHECK (
  quantity > 0 AND amount_minor = quantity * unit_amount_minor
  AND (amount_minor >= 0 OR type IN ('DISCOUNT','ADJUSTMENT','PRORATION')));
ALTER TABLE payments ADD CONSTRAINT payments_amount_ck CHECK (amount_minor > 0 AND amount_refunded_minor BETWEEN 0 AND amount_minor);
ALTER TABLE refunds ADD CONSTRAINT refunds_amount_ck CHECK (amount_minor > 0);
ALTER TABLE invoices    ADD CONSTRAINT invoices_currency_ck    CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE payments    ADD CONSTRAINT payments_currency_ck    CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE plan_prices ADD CONSTRAINT plan_prices_currency_ck CHECK (currency ~ '^[A-Z]{3}$');
```

### 9.3 Instance bootstrap (`infra/postgres-init/01-schemas.sql`, not a Prisma migration)
```sql
CREATE SCHEMA IF NOT EXISTS core;
CREATE SCHEMA IF NOT EXISTS billing;
-- roles (passwords from env in real deployments)
CREATE ROLE nexus_migrator_core LOGIN;    GRANT ALL ON SCHEMA core TO nexus_migrator_core;
CREATE ROLE nexus_migrator_billing LOGIN; GRANT ALL ON SCHEMA billing TO nexus_migrator_billing;
CREATE ROLE nexus_core LOGIN;    GRANT USAGE ON SCHEMA core TO nexus_core;
CREATE ROLE nexus_billing LOGIN; GRANT USAGE ON SCHEMA billing TO nexus_billing;
ALTER DEFAULT PRIVILEGES FOR ROLE nexus_migrator_core IN SCHEMA core
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO nexus_core;
ALTER DEFAULT PRIVILEGES FOR ROLE nexus_migrator_billing IN SCHEMA billing
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO nexus_billing;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
```
(Migrations run as the migrator role; local dev may use one superuser for convenience, CI uses the real roles to prove isolation.)

## 10. Critical transactions

| Operation | Service | Transaction contents | Concurrency control |
|---|---|---|---|
| Create organization | core | org + owner membership + owner role + default settings + audit + outbox `organization.created` | — |
| Provision billing account | billing (worker) | inbox row + `billing_accounts` upsert + default subscription + `subscription_events` + `entitlements_version=1` + outbox | inbox PK, `organization_id` unique, live-subscription partial unique |
| Accept invitation | core | lock invitation, upsert membership, roles, ACCEPTED, `authz_version++`, audit, outbox | invitation row lock + `limit.members` check under advisory lock (limit from entitlement snapshot) |
| RBAC change | core | RBAC rows + `authz_version++` + audit + outbox; post-commit `SET authz:ver:{org}` | — |
| Limit-checked create | core | `pg_advisory_xact_lock(hashtext('limit:'||org||':'||key))`, count, compare to snapshot limit, insert | advisory lock |
| Finalise invoice | billing | lock sequence row, number, totals, snapshot, OPEN | row lock |
| Apply payment success | billing | conditional payment update, invoice PAID, subscription transition (version), events, `entitlements_version++`, outbox (`entitlements.changed`, `audit.record_requested`, `notification.requested`); post-commit `SET ent:ver:{org}` | conditional updates |
| Webhook ingest | billing | `INSERT … ON CONFLICT DO NOTHING` | unique constraint |
| Consume event | any | `INSERT inbox_events` + effect in one tx (duplicate PK → skip) | inbox PK |

## 11. Seed data

* **core** (`packages/db-core/prisma/seed.ts`): core permission catalog, system roles + grants, platform settings, first-party modules (registry sync also upserts module permissions), demo org (later phases). The **dev platform admin** is seeded by core-api's CLI `apps/core-api/src/cli/seed-platform-admin.ts` (part of `pnpm db:seed`; needs Better Auth's password hashing) from `SEED_PLATFORM_ADMIN_EMAIL` / `SEED_PLATFORM_ADMIN_PASSWORD` in the environment or the git-ignored `.env.local` — skipped when unset; never committed.
* **billing** (`packages/db-billing/prisma/seed.ts`): feature catalog (core features + module features from bundled manifests), plans `free`/`starter`/`business` with USD (Stripe) and ETB (Chapa/ArifPay) prices and entitlements, billing settings defaults, dev billing account for the demo org.

## 12. Migration policy

* Separate migration histories per schema; one migration per PR per touched schema; names `YYYYMMDDHHMMSS_<verb>_<subject>`.
* Expand → migrate → contract for breaking changes. Because there are no cross-schema FKs, schemas deploy independently; a change crossing the boundary must be backward-compatible across one release (contracts versioned).
* CI: `prisma migrate deploy` on an empty instance for each schema + `prisma migrate diff --exit-code` drift checks; isolation test proving `nexus_core` cannot read `billing.*` and vice versa.
* Schema changes require Architect + Orchestrator approval.
* **Row-Level Security (P11-2, MULTI-TENANCY §8):** every new table with a required `organization_id` MUST get, in its migration, `ENABLE` + `FORCE ROW LEVEL SECURITY` and the `tenant_isolation` policy (copy from `20261221130000_row_level_security`). `packages/db-core|db-billing/src/__tests__/rls.int.test.ts` fails when a `TENANT_MODELS` table lacks it. Policies are not modelled by Prisma, so `migrate diff` ignores them. Data migrations that cross tenants set `app.bypass_rls = 'on'` first (`set_config(..., true)`).
