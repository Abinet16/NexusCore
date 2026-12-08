# NexusCore — Authentication & Authorization

Status: **Revision 2 — three services (2026-12-07)** · Owner: System Architect · Implementer: Authentication & RBAC Engineer · Related: ADR-0004, ADR-0005, ADR-0012, ADR-0014

---

## 1. Authentication (Better Auth)

### 1.1 Responsibilities split

| Concern | Owner |
|---|---|
| Registration, login, logout, email verification, password reset, change email/password, session list/revoke | **Better Auth** (mounted in core-api `AuthModule` at `/api/auth/*`; billing-service never runs Better Auth) |
| Organizations, memberships, invitations, roles, permissions, platform roles | **NexusCore core-api** (Better Auth `organization`, `admin`, `access` plugins are **not** enabled — ADR-0004) |
| Authorization decisions for billing routes | billing-service, using the compiled permission set returned by core-api (§10) — same algorithm, same decorators |

### 1.2 Better Auth configuration (binding)

```ts
betterAuth({
  database: prismaAdapter(prisma, { provider: 'postgresql' }),
  baseURL: env.BETTER_AUTH_URL,            // public web origin, e.g. https://app.example.com
  basePath: '/api/auth',
  secret: env.BETTER_AUTH_SECRET,
  trustedOrigins: [env.APP_URL],
  emailAndPassword: { enabled: true, requireEmailVerification: true, minPasswordLength: 10,
                      sendResetPassword: /* enqueue email job */ },
  emailVerification: { sendOnSignUp: true, autoSignInAfterVerification: true,
                       sendVerificationEmail: /* enqueue email job */ },
  user: { additionalFields: {
      platformRole: { type: 'string', input: false, defaultValue: 'USER' },
      disabledAt:   { type: 'date',   input: false, required: false } } },
  session: {
    expiresIn: 60 * 60 * 24 * 7,           // 7 days
    updateAge: 60 * 60 * 24,               // sliding refresh daily
    storeSessionInDatabase: true,          // sessions table is authoritative
    cookieCache: { enabled: false },       // revocation must be immediate
  },
  secondaryStorage: redisSecondaryStorage, // session lookup cache + rate-limit storage
  rateLimit: { enabled: true, storage: 'secondary-storage' },
  advanced: { database: { generateId: false }, useSecureCookies: true },   // DB generates UUIDv7
  databaseHooks: { session: { create: { before: rejectDisabledUsers } } },
});
```

**Session storage decision:** the `sessions` table is the system of record (auditable, revocable by row); Redis secondary storage is a lookup cache. Cookie cache is disabled so revocation, user disabling and sign-out take effect on the next request. Exact option names are verified against the pinned Better Auth version during Phase 3; semantics above are binding.

**As implemented (Phase 3, `better-auth@1.7.29` pinned exactly; `apps/core-api/src/modules/auth/infrastructure/better-auth.adapter.ts`):** option names above verified against the package types, plus:
* `emailAndPassword.revokeSessionsOnPasswordReset: true`; a `hooks.before` on `/change-password` forces `revokeOtherSessions: true` (SECURITY §3.1).
* `databaseHooks.session.create.before` rejects users with `disabledAt` (`403 { code: "ACCOUNT_DISABLED" }`); `databaseHooks.session.delete.after` writes `sess:revoked:{sha256(token)}` for **every** ended session (sign-out, revoke, revoke-other/-all, password reset, user disable); `hooks.after` on `/revoke-sessions` does `INCR user:ver:{userId}`. Platform-admin disable deletes all sessions through Better Auth's internal adapter (DB rows + Redis cache) and bumps `user:ver`.
* Redis secondary storage keys are namespaced `ba:*` (`REDIS_KEYS.betterAuth`). Rate limiting uses `x-forwarded-for`; proxies in front of core-api are declared with `AUTH_TRUSTED_PROXIES` (CIDRs).
* `useSecureCookies` follows `AUTH_SECURE_COOKIES` (default on; off only for a plain-http `APP_URL` outside production; always on in production). `baseURL` = `BETTER_AUTH_URL` (default `APP_URL`).
* `SessionGuard` calls `getSession` with `disableRefresh` (sliding refresh happens on `/api/auth/get-session`). Better Auth endpoints answer in Better Auth's own format (`{ code, message }`), not the `/api/v1` envelope.
* Verification/reset emails are enqueued as `notification.email_requested` outbox events and delivered by the worker (P3-2).
* `/api/v1/admin/*` is default-deny: `PlatformRoleGuard` requires `@PlatformRoles(...)`. Interim (until P4-2/P4-3): `PermissionsGuard` evaluates `@RequirePermissions` with an org-wide resolver (owner = all core permissions, role grants, org-scoped overrides with deny precedence; no resource scopes, no compiled-set cache) and denies tenant routes that declare neither `@RequirePermissions` nor `@MemberOnly`.

