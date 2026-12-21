# NexusCore — Multi-Tenancy

Status: **Revision 2 — three services (2026-12-07)** · Owner: System Architect · Related: ADR-0003, ADR-0011, ADR-0012, ADR-0013, ADR-0014, [AUTHORIZATION](./AUTHORIZATION.md), [DATABASE §2.1](./DATABASE.md)

---

## 1. Model

* **Tenant = Organization.** Every tenant-owned row carries NOT NULL `organization_id`.
* **Users are global**; they join tenants through `memberships` (unique per org+user). One user ↔ many orgs.
* **Shared database instance, schema per service, shared tables per tenant** (pool model): core data in Postgres schema `core`, billing data in `billing` (ADR-0013). Within each schema, tenant isolation is enforced by the owning service on every query, backed by constraints and tests; Postgres RLS backs this up since Phase 11 (§8, ADR-0011).
* **Both HTTP services enforce tenancy independently.** core-api resolves membership from its own DB; billing-service obtains it from core-api's internal `authz/resolve` endpoint (§9) and then scopes every billing query by `organization_id`.
* **No ambient "active organization" on the server.** The org is explicit in every tenant request path (`/api/v1/orgs/:orgId/...`). The UI's "current org" is just the `o/[orgSlug]` route segment.

## 2. Tenant isolation diagram

```mermaid
flowchart TB
  REQ["HTTP request<br/>/api/v1/orgs/{orgId}/members"] --> SG{SessionGuard<br/>valid Better Auth session?}
  SG -- no --> E401[401 UNAUTHENTICATED]
  SG -- yes --> TG{TenantContextGuard}
  TG --> V1{orgId valid UUID<br/>and org exists, not DELETED?}
  V1 -- no --> E404[404 ORGANIZATION_NOT_FOUND]
  V1 -- yes --> V2{membership(orgId, userId)<br/>status = ACTIVE?}
  V2 -- no --> E403a["403 NOT_A_MEMBER<br/>(audited)"]
  V2 -- yes --> V3{org SUSPENDED?}
  V3 -- "yes, route not @AllowSuspendedOrg" --> E403b[403 ORGANIZATION_SUSPENDED]
  V3 -- no --> CTX["RequestContext.tenant =<br/>{ organizationId, membershipId, userId }<br/>(AsyncLocalStorage / nestjs-cls)"]
  CTX --> PG{PermissionsGuard / EntitlementGuard}
  PG -- deny --> E403c[403]
  PG -- allow --> SVC[Service]
  SVC --> REPO["Tenant-aware repository<br/>requires TenantContext"]
  REPO --> TP["tenantPrisma(orgId)<br/>Prisma extension injects<br/>WHERE organization_id = orgId<br/>and sets it on create"]
  TP --> DB[("PostgreSQL<br/>(RLS policy<br/>organization_id = app.current_organization_id,<br/>explicit bypass for system paths)")]
  subgraph "Other tenant's rows"
    X[(rows with organization_id ≠ orgId)]
  end
  TP -. "never matched → 404" .-> X
```

## 3. Organization context resolution

1. **Source**: the `:orgId` route param only. Body/query `organizationId` fields are **ignored or rejected** on tenant routes (DTOs do not declare them; the global Zod pipe strips/rejects unknown keys).
2. `TenantContextGuard` (OrganizationsModule) runs after `SessionGuard`:
   * validate UUID format (otherwise 404),
   * load `organizations` row (cached in Redis `org:v1:{orgId}` 60 s; status changes evict),
   * load membership by `(organization_id, user_id)` and require `status = ACTIVE` (**not cached longer than the authz cache key allows** — the membership row is re-read per request or keyed on `authz_version`, so removal is immediate),
   * reject `SUSPENDED` orgs except for routes decorated `@AllowSuspendedOrg()` (billing read, subscription pay, org context, data export),
   * write `TenantContext` into the CLS store.
3. `TenantContext` type (contracts):
   ```ts
   interface TenantContext {
     organizationId: string;
     membershipId: string;
     userId: string;
     authzVersion: number;
     entitlementsVersion: number;
   }
   ```
