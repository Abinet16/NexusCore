# NexusCore — Database Design

Status: **Draft for review (Phase 1)** · Owner: System Architect

Authoritative schema: [`packages/database/prisma/schema.prisma`](../packages/database/prisma/schema.prisma). This document explains it; if they ever disagree, **the schema wins** and this doc must be fixed. Diagram: [ERD.md](./ERD.md).

---

## 1. Conventions

| Topic | Rule |
|---|---|
| Engine | PostgreSQL 16 |
| ORM / migrations | Prisma (`prisma migrate`). Every change = reviewed migration; no `db push` outside local prototyping |
| Naming | Prisma models PascalCase singular; tables snake_case plural via `@@map`; columns snake_case via `@map`; enums mapped to snake_case Postgres types |
| Primary keys | `uuid` column, default `uuid(7)` (time-ordered → good B-tree locality). Better Auth is configured with `advanced.database.generateId: false` so the DB/Prisma default generates IDs |
| Timestamps | `created_at` (default now), `updated_at` (`@updatedAt`) on mutable tables; `timestamptz` semantics (Prisma `DateTime` → `timestamp(3)`; all values UTC) |
| Tenant column | Every tenant-owned table has NOT NULL `organization_id`, **denormalised onto child tables** (e.g. `invoice_items`, `membership_roles`) so tenant filters never need joins |
| Soft references | Columns `*_by_id` without a Prisma relation (e.g. `invited_by_id`, `created_by_id`) are attribution-only references to `users.id` with no FK, so user anonymisation never cascades into money/audit history |
| Money | `BigInt` integer **minor units** in columns suffixed `_minor`, with `currency CHAR(3)` (ISO-4217, upper-case). No floats/decimals for money. Tax rates in basis points (`tax_rate_bps`) |
| JSON | `jsonb` (`Json`) only for schemaless-by-design data (manifests, settings values, metadata, payload snapshots) and always validated by a Zod schema in code |
| Deletes | Tenant data cascades from `organizations` **only** for non-financial data. Financial tables (`subscriptions`, `invoices`, `invoice_items`, `payments`, `refunds`) and `audit_logs` use `Restrict` → orgs are soft-deleted (`status=DELETED`, `deleted_at`) and purged by a controlled job that archives financial records first |
| Optimistic locking | `subscriptions.version` — updates use `WHERE id=? AND version=?` and increment |

## 2. Domain map

| Domain | Tables | Owning backend module |
|---|---|---|
| Identity (Better Auth) | `users`, `sessions`, `accounts`, `verifications` | AuthModule / UsersModule |
| Tenancy | `organizations`, `memberships`, `invitations`, `invitation_roles` | Organizations / Memberships / Invitations |
| Authorization | `roles`, `permissions`, `role_permissions`, `membership_roles`, `membership_permission_overrides` | Roles / Permissions (read by Authorization) |
| Catalog & entitlements | `plans`, `plan_prices`, `features`, `plan_entitlements`, `organization_entitlement_overrides` | Billing (plans/prices), Entitlements (features/entitlements) |
| Subscriptions | `subscriptions`, `subscription_events` | Subscriptions |
| Billing & payments | `billing_profiles`, `billing_customers`, `payment_methods`, `invoices`, `invoice_items`, `invoice_number_sequences`, `payments`, `refunds`, `webhook_events` | Billing / Invoices / Payments |
| Usage | `usage_records`, `usage_counters` | Usage |
| Audit | `audit_logs` | AuditLogs |
| Settings | `organization_settings`, `user_settings`, `platform_settings` | Settings |
| Notifications | `notifications`, `notification_preferences`, `notification_deliveries` | Notifications |
| Modules | `modules`, `module_versions`, `module_dependencies`, `module_installations`, `module_configurations` | ModulesRegistry / ModuleInstallations |
| Infrastructure | `outbox_events`, `idempotency_keys` | Core |

### 2.1 Tenant classification

| Class | Tables | Isolation rule |
|---|---|---|
| **Global (platform)** | `users`, `sessions`, `accounts`, `verifications`, `permissions`, `plans`, `plan_prices`, `features`, `plan_entitlements`, `modules`, `module_versions`, `module_dependencies`, `platform_settings`, `invoice_number_sequences`, `outbox_events`, `idempotency_keys`, `webhook_events` | Not tenant-filtered; write access platform-admin or system only |
| **Hybrid** | `roles` (NULL org = system role), `audit_logs` (NULL org = platform event), `notifications` (NULL org = personal) | Tenant queries filter `organization_id = :org` (plus `IS NULL` for system roles when resolving) |
| **User-owned** | `user_settings`, `notification_preferences` | Filter by `user_id = session.userId` |
| **Tenant-owned** | all others | Filter by `organization_id = ctx.organizationId` always (see MULTI-TENANCY.md) |