### 1.3 Session resolution in core-api

`SessionGuard` calls `auth.api.getSession({ headers })`; on success sets `RequestContext.user = { id, email, emailVerified, platformRole }`. Users with `disabledAt` → 401 and their sessions are deleted. `@Public()` skips the guard. `@RequireVerifiedEmail()` (default on all org-creating and invitation-accepting routes) → 403 `EMAIL_NOT_VERIFIED`.

### 1.4 Invitations (token security)

* Raw token: 32 random bytes, base64url; stored only as SHA-256 `token_hash`; sent only by email link `${APP_URL}/invitations/{token}`.
* Single-use, expires after `invitations.ttl_days` (default 7), bound to invited email (case-insensitive) — acceptance requires a session whose verified email matches.
* Resend rotates the token (old link dies). Revoke/accept/expire set terminal status. Lookups are constant-time on the hash; preview endpoint rate-limited.

## 2. Authorization concepts

| Concept | Definition |
|---|---|
| **Permission** | Global key `<namespace>.<action>` or `<module-key>.<resource>.<action>`. Catalog row in `permissions` |
| **Role** | Named set of permissions (grants only). System roles (global, immutable) or org custom roles |
| **Scope** | `(scopeType, scopeId)`. Org-wide = `('organization', orgId)`. Resource scope = `(<resourceType>, <resourceId>)`, where `resourceType` must be in the permission's `scopable_resource_types` |
| **Role assignment** | `membership_roles`: membership × role × scope |
| **Override** | `membership_permission_overrides`: membership × permission × scope × effect (`ALLOW`/`DENY`), optional expiry |
| **Effective permission** | Result of the resolution algorithm (§5) — the only thing guards consult |

## 3. Core permission catalog

Seeded by `seed.ts`; constants exported from `@nexuscore/contracts` (`CORE_PERMISSIONS`). Module permissions are added by manifests (PLUGIN-ARCHITECTURE §4).

| Key | Group | Description |
|---|---|---|
| `organization.read` | Organization | View organization profile |
| `organization.update` | Organization | Edit name, slug, logo |
| `organization.transfer` | Organization | Transfer ownership (owner role only) |
| `organization.delete` | Organization | Delete organization (owner role only) |
| `members.read` | Members | List members and invitations |
| `members.create` | Members | Invite members, resend/revoke invitations |
| `members.update` | Members | Suspend/reactivate members |
| `members.delete` | Members | Remove members |
| `roles.read` | Access | View roles, permissions, assignments, overrides |
| `roles.manage` | Access | Create/edit/delete custom roles |
| `roles.assign` | Access | Assign/unassign roles, manage direct overrides |
| `billing.read` | Billing | View subscription, invoices, payments, usage |
| `billing.manage` | Billing | Change plan, checkout, cancel, payment methods, billing profile |
| `modules.read` | Modules | View catalog and installed modules |
| `modules.install` | Modules | Install / uninstall modules |
| `modules.manage` | Modules | Activate/deactivate/configure installed modules |
| `audit.read` | Audit | View/export audit logs |
| `settings.read` | Settings | View organization settings |
| `settings.manage` | Settings | Change organization settings |