4. Services receive `TenantContext` explicitly as the first argument for tenant operations (`membersService.list(ctx, query)`), rather than silently reading CLS — explicit is testable. CLS is used for logging, audit enrichment and the Prisma extension safety net.
5. **Worker jobs** carry `organizationId` in the job payload and build a `SystemTenantContext { organizationId, actor: 'system' }`; there is no request to derive it from.
6. **Webhooks** (billing-service) start un-tenanted; the tenant is resolved from our own records (payment → organization), never from provider-supplied metadata alone.
7. **billing-service** builds its `TenantContext` from the `ResolvePrincipalResponse` returned by core-api for the path `:orgId` (membership must be non-null and ACTIVE; org not DELETED; SUSPENDED allowed only on `@AllowSuspendedOrg()` billing routes such as viewing/paying invoices).

## 4. Tenant-aware data access

### 4.1 Prisma tenant extension (`@nexuscore/db-core` and `@nexuscore/db-billing`)

Each db package exports `TENANT_MODELS` (generated from its DMMF: models with a required `organizationId`), and each owning service exposes `createTenantClient(db, organizationId)` (`apps/core-api/src/database/tenant-client.ts`, `apps/billing-service/src/database/tenant-client.ts`), built on the shared engine `createTenantScopedClient` in `@nexuscore/service-kit` (`tenancy/tenant-scope.ts`). *Implementation note (Phase 3):* the engine wraps the client with a typed proxy instead of Prisma's `$extends`, because interactive-transaction clients cannot be extended and repositories must scope the caller's `tx` identically; unsupported delegate methods throw (default deny). Rules for every model in `TENANT_MODELS`:

| Operation | Behaviour |
|---|---|
| `findMany/findFirst/count/aggregate/groupBy/updateMany/deleteMany` | `where = { AND: [where, { organizationId }] }` |
| `findUnique/update/delete/upsert` | `organizationId` added to the unique `where` (Prisma ≥ 5 extended unique filters) — another tenant's row behaves exactly like a missing one (`null` / P2025) |
| `create/createMany` | sets `data.organizationId = organizationId`; throws if caller passed a different one |
| Nested writes into tenant models | forbidden through the extension (throws) — use repositories |

Global and hybrid models (DATABASE §2.1) are excluded; hybrid models (`roles`) have repository methods that explicitly query `organization_id = :org OR organization_id IS NULL` for reads and `= :org` for writes.

### 4.2 Repository contract

```ts
// every tenant-owned repository
abstract class TenantRepository<T> {
  protected db(ctx: TenantContext, tx?: Prisma.TransactionClient): TenantPrismaClient;
}
```
* Repositories are the **only** place that touches Prisma for tenant models.
* ESLint rule (`@nexuscore/config`, `createConfig({ dataAccess: true })` in core-api and billing-service): `PrismaService` / `PrismaClient` may only be imported in `infrastructure/*.repository.ts`, `infrastructure/*.adapter.ts`, `src/database/**` (DatabaseModule, `TransactionHost`, `TenantRepository`), `src/domain/**` (domain-library module), `src/cli/**` (seeds) and tests (`packages/config/test/data-access.test.mjs`). Raw SQL (`$queryRaw`) in tenant repositories must include `organization_id = ${ctx.organizationId}` and is reviewed.
* Transactions: `TransactionHost` provides an interactive transaction; repositories accept the `tx` client and the tenant extension wraps it identically.

### 4.3 Integrity inside a tenant

* Cross-row references are validated to belong to the same org in services (e.g. assigning role R to membership M requires `R.organizationId ∈ {M.organizationId, NULL}`), and DB CHECKs enforce scope consistency (DATABASE §9).
* Child tables denormalise `organization_id`; services always set it from the parent, never from input.

## 5. Isolation policies