## 3. Identity (Better Auth)

Field names on these four models **must match Better Auth's expected names**; Prisma maps them to snake_case columns, which the Better Auth Prisma adapter handles transparently because it uses the Prisma client.

* `users` — `email` unique (stored lower-cased by app), `email_verified`, `name`, `image`. NexusCore additions declared in Better Auth `user.additionalFields` with `input: false`: `platform_role` (`USER | PLATFORM_SUPPORT | PLATFORM_ADMIN`), `disabled_at`.
* `sessions` — `token` unique; index on `user_id`, `expires_at`. Revocation = delete row (Better Auth API).
* `accounts` — one per credential/provider (`provider_id = 'credential'` holds the password hash). Unique `(provider_id, account_id)`.
* `verifications` — email verification and password-reset tokens (Better Auth managed). Index `identifier`.

## 4. Tenancy

* `organizations` — `slug` unique; `status ACTIVE|SUSPENDED|DELETED`; **`authz_version`** and **`entitlements_version`** counters used as cache-busting keys (incremented in the same transaction as any change affecting permissions / entitlements).
* `memberships` — unique `(organization_id, user_id)`; status `ACTIVE|SUSPENDED|REMOVED`. A removed member keeps the row (history, audit) with `removed_at`; re-inviting reactivates the same row. Only `ACTIVE` memberships grant access.
* `invitations` — `email` (lower-cased), **`token_hash` = SHA-256(raw token)** unique, `expires_at`, status `PENDING|ACCEPTED|REVOKED|EXPIRED`. Roles to grant on acceptance in `invitation_roles`. One pending invitation per `(organization_id, email)` (partial unique, §9).

## 5. Authorization

* `permissions` — global catalog, `key` unique (`members.read`, `project-management.projects.update`, …). `module_id` NULL = core. `scopable_resource_types text[]` lists resource types the permission may be scoped to (besides organization).
* `roles` — `organization_id NULL` + `is_system=true` = platform system role (`owner`, `admin`, `billing_manager`, `member`); non-null = org custom role. Unique `(organization_id, key)` for custom roles; partial unique on `key WHERE organization_id IS NULL` for system roles (§9).
* `role_permissions` — composite PK `(role_id, permission_id)`. Roles only **grant**; denies exist only as overrides.
* `membership_roles` — `(scope_type, scope_id)`; org-wide assignment is `('organization', <organization_id>)` (CHECK, §9). Unique `(membership_id, role_id, scope_type, scope_id)`.
* `membership_permission_overrides` — `effect ALLOW|DENY`, same scope tuple, optional `expires_at`, `reason`. Unique `(membership_id, permission_id, scope_type, scope_id)` → at most one effect per permission per scope.

Resolution semantics: [AUTHORIZATION.md](./AUTHORIZATION.md).

## 6. Catalog, entitlements, subscriptions

* `plans` — `key` unique, `trial_days`, `is_public`, `is_active`.
* `plan_prices` — `(plan_id, currency, interval, interval_count, amount_minor)`. **Immutable once referenced**; a price change inserts a new row and deactivates the old (partial unique active price, §9).
* `features` — `key` unique with type prefix convention: `flag.*` BOOLEAN, `limit.*` LIMIT (gauge measured from source tables), `meter.*` METERED (counted per `reset_period`), `module.<moduleKey>` BOOLEAN module gate.
* `plan_entitlements` — unique `(plan_id, feature_id)`; `enabled`; `limit_value` (NULL with enabled = unlimited).
* `organization_entitlement_overrides` — unique `(organization_id, feature_id)`; wins over plan; optional `expires_at`.
* `subscriptions` — current `plan_id` + `plan_price_id`, `status` (`TRIALING|ACTIVE|PAST_DUE|SUSPENDED|CANCELLED|EXPIRED`), period bounds, trial bounds, `cancel_at_period_end`, `scheduled_plan_price_id`/`scheduled_change_at` (downgrades), `version`. **At most one live subscription per org** (partial unique on status in live set, §9). Terminal states (`CANCELLED`, `EXPIRED`) are never reopened; resubscribing creates a new row.
* `subscription_events` — append-only transition log `(from_status, to_status, reason, actor_type, actor_user_id)`.

## 7. Billing & payments

