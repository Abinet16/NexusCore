# NexusCore — Multi-Tenancy

Status: **Draft for review (Phase 1)** · Owner: System Architect · Related: ADR-0003, ADR-0011, [AUTHORIZATION](./AUTHORIZATION.md), [DATABASE §2.1](./DATABASE.md)

---

## 1. Model

* **Tenant = Organization.** Every tenant-owned row carries NOT NULL `organization_id`.
* **Users are global**; they join tenants through `memberships` (unique per org+user). One user ↔ many orgs.
* **Shared database, shared schema** (pool model). Isolation is enforced by the application on every query, backed by constraints and tests; Postgres RLS is added as defence in depth in Phase 11 (ADR-0011).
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
6. **Webhooks** start un-tenanted; the tenant is resolved from our own records (payment → organization), never from provider-supplied metadata alone.

## 4. Tenant-aware data access

### 4.1 Prisma tenant extension (`@nexuscore/database`)

`createTenantClient(prisma, organizationId)` returns a Prisma client extended with a query extension for every model in `TENANT_MODELS` (generated list of models having `organizationId`):

| Operation | Behaviour |
|---|---|
| `findMany/findFirst/count/aggregate/groupBy/updateMany/deleteMany` | `where = { AND: [where, { organizationId }] }` |
| `findUnique/update/delete/upsert` | rewritten to the `*First`/`*Many` equivalent with the tenant filter, or verified post-read (throw `NotFound` if `organizationId` differs) |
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
* ESLint rule (`@nexuscore/config`): `PrismaService` may only be injected in `infrastructure/*.repository.ts`, `DatabaseModule`, seeds and migrations scripts. Raw SQL (`$queryRaw`) in tenant repositories must include `organization_id = ${ctx.organizationId}` and is reviewed.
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
| P5 Caches are tenant-keyed | Every Redis key containing tenant data starts with the orgId: `authz:v1:{orgId}:…`, `ent:v1:{orgId}:…`, `org:v1:{orgId}` |
| P6 Queries keys in UI | TanStack Query keys always include `orgId`; switching org clears org-scoped caches |
| P7 Jobs carry tenant | Every tenant job payload has `organizationId`; processors use `createTenantClient` |
| P8 Files | Object storage keys prefixed `orgs/{orgId}/…`; downloads only via short-lived signed URLs generated after authorization |
| P9 Platform admin | Admin APIs are separate and read tenant *metadata* only; no implicit membership; all actions audited |
| P10 Logs | Logs include `organizationId`; no tenant data payloads in logs |
| P11 Search/export | Exports run as tenant jobs with the same filters and permission checks as the API |
| P12 Modules | Module tables carry `organization_id`; module code gets a tenant-scoped client from the SDK, never raw Prisma |

## 6. Cross-tenant access prevention — verification

Mandatory test suites (owned by QA, executed in CI, release blockers):

1. **Matrix test**: for every tenant route (generated from the Nest router), user of org A calls the route with org B's id → 403/404; with org A's id but a resource id from org B → 404.
2. **Repository tests**: each tenant repository has a test with two orgs proving reads/updates/deletes never cross.
3. **Removed member**: member removed while holding a session → next request 403.
4. **Body smuggling**: `organizationId` in body/query on tenant routes is rejected or ignored.
5. **Job isolation**: a processor given org A never reads org B rows.
6. **Lint gate**: no `PrismaService` injection outside allowed paths.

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