### 3.1 System roles

| Role key | Grants |
|---|---|
| `owner` | **All** core permissions and all permissions of modules **active** in the org (computed, not stored — avoids drift when modules are installed). Cannot be targeted by overrides. At least one ACTIVE owner per org at all times |
| `admin` | All core permissions **except** `organization.transfer`, `organization.delete`, `billing.manage`; plus module permissions listed in manifests' `defaultRoleGrants.admin` |
| `billing_manager` | `organization.read`, `members.read`, `billing.read`, `billing.manage`, `settings.read` |
| `member` | `organization.read`, `members.read`, `modules.read`; plus `defaultRoleGrants.member` from manifests |

Only owners can assign/unassign the `owner` role. Module default grants for `admin`/`member` are stored as global `role_permissions` rows on the system roles, upserted at registry sync; they are effective only while the module is active in the org.

### 3.2 Platform roles (not tenant RBAC)

`users.platform_role`: `USER` | `PLATFORM_SUPPORT` | `PLATFORM_ADMIN`. Platform permissions are code constants (`PLATFORM_PERMISSIONS`) mapped to roles in code:

| Permission | SUPPORT | ADMIN |
|---|---|---|
| `platform.organizations.read`, `platform.users.read`, `platform.billing.read`, `platform.modules.read`, `platform.settings.read`, `platform.audit.read`, `platform.system.read` | ✓ | ✓ |
| `platform.organizations.manage`, `platform.users.manage`, `platform.billing.manage`, `platform.modules.manage`, `platform.settings.manage` | | ✓ |

Platform roles grant **no** access to `/orgs/:orgId/*` routes. Promoting/demoting platform roles is audited; the first admin is created by a CLI seed command, never through the public API.

## 4. Scopes

* Permissions declare which resource types they may be scoped to (`scopable_resource_types`). Core permissions are org-wide only (empty list) in MVP; module permissions may declare e.g. `["project-management.project"]`.
* A check may include a **resource descriptor**:
  ```ts
  interface ResourceRef { type: string; id: string; ancestors?: { type: string; id: string }[] }
  ```
  `ancestors` lets modules express hierarchy (e.g. task → project) without the core knowing module tables.
* **Applicable scopes** for a check on resource R in org O: `{ ('organization', O) } ∪ { (R.type, R.id) } ∪ R.ancestors`. Without a resource only `('organization', O)` applies.
* Lists: for a user who only has resource-scoped grants, `authz.resolveAccessibleScopes(ctx, permission, resourceType)` returns `{ all: true }` or `{ all: false, ids: string[], deniedIds: string[] }` so repositories can filter lists.

## 5. Permission resolution algorithm

`AuthorizationService.can(ctx, permissionKey, resource?) → Decision`

```
1. Authenticated?            no  → DENY (UNAUTHENTICATED)          [SessionGuard]
2. Resolve organization O   from route; missing/deleted → 404     [TenantContextGuard]
3. Membership M(O, user) ACTIVE? no → DENY (NOT_A_MEMBER)          [TenantContextGuard]
4. Permission P exists in catalog?  no → DENY + log error (programming bug)
   If P.moduleId ≠ null and module not ACTIVE in O → DENY
5. Load compiled permission set for M (cache key authz:v1:{O}:{M}:{authzVersion}):
     roleGrants   = ⋃ role_permissions of roles assigned to M, tagged with assignment scope
                    (owner role ⇒ every permission valid for O at org scope)
     overrides    = non-expired overrides of M (ALLOW / DENY, tagged with scope)
6. S = applicable scopes for (O, resource)
7. If ∃ DENY override for P with scope ∈ S         → DENY  (EXPLICIT_DENY)   ← deny precedence
8. If ∃ role grant for P with scope ∈ S
   or ∃ ALLOW override for P with scope ∈ S          → ALLOW (source recorded)
9. Otherwise                                          → DENY  (NO_GRANT)    ← default deny
```