* `billing_profiles` — 1:1 with org (legal name, billing email, address, `country CHAR(2)`, `tax_id`, `tax_exempt`, preferred provider/currency). Snapshotted into `invoices.billing_details` on finalisation.
* `billing_customers` — provider customer reference, unique `(organization_id, provider)` and `(provider, provider_customer_id)`.
* `payment_methods` — tokenised provider references only (brand, last4, expiry). Unique `(provider, provider_payment_method_id)`; one default active method per org (partial unique, §9).
* `invoices` — `number` unique, assigned on finalisation (DRAFT has NULL); status `DRAFT|OPEN|PAID|VOID|UNCOLLECTIBLE`; totals: `total = subtotal − discount + tax`, `amount_due = total − amount_paid` (CHECKs, §9). Content immutable after DRAFT. `metadata.intent` (`new_subscription` | `renewal` | `plan_change` + `planPriceId`) tells the payment-success handler what to apply (BILLING.md §5.1).
* `invoice_items` — `amount_minor = quantity × unit_amount_minor` (negative allowed only for `DISCOUNT`/`ADJUSTMENT`).
* `invoice_number_sequences` — `id = '<PREFIX>-<YYYY>'`, `last_value` incremented with `SELECT … FOR UPDATE` inside the finalisation transaction → gap-free numbers like `INV-2026-000123`.
* `payments` — **one row per attempt**. `idempotency_key` unique (internal key `invoice:<id>:attempt:<n>` or client `Idempotency-Key`); unique `(provider, provider_reference)`; status `PENDING|REQUIRES_ACTION|PROCESSING|SUCCEEDED|FAILED|CANCELLED|EXPIRED|REFUNDED|PARTIALLY_REFUNDED`; `provider_metadata` sanitised.
* `refunds` — unique `idempotency_key`, unique `(provider, provider_refund_id)`.
* `webhook_events` — **unique `(provider, provider_event_id)` is the webhook idempotency guarantee**. Stores verified payload, processing status, attempts, linked `payment_id`/`organization_id` once resolved.
* `idempotency_keys` — HTTP `Idempotency-Key` store: unique `(scope, key)`, request hash, cached response, `locked_until`, TTL 24 h.

## 8. Usage, audit, settings, notifications, modules, outbox

* `usage_records` — raw usage events (`quantity`, `period_start`, optional unique `idempotency_key`). `usage_counters` — durable per-period aggregate, unique `(organization_id, feature_id, period_start)`; hot counting in Redis, flushed every minute.
* `audit_logs` — append-only; `organization_id` NULL for platform events; `actor_type USER|PLATFORM_ADMIN|SYSTEM|WEBHOOK`; `action` `<domain>.<verb>`; `outcome SUCCESS|DENIED|FAILURE`; `metadata` (before/after diff, secrets redacted); `request_id`, IP, UA. Indexes on `(organization_id, created_at DESC)`, `(organization_id, action, created_at DESC)`, `(organization_id, resource_type, resource_id)`, `(actor_user_id, created_at DESC)`. Range partitioning by month is a Phase 11 option.
* `organization_settings` / `user_settings` — key/value (`jsonb`) unique per owner + key; keys must exist in the code `SettingsRegistry` (Zod schema + default). `platform_settings` keyed by setting key.
* `notifications` — recipient `user_id`, optional `organization_id`; `read_at`, `archived_at`. `notification_preferences` unique `(user_id, type, channel)` (`type='*'` = channel default). `notification_deliveries` unique `(notification_id, channel)`.
* `modules` (`key` unique = manifest id), `module_versions` (unique `(module_id, version)`, full validated `manifest` + checksum), `module_dependencies` (normalised from manifest), `module_installations` (unique `(organization_id, module_id)`; status `INSTALLING|ACTIVE|INACTIVE|FAILED|UNINSTALLING|UNINSTALLED`), `module_configurations` (1:1 installation, `values` validated against manifest `configurationSchema`).
* `outbox_events` — `status PENDING|DISPATCHED|FAILED`, `available_at` for backoff; relay uses `FOR UPDATE SKIP LOCKED`.

## 9. Raw-SQL constraints (MUST be in the initial migration)

Prisma cannot express these; add them to the generated migration SQL (`prisma migrate dev --create-only`, then edit):