| Policy | Rule |
|---|---|
| P1 Explicit context | Tenant routes take org only from the path; unknown/foreign IDs → 404 |
| P2 Membership required | Every tenant request re-validates ACTIVE membership; removed/suspended members are rejected immediately |
| P3 No existence oracle | Resources from another tenant are indistinguishable from non-existent (404) |
| P4 Filter at the data layer | Tenant extension + repository contract; never rely on frontend filtering |
| P5 Caches are tenant-keyed | Every Redis key containing tenant data includes the orgId segment (`REDIS_KEYS` in contracts): `authz:v1:{orgId}:…`, `ent:v1:{orgId}:…`, `bctx:v1:{tokenHash}:{orgId}:…`, `usage:{orgId}:…` |
| P6 Queries keys in UI | TanStack Query keys always include `orgId`; switching org clears org-scoped caches |
| P7 Jobs carry tenant | Every tenant job payload has `organizationId`; processors use `createTenantClient` |
| P8 Files | Object storage keys prefixed `orgs/{orgId}/…`; downloads only via short-lived signed URLs generated after authorization |
| P9 Platform admin | Admin APIs are separate and read tenant *metadata* only; no implicit membership; all actions audited |
| P10 Logs | Logs include `organizationId`; no tenant data payloads in logs |
| P11 Search/export | Exports run as tenant jobs with the same filters and permission checks as the API |
| P12 Modules | Module tables carry `organization_id`; module code gets a tenant-scoped client from the SDK, never raw Prisma |
| P13 Service boundary | A service never reads another service's schema (DB roles enforce it). Cross-service data is fetched through internal APIs that take the `organizationId` explicitly and return only that tenant's data |
| P14 Events carry tenant | Integration events carry `organizationId`; consumers create tenant clients from it and never derive tenant from payload fields supplied by end users |
| P15 Webhooks | billing resolves the tenant from its own `payments` row, never from provider metadata |

## 6. Cross-tenant access prevention — verification

Mandatory test suites (owned by QA, executed in CI, release blockers):

1. **Matrix test**: for every tenant route (generated from the Nest router), user of org A calls the route with org B's id → 403/404; with org A's id but a resource id from org B → 404.
2. **Repository tests**: each tenant repository has a test with two orgs proving reads/updates/deletes never cross.
3. **Removed member**: member removed while holding a session → next request 403.
4. **Body smuggling**: `organizationId` in body/query on tenant routes is rejected or ignored.
5. **Job isolation**: a processor given org A never reads org B rows.
6. **Lint gate**: no `PrismaService` injection outside allowed paths.
7. **Service isolation**: billing routes with org B id for a member of org A → 403/404 (principal from core says not a member); `nexus_core` role cannot `SELECT` from `billing.*` and vice versa (CI DB test); internal endpoints reject calls without a valid service token.

## 7. Organization lifecycle

| State | Access |
|---|---|
| ACTIVE | normal |
| SUSPENDED (platform) | members can sign in and see a suspension notice, billing read & pay, settings read; all other tenant routes 403 |
| DELETED (soft) | all tenant routes 404; owner can't restore via API in MVP (platform admin can within 30 days); `organization.purge-deleted` job hard-deletes non-financial data after 30 days and anonymises financial records' attribution |

Subscription status (BILLING.md) is orthogonal: it changes **entitlements**, not tenant access.

## 8. Row-Level Security (P11-2, as built)

RLS is the database-side safety net behind the tenant-scoped client (§4.1): even a query that slips past the
repository contract (a raw SQL statement, a forgotten `where`, a bug in the Prisma rewrite) cannot read or write
another tenant's rows.

### 8.1 Policies
* **Which tables.** Every tenant-owned table, i.e. every model with a required `organization_id` (exactly `TENANT_MODELS`; a
  catalog test per schema fails if a tenant table lacks RLS):
  * `core` (11): `memberships`, `invitations`, `membership_roles`, `membership_permission_overrides`, `audit_exports`,
    `organization_settings`, `module_installations`, `module_configurations`, `pm_projects`, `pm_tasks`, `ra_saved_reports`;
  * `billing` (12): `billing_accounts`, `organization_entitlement_overrides`, `subscriptions`, `subscription_events`,
    `billing_customers`, `payment_methods`, `invoices`, `invoice_items`, `payments`, `refunds`, `usage_records`, `usage_counters`.
