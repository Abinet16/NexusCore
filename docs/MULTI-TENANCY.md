# NexusCore — Multi-Tenancy

Status: **Revision 2 — three services (2026-12-07)** · Owner: System Architect · Related: ADR-0003, ADR-0011, ADR-0012, ADR-0013, ADR-0014, [AUTHORIZATION](./AUTHORIZATION.md), [DATABASE §2.1](./DATABASE.md)

---

## 1. Model

* **Tenant = Organization.** Every tenant-owned row carries NOT NULL `organization_id`.
* **Users are global**; they join tenants through `memberships` (unique per org+user). One user ↔ many orgs.
* **Shared database instance, schema per service, shared tables per tenant** (pool model): core data in Postgres schema `core`, billing data in `billing` (ADR-0013). Within each schema, tenant isolation is enforced by the owning service on every query, backed by constraints and tests; Postgres RLS is added in Phase 11 (ADR-0011).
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
  TP --> DB[("PostgreSQL<br/>(Phase 11: RLS policy<br/>organization_id = current_setting('app.org_id'))")]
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

## 8. Phase 11 hardening: Row-Level Security (planned)

* Enable RLS on tenant tables with policy `organization_id = current_setting('app.org_id')::uuid`.
* `createTenantClient` runs each operation inside a transaction that first executes `SELECT set_config('app.org_id', $1, true)`.
* Platform/system jobs use a separate DB role with `BYPASSRLS`, restricted to the worker.
* Gate: enabling RLS must not change any API test outcome.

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