```sql
-- Roles: system role keys unique
CREATE UNIQUE INDEX roles_system_key_uq ON roles (key) WHERE organization_id IS NULL;
ALTER TABLE roles ADD CONSTRAINT roles_system_consistency_ck
  CHECK ((organization_id IS NULL) = is_system);

-- Scope tuple consistency
ALTER TABLE membership_roles ADD CONSTRAINT membership_roles_org_scope_ck
  CHECK (scope_type <> 'organization' OR scope_id = organization_id::text);
ALTER TABLE membership_permission_overrides ADD CONSTRAINT mpo_org_scope_ck
  CHECK (scope_type <> 'organization' OR scope_id = organization_id::text);

-- Invitations: one pending invite per org+email
CREATE UNIQUE INDEX invitations_pending_uq ON invitations (organization_id, email) WHERE status = 'PENDING';

-- Subscriptions: one live subscription per org
CREATE UNIQUE INDEX subscriptions_live_uq ON subscriptions (organization_id)
  WHERE status IN ('TRIALING','ACTIVE','PAST_DUE','SUSPENDED');

-- Plan prices: one active price per plan/currency/interval
CREATE UNIQUE INDEX plan_prices_active_uq ON plan_prices (plan_id, currency, interval, interval_count)
  WHERE is_active;
ALTER TABLE plan_prices ADD CONSTRAINT plan_prices_amount_ck CHECK (amount_minor >= 0 AND interval_count >= 1);

-- Payment methods: one default active method per org
CREATE UNIQUE INDEX payment_methods_default_uq ON payment_methods (organization_id)
  WHERE is_default AND status = 'ACTIVE';

-- Money sanity
ALTER TABLE invoices ADD CONSTRAINT invoices_totals_ck CHECK (
  total_minor = subtotal_minor - discount_minor + tax_minor
  AND amount_due_minor = total_minor - amount_paid_minor
  AND amount_paid_minor >= 0 AND tax_rate_bps BETWEEN 0 AND 10000);
ALTER TABLE invoice_items ADD CONSTRAINT invoice_items_amount_ck CHECK (
  quantity > 0 AND amount_minor = quantity * unit_amount_minor
  AND (amount_minor >= 0 OR type IN ('DISCOUNT','ADJUSTMENT')));
ALTER TABLE payments ADD CONSTRAINT payments_amount_ck CHECK (
  amount_minor > 0 AND amount_refunded_minor BETWEEN 0 AND amount_minor);
ALTER TABLE refunds ADD CONSTRAINT refunds_amount_ck CHECK (amount_minor > 0);
-- currency codes upper-case ISO-4217 shape
ALTER TABLE invoices ADD CONSTRAINT invoices_currency_ck CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE payments ADD CONSTRAINT payments_currency_ck CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE plan_prices ADD CONSTRAINT plan_prices_currency_ck CHECK (currency ~ '^[A-Z]{3}$');

-- Case-insensitive uniqueness helpers
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));
CREATE UNIQUE INDEX organizations_slug_lower_uq ON organizations (lower(slug));

-- Audit logs append-only
CREATE FUNCTION audit_logs_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_logs is append-only'; END $$;
CREATE TRIGGER audit_logs_no_update_delete BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();
-- (Retention purge runs as a dedicated DB role that disables the trigger in a controlled job.)
```

## 10. Critical transactions

| Operation | Transaction contents | Concurrency control |
|---|---|---|
| Create organization | org + owner membership + owner `membership_roles` + default settings + (optional) trial subscription + audit + outbox | — |
| Accept invitation | lock invitation row (`FOR UPDATE`), check PENDING & not expired & email match, upsert membership ACTIVE, copy roles, mark ACCEPTED, bump `authz_version`, audit | invitation row lock + `limit.members` check under org advisory lock |
| Assign role / override / remove member | write RBAC rows + `UPDATE organizations SET authz_version = authz_version + 1` + audit + outbox | — |
| Limit-checked create (members, projects, module installs) | `pg_advisory_xact_lock(hashtext('limit:'||org_id||':'||feature_key))`, count, compare to entitlement, insert | advisory lock |
| Finalise invoice | lock sequence row, assign number, compute totals, snapshot billing details, set OPEN | sequence row lock |
| Apply payment success | conditional update `payments` (status not already SUCCEEDED), invoice PAID, subscription transition (version check), subscription_event, bump `entitlements_version`, audit, outbox | `WHERE status IN (...)` + `version` |
| Webhook ingest | `INSERT … ON CONFLICT (provider, provider_event_id) DO NOTHING` | unique constraint |

## 11. Seed data (`packages/database/prisma/seed.ts`)

Idempotent upserts:
1. Core permission catalog (AUTHORIZATION.md §3).
2. System roles `owner`, `admin`, `billing_manager`, `member` + their `role_permissions`.
3. Feature catalog (`limit.members`, `limit.projects`, `limit.storage_mb`, `limit.installed_modules`, `meter.api_requests`, `flag.custom_roles`, `flag.advanced_reporting`, `flag.audit_export`, `module.project-management`, `module.reporting-analytics`).
4. Plans `free`, `starter`, `business` (+ prices in USD and ETB) and their entitlements (BILLING.md §6).
5. Platform settings defaults.
6. First-party modules + versions from `plugins/*/manifest.ts` (via the registry sync, which also upserts module permissions/features).
7. Dev only: a platform admin user and a demo org.

## 12. Migration policy

* One migration per PR touching the schema; named `YYYYMMDDHHMMSS_<verb>_<subject>`.
* Expand → migrate → contract for breaking changes; never drop/rename a column in the same release that stops writing it.
* Migrations must run on an empty DB and on a copy of staging in CI (`prisma migrate deploy` + `prisma migrate diff --exit-code` drift check).
* Changes to `schema.prisma` require Architect + Orchestrator approval (shared file).
