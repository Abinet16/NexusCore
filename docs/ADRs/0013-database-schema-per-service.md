# ADR-0013: One PostgreSQL instance, one schema + Prisma project per service

- Status: Accepted (2026-12-07) · Related: ADR-0008 (ids, money), ADR-0012

## Decision
- One PostgreSQL 16 instance (operational simplicity), two Postgres schemas: **`core`** (owned by core-api) and **`billing`** (owned by billing-service).
- Each schema has its own Prisma **6** project and migration history in a dedicated package:
  - `packages/db-core/prisma/schema.prisma` → client generated to `packages/db-core/src/generated/client`, env `CORE_DATABASE_URL` (`...?schema=core`)
  - `packages/db-billing/prisma/schema.prisma` → client generated to `packages/db-billing/src/generated/client`, env `BILLING_DATABASE_URL` (`...?schema=billing`)
  Packages (not `apps/*/prisma`) were chosen because the worker needs both clients and custom output paths avoid two `@prisma/client` instances colliding.
- Separate DB roles: `nexus_core` (rights on `core` only), `nexus_billing` (rights on `billing` only), migration roles per schema; the worker connects with both service roles.
- **No cross-schema foreign keys and no cross-schema queries/joins.** Cross-service references are UUID columns with indexes (e.g. `billing.*.organization_id` → core organization id; `actor_user_id` → core user id). Inside `billing`, tenant tables FK to `billing_accounts.organization_id`, the billing-side tenant anchor.
- Data needed across the boundary is obtained via internal APIs or mirrored by events (e.g. `billing_accounts.organization_name/organization_status`, `core.organizations.entitlements_version`).

## Consequences
+ Independent migrations and ownership; a future physical split into separate databases is a config change.
− Referential integrity across services is eventual (sagas + reconciliation jobs instead of FKs).
− Two Prisma clients in the worker (distinct output paths).