* **Policy** `tenant_isolation` (`USING` and `WITH CHECK`): `current_setting('app.bypass_rls', true) = 'on' OR organization_id =
  NULLIF(current_setting('app.current_organization_id', true), '')::uuid`. The settings are wrapped in `(SELECT ...)` so they are
  evaluated once per statement (indexes stay usable). No setting at all means no visible rows and rejected writes (**fail closed**).
* **Roles.** Runtime roles `nexus_core` / `nexus_billing` are not table owners, not superusers and have no `BYPASSRLS`, so
  policies apply. The tables are also `FORCE ROW LEVEL SECURITY` (owner = migrator role, which never serves requests; a future data
  migration that must cross tenants runs `SELECT set_config('app.bypass_rls','on',true)` first). Migrations:
  `packages/db-core|db-billing/prisma/migrations/20261221130000_row_level_security`; `prisma migrate diff` stays clean (Prisma does
  not model policies).
* Not covered by RLS, by design: global tables, and the **hybrid** tables whose `organization_id` is nullable (platform rows):
  `roles`, `audit_logs`, `notifications`, `outbox_events`, `webhook_events`; child tables without their own org column
  (`invitation_roles`, `role_permissions`) are reached only through RLS-protected parents. See §8.5.

### 8.2 How the context reaches the connection (`packages/service-kit/src/tenancy/rls.ts`)
Settings are always set with `set_config(name, value, true)` (transaction-local), both at once (`app.current_organization_id`
and `app.bypass_rls`), so a pooled connection never carries a context into its next use and a tenant context never inherits an
earlier bypass on the same transaction.
* **Tenant client** `createTenantClient(db, organizationId)` = `createTenantScopedClient(..., { rls: true })`: every operation on
  any model (global ones too, because a relation select such as `organization { memberships }` reads RLS tables) and every
  `$queryRaw`/`$executeRaw` runs in the organization's context.
  * on the **root client** the operation becomes a batch `$transaction([set_config, op])`;
  * on an **interactive transaction client** (`TransactionHost.run`, `BillingTransactionHost.run`, worker `consumeOnce`) one
    `set_config` is issued per context change (tracked per transaction object) and operations on a transaction are serialised, so
    concurrent `Promise.all` operations under different contexts cannot interleave.
* **System client** `createCoreSystemClient` / `createBillingSystemClient` = `createSystemClient(db)`: the same wrapping with
  `app.bypass_rls = 'on'` for every model delegate and raw query; `$transaction(fn)` hands `fn` a system transaction client (the
  array form is rejected). `createTenantClient` always unwraps a system client first, so a tenant call is never silently a bypass.
* A plain `PrismaService` (core-api) has **no** context: reading or writing a tenant table through it returns nothing / is rejected.

### 8.3 Bypass paths (the complete list)
Only the system client sets the bypass. Every use is one of:
1. **core-api `TenantRepository.unscoped()`** (global/hybrid models and platform paths): platform-admin organization lists and
   counts, admin user detail (`UsersRepository.adminFind` memberships), the memberships-of-a-user lookup across organizations,
   invitation lookup by token hash (before the tenant is known), module-installation scans (registry sync, entitlement loss),
   module registry/permission catalog and `AuthorizationRepository.loadCatalog` (global tables filtered by installation of one org).
2. **core-api sign-up gate** (`better-auth.adapter.ts`): "is there a pending invitation for this e-mail" across organizations.
3. **`CORE_DB`** (the core domain's own client, used by the worker): outbox relay, `consumeOnce` inbox consumers (audit ingest,
   notification ingest, entitlements mirror, authz-version sync, module-entitlement-loss, deliver-email), `invitation.expire-scan`,
   audit export processing, audit retention purge (`audit.retention-scan`).