Properties:
* **Explicit deny always wins**, regardless of scope specificity: an org-wide DENY blocks a resource-scoped ALLOW, and a resource-scoped DENY blocks an org-wide grant for that resource (and its descendants via `ancestors`).
* Roles never deny; denies only come from overrides. Owner memberships cannot receive overrides (validated on write; resolver also ignores any such row defensively) so an org can never lock out its owner.
* The decision object: `{ allowed: boolean; reason: 'GRANTED' | 'EXPLICIT_DENY' | 'NO_GRANT' | 'MODULE_INACTIVE' | 'NOT_A_MEMBER' | 'UNKNOWN_PERMISSION'; source?: { kind: 'role' | 'override'; id: string; scope } }`.
* Denials on privileged permissions (`roles.*`, `billing.manage`, `members.delete`, `modules.install`, `organization.*`) are written to `audit_logs` with `outcome = DENIED`.

```mermaid
flowchart TD
  A[can ctx, permission P, resource R?] --> B{Session valid?}
  B -- no --> D1[DENY · UNAUTHENTICATED]
  B -- yes --> C{Org O exists & not deleted?}
  C -- no --> D2[404 ORGANIZATION_NOT_FOUND]
  C -- yes --> E{Membership M ACTIVE?}
  E -- no --> D3[DENY · NOT_A_MEMBER]
  E -- yes --> F{P in catalog?<br/>module of P active in O?}
  F -- no --> D4[DENY · UNKNOWN_PERMISSION / MODULE_INACTIVE]
  F -- yes --> G["Load compiled set<br/>authz:v1:{O}:{M}:{authzVersion}<br/>(Redis → else DB → cache)"]
  G --> H["S = {organization:O} ∪ {R} ∪ ancestors(R)"]
  H --> I{Any DENY override<br/>for P in S?}
  I -- yes --> D5[DENY · EXPLICIT_DENY]
  I -- no --> J{Any role grant or<br/>ALLOW override for P in S?}
  J -- yes --> OK[ALLOW · source recorded]
  J -- no --> D6[DENY · NO_GRANT default]
```

## 6. Anti-privilege-escalation rules

Enforced in Roles/Permissions services (in addition to the route permission):

1. **Grant ceiling**: creating/editing a role, assigning a role, or adding an ALLOW override requires that the actor *currently holds* (effective, org-wide) every permission being granted. Violation → 422 `PRIVILEGE_ESCALATION`.
2. Only `owner` may assign/remove `owner`, transfer ownership, delete org.
3. Last ACTIVE owner cannot be removed, suspended, demoted, or leave (422).
4. Actors cannot modify their own role assignments or overrides (prevents self-elevation and self-lockout), except leaving the org.
5. System roles are immutable to tenants (409).
6. Overrides cannot target owner memberships.
7. All RBAC mutations are audited with before/after.

## 7. Caching & invalidation

| Cache | Key | Value | TTL |
|---|---|---|---|
| Compiled permission set | `authz:v1:{orgId}:{membershipId}:{authzVersion}` | `{ orgGrants: string[], scopedGrants: [perm, type, id][], orgDenies: string[], scopedDenies: [...], nextExpiry: ISO\|null }` | `min(10 min, nextExpiry − now)` |
| Active module permissions per org | `authz:mods:v1:{orgId}:{authzVersion}` | `string[]` of permission keys valid in org | 10 min |
| Request memo | CLS | decisions computed in this request | request |

**Invalidation = version bump**: any change affecting authorization runs, in the same DB transaction, `UPDATE organizations SET authz_version = authz_version + 1 WHERE id = :orgId`. Triggers: role create/update/delete, role permission changes, role assignment changes, override changes, membership status change, module install/activate/deactivate/uninstall in that org, owner transfer. Global changes (system role grants, permission catalog sync) bump **all** orgs' versions (`UPDATE organizations SET authz_version = authz_version + 1`) — rare, platform-only.

`TenantContextGuard` reads `authz_version` with the org/membership row on every request, so new keys are used immediately after commit; stale keys expire by TTL.

**Cross-service publication:** right after commit, core-api also writes `SET authz:ver:{orgId} <authzVersion>` (and on user-level changes — disable, revoke-all sessions, platform-role change — `INCR user:ver:{userId}`; on single session sign-out/revoke `SET sess:revoked:{sha256(token)} 1 EX 120`). billing-service includes these values in its principal cache key (§10), so changes are effective there on the next request. The `authorization.changed` event is a durable backup (if the Redis write failed, the consumer re-writes the key).

## 8. Guards & decorators (AuthorizationModule)

```ts
@Public()                                   // skip SessionGuard
@RequireVerifiedEmail()
@PlatformRoles('PLATFORM_ADMIN')            // /admin routes; PLATFORM_SUPPORT for reads
@AllowSuspendedOrg()
@RequirePermissions('members.update')       // ALL of the listed permissions, org scope
@RequireAnyPermission('billing.read', 'billing.manage')
@RequirePermissions('project-management.projects.update',
  { resource: { type: 'project-management.project', idParam: 'projectId' } })  // scoped check
@RequireFeature('flag.custom_roles')        // entitlement (EntitlementGuard → core EntitlementsClient → billing snapshot)
@RequireModule('project-management')        // ModuleActiveGuard (implicit on /m/:moduleKey)
```

* Every controller route under `/orgs/:orgId` **must** carry `@RequirePermissions`, `@RequireAnyPermission`, or `@MemberOnly()` (explicit "any active member"). A boot-time check scans route metadata and fails startup if a tenant route has none.
* Resource-level checks that need loaded data are done in services: `await this.authz.assert(ctx, 'x.y', resourceRef)` (throws `PermissionDeniedException`).
* `GET /orgs/:orgId/context` returns `permissions` (org-wide effective keys) and `scopedPermissions` for UI gating only.

## 9. Testing requirements

Unit (resolver, pure function over a compiled set — shared by core-api and billing-service): deny precedence across all scope combinations, default deny, expiry, owner computed grants, module-inactive filtering. Integration: guards on real routes, version-bump invalidation, removed member, escalation rules, last owner; billing-service principal resolution (cache hit/miss, revocation via Redis version keys, core down → 503). These are release gates (QA).

## 10. Authorization in billing-service

billing-service has no access to the `core` schema and does not run Better Auth. Its `PrincipalGuard` (PrincipalModule) does:

1. Extract the Better Auth session cookie; compute `tokenHash = sha256(token)`. No cookie → 401.
2. `MGET authz:ver:{orgId}, user:ver:{userId?}, sess:revoked:{tokenHash}` (userId known from a previous cache entry keyed by tokenHash; first request skips). Revoked marker → 401.
3. Look up `bctx:v1:{tokenHash}:{orgId}:{authzVer}:{userVer}` (TTL 60 s, never beyond `CompiledPermissionSet.nextExpiry`).
4. Miss → `POST core-api /internal/v1/authz/resolve { cookieHeader, organizationId }` (Service JWT, 500 ms timeout, breaker). core validates the session with Better Auth, checks org + ACTIVE membership, returns the compiled permission set and versions. Cache it.
5. Apply the same decision rules as core: org not found → 404, not a member → 403 `NOT_A_MEMBER`, org SUSPENDED → 403 unless `@AllowSuspendedOrg()`; then `@RequirePermissions` evaluated by the shared pure resolver (published in `@nexuscore/service-kit` `authz-evaluator`, unit-tested once) against the compiled set → explicit deny precedence, default deny. Resource-scoped checks are not needed in billing (all billing permissions are org-wide).
6. Platform admin routes (`/api/v1/admin/billing/*`): resolve without `organizationId`; require `platformRole` per §3.2.
7. core-api unreachable and no cached principal → 503 `DEPENDENCY_UNAVAILABLE` (fail closed). Denials on `billing.manage` are reported via `audit.record_requested` with outcome `denied`.

The compiled set never leaves the server side; the browser only receives `permissions` from core's `/context` for UI gating.