4. **billing-service `BILLING_DB`** (the system-wrapped `PrismaService`; also the worker's billing client): every repository's
   un-scoped reads — admin lists (payments, invoices, subscriptions, subscription events, overrides), webhook correlation by
   provider reference (the organization is not known yet), renewal / trial-expiry / collect / reconcile scans, usage-counter flush,
   billing-profile reads, the outbox relay and billing event handlers. Tenant-bound work inside the same repositories uses
   `createTenantClient` (RLS context).
5. **Test fixtures**: `startCoreApi().prisma`, billing integration tests' `prisma` and `tenant-isolation.int.test.ts` act as the
   platform (system client). Policy behaviour itself is tested with the raw runtime role (§8.4).

Request-scoped code (controllers → services → repositories using `this.db(ctx)` / `createTenantClient`, PLUGIN_DB, PLUGIN_INSIGHTS
including its raw aggregate SQL, the tenant-context guard's membership read) runs under the organization context, never bypass.

### 8.4 Tests
* `packages/db-core|db-billing/src/__tests__/rls.int.test.ts` (runtime role, hand-written SQL): every `TENANT_MODELS` table has RLS
  enabled + forced + a policy and the role is neither owner nor superuser nor `BYPASSRLS`; no context → 0 rows and writes rejected;
  org A without any `WHERE` cannot select, update, delete or insert/move rows of org B; bypass sees everything; the context does not
  leak across pooled connections nor from an earlier bypass.
* `apps/core-api/src/__tests__/rls.int.test.ts`: plain runtime client sees nothing; tenant client raw SQL and relation selects are
  confined to the organization; system client crosses tenants (root and transaction); tenant -> system -> tenant inside one
  transaction (also concurrent); a worker job (`expirePendingInvitations`) works across tenants.
* `packages/service-kit/src/__tests__/rls.test.ts`: context wrapping logic with fake clients. Gate: all existing suites pass unchanged
  apart from fixtures switching to the system client.

### 8.5 Gaps / follow-ups
* Hybrid tables (`audit_logs`, `notifications`, `roles`, `outbox_events`, `webhook_events`) are not under RLS yet: a policy
  `organization_id IS NULL OR <tenant> OR bypass` is possible but needs their (many) system readers/writers moved to the system client.
* Billing repositories still use the system `BILLING_DB` for some single-organization reads that carry an explicit `organization_id`
  predicate (e.g. billing profile); they are protected by the repository filter, not by RLS. Move them to `createTenantClient`.
* Overhead (local Postgres, 1 connection hop): about +1.0 ms for a root-level operation (batch BEGIN/SET/op/COMMIT, 0.5 ms -> 1.5 ms),
  about +0.3-0.5 ms per transaction. If a hot path needs it, open one transaction per request and set the context once.
* Pooling through PgBouncer in *session* mode or direct connections is fine; transaction-mode pooling is fine too (settings are
  transaction-local).

## 9. Tenant isolation across services

```mermaid
flowchart TB
  REQ["/api/v1/orgs/{orgId}/billing/invoices"] --> BS[billing-service PrincipalGuard]
  BS --> VK["Redis MGET authz:ver:{orgId}, user:ver:{uid}, sess:revoked:{hash}"]
  VK --> C{"cached principal<br/>bctx:v1:{hash}:{orgId}:{ver}:{uver}?"}
  C -- miss --> CORE["core-api /internal/v1/authz/resolve<br/>(Service JWT)"]
  CORE --> M{"session valid · org exists ·<br/>membership ACTIVE?"}
  M -- no --> E["401 / 404 / 403"]
  M -- yes --> SET[cache principal 60 s]
  C -- hit --> P
  SET --> P{"billing.read in compiled set<br/>(deny precedence)"}
  P -- no --> E2[403 PERMISSION_DENIED]
  P -- yes --> TC["TenantContext { organizationId: orgId }"]
  TC --> TP["billing tenant client<br/>WHERE organization_id = orgId<br/>(schema billing, role nexus_billing)"]
  CORE -.->|"core role nexus_core<br/>schema core only"| PGc[(core)]
  TP --> PGb[(billing)]
```

* The cache key includes the current `authz_version` and user version read from Redis on every request; core-api writes those keys right after committing any change, so membership removal, role changes, user disable and session revocation take effect on the next billing request.
* If core-api is unreachable and no valid cached principal exists → 503 `DEPENDENCY_UNAVAILABLE` (fail closed).
* The worker processes events for org X with a tenant client for X created from the event's `organizationId`.
