# NexusCore — API Contracts

Status: **Draft for review (Phase 1)** · Owner: System Architect · Shared file: changes need Architect + Orchestrator approval.

Zod schemas and TS types for every request/response below live in `@nexuscore/contracts` (`packages/contracts/src`). Backend DTOs are generated from them with `nestjs-zod`; Swagger/OpenAPI is generated from the DTOs at `/api/docs` (non-production) and exported to `apps/api/openapi.json` in CI.

---

## 1. Conventions

| Topic | Rule |
|---|---|
| Base path | `/api/v1` (REST). Better Auth handler: `/api/auth/*` (not versioned, owned by Better Auth) |
| Tenant context | **Path-based**: `/api/v1/orgs/:orgId/...` (ADR-0003). No `X-Organization-Id` header is read anywhere. `orgId` is the organization UUID (never slug) |
| Scopes of routes | Public: `/api/v1/public/*`, `/api/v1/webhooks/*`, `/health/*` · User: `/api/v1/me/*`, `/api/v1/invitations/*` · Tenant: `/api/v1/orgs/:orgId/*` · Module: `/api/v1/orgs/:orgId/m/:moduleKey/*` · Platform admin: `/api/v1/admin/*` |
| Auth | Better Auth session cookie (`HttpOnly; Secure; SameSite=Lax`). No bearer tokens in MVP |
| Format | JSON, `Content-Type: application/json; charset=utf-8`. Field names camelCase. Timestamps ISO-8601 UTC strings. IDs UUID strings |
| Money | `{ amountMinor: number, currency: "USD" }` — integer minor units, ISO-4217 upper-case. Server rejects values outside `Number.MAX_SAFE_INTEGER` |
| Enums | Lower-case snake in JSON (`past_due`, `billing_manager`), mapped from Prisma upper-case enums by the contracts mappers |
| Methods | GET read · POST create/command · PATCH partial update · PUT full replace (sets, e.g. role permissions) · DELETE remove. Commands that are not CRUD use `POST /resource/:id/<verb>` (e.g. `/subscription/cancel`) |
| Status codes | 200 OK · 201 Created (with body) · 202 Accepted (async) · 204 No Content · 400 validation · 401 unauthenticated · 403 forbidden/entitlement · 404 not found (also used for resources in other tenants) · 409 conflict/state · 412 precondition (version) · 422 business rule · 429 rate limited · 500/502/503 |
| Cross-tenant | A resource id that exists in another org returns **404**, never 403 (no existence oracle) |
| Concurrency | Mutable aggregates that matter (subscription, role, settings) return `version`; PATCH may send `If-Match: "<version>"` → 412 on mismatch |
| Request id | Client may send `X-Request-Id` (UUID); server always returns `X-Request-Id` |
| Idempotency | `Idempotency-Key` header (UUID, ≤ 255 chars) **required** on endpoints marked **[Idem]**; optional on other POSTs. See §5 |
| Versioning | Breaking change → `/api/v2` for the affected routes; additive changes allowed within v1 |
| Rate limits | Headers `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`; 429 with `Retry-After` |

## 2. Success envelope

```jsonc
// single resource
{ "data": { "id": "…", "name": "…" } }

// list
{
  "data": [ { … } ],
  "meta": { "pagination": { /* PagePagination | CursorPagination */ } }
}
```
204 responses have no body. Async commands return 202 `{ "data": { "status": "accepted", "jobId"?: "…" } }`.

## 3. Error envelope

```jsonc
{
  "error": {
    "code": "PERMISSION_DENIED",          // stable machine code (ErrorCode)
    "message": "You do not have permission to perform this action.",
    "details": [                           // optional
      { "field": "email", "code": "invalid_string", "message": "Invalid email" }
    ],
    "meta": { "permission": "members.update" },   // optional, safe context only
    "requestId": "0193…"
  }
}
```

| HTTP | `code` | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | Zod validation error (`details[]` per field) |
| 400 | `BAD_REQUEST` | Malformed JSON, bad header |
| 401 | `UNAUTHENTICATED` | No/expired session |
| 403 | `PERMISSION_DENIED` | Authorization denied (`meta.permission`) |
| 403 | `NOT_A_MEMBER` | No active membership in `:orgId` (returned as 404 `ORGANIZATION_NOT_FOUND` when org is unknown) |
| 403 | `ORGANIZATION_SUSPENDED` | Org suspended by platform |
| 403 | `ENTITLEMENT_REQUIRED` | Feature not in plan (`meta.feature`) |
| 403 | `LIMIT_EXCEEDED` | Limit reached (`meta.feature`, `meta.limit`, `meta.current`) |
| 403 | `SUBSCRIPTION_INACTIVE` | Write blocked because subscription is suspended/ended |
| 403 | `MODULE_NOT_ACTIVE` | Module route but module not installed/active |
| 403 | `PLATFORM_ROLE_REQUIRED` | `/admin/*` without platform role |
| 403 | `EMAIL_NOT_VERIFIED` | Action requires verified email |
| 404 | `NOT_FOUND`, `ORGANIZATION_NOT_FOUND` | Missing or other-tenant resource |
| 409 | `CONFLICT` | Unique violation (e.g. slug taken, already a member) |
| 409 | `INVALID_STATE_TRANSITION` | e.g. cancelling an expired subscription (`meta.from`, `meta.to`) |
| 409 | `IDEMPOTENCY_KEY_REUSED` | Same key, different request body |
| 409 | `IDEMPOTENCY_IN_PROGRESS` | Same key still being processed |
| 410 | `INVITATION_EXPIRED` | Expired/revoked/used invitation |
| 412 | `VERSION_MISMATCH` | `If-Match` failed |
| 422 | `BUSINESS_RULE_VIOLATION` | e.g. removing last owner, downgrade over limits (`meta.rule`) |
| 422 | `PRIVILEGE_ESCALATION` | Granting a permission the actor does not hold |
| 429 | `RATE_LIMITED` | Throttled |
| 502 | `PAYMENT_PROVIDER_ERROR` | Provider failure/timeouts (safe message) |
| 500 | `INTERNAL_ERROR` | Unhandled; message generic |

## 4. Pagination, filtering, sorting

Two styles, fixed per endpoint (documented below as **[page]** or **[cursor]**):

**[page]** — management tables (members, roles, invoices, admin lists):
`?page=1&pageSize=20` (pageSize 1–100, default 20) →
`meta.pagination = { "type": "page", "page": 1, "pageSize": 20, "totalItems": 134, "totalPages": 7 }`

**[cursor]** — high-volume/append-only streams (audit logs, notifications, usage records, webhook events):
`?limit=50&cursor=<opaque>` (limit 1–100, default 50) →
`meta.pagination = { "type": "cursor", "limit": 50, "nextCursor": "eyJ…" | null }`
Cursor = base64url of `{ createdAt, id }` (keyset on `(created_at DESC, id DESC)`).

Sorting: `?sort=createdAt` / `?sort=-createdAt` (allow-listed fields per endpoint). Filtering: explicit named query params (`status=active`, `q=search`, `from=`, `to=` ISO dates). Unknown params → 400.

## 5. Idempotency

* **[Idem]** endpoints require `Idempotency-Key`. Stored in `idempotency_keys` with scope `<userId>:<orgId|->`, request hash = SHA-256 of method+path+canonical body.
* First request locks the key (`locked_until` = now + 60 s), executes, stores status + body (24 h TTL).
* Replay with same hash → stored response, header `Idempotent-Replayed: true`. Different hash → 409 `IDEMPOTENCY_KEY_REUSED`. Concurrent in-flight → 409 `IDEMPOTENCY_IN_PROGRESS`.
* Webhooks use provider event ids, not this header (BILLING.md §5).

## 6. Endpoint catalog

Legend: **Perm** = required permission (`—` = authenticated user only; `public` = no session). **Ent** = required entitlement / limit check. Request/response type names refer to `@nexuscore/contracts`. All `/orgs/:orgId` routes also pass `TenantContextGuard` (active membership, org not suspended unless noted).

### 6.1 Health & public

| Method | Path | Perm | Request | Response |
|---|---|---|---|---|
| GET | `/health/live` | public | — | `{ status: "ok" }` |
| GET | `/health/ready` | public | — | `{ status, checks: { db, redis } }` |
| GET | `/api/v1/public/plans` | public | `?currency=` | `{ data: PublicPlan[] }` — plan + active prices + entitlement summary |
| GET | `/api/v1/public/invitations/:token` | public | — | `{ data: InvitationPreview }` (org name, inviter name, email masked, expiresAt) or 410 |

### 6.2 Auth (Better Auth, `/api/auth/*`) — AuthModule

Provided by Better Auth (not re-implemented): `POST /sign-up/email`, `POST /sign-in/email`, `POST /sign-out`, `GET /get-session`, `POST /send-verification-email`, `GET /verify-email`, `POST /request-password-reset`, `POST /reset-password`, `POST /change-password`, `POST /change-email`, `POST /update-user`, `GET /list-sessions`, `POST /revoke-session`, `POST /revoke-other-sessions`, `POST /revoke-sessions`. The frontend uses `better-auth/react` client exclusively for these. Better Auth rate limiting enabled (Redis secondary storage).

### 6.3 Me — UsersModule / SettingsModule / NotificationsModule

| Method | Path | Perm | Request | Response |
|---|---|---|---|---|
| GET | `/api/v1/me` | — | — | `{ data: MeResponse }` = `{ user: UserProfile, platformRole, emailVerified }` |
| PATCH | `/api/v1/me` | — | `UpdateProfileRequest { name?, image? }` | `{ data: UserProfile }` |
| GET | `/api/v1/me/organizations` | — | — | `{ data: MyOrganization[] }` = `{ id, name, slug, logoUrl, status, membershipId, roles: RoleSummary[] }` (ACTIVE memberships only) |
| GET | `/api/v1/me/settings` | — | — | `{ data: Record<UserSettingKey, unknown> }` (defaults merged) |
| PATCH | `/api/v1/me/settings` | — | `Partial<UserSettings>` | `{ data: UserSettings }` |
| GET | `/api/v1/me/notifications` [cursor] | — | `?unread=true&organizationId=` | `{ data: Notification[] }` |
| GET | `/api/v1/me/notifications/unread-count` | — | `?organizationId=` | `{ data: { count } }` |
| POST | `/api/v1/me/notifications/:id/read` | — | — | 204 |
| POST | `/api/v1/me/notifications/read-all` | — | `{ organizationId? }` | 204 |
| GET | `/api/v1/me/notification-preferences` | — | — | `{ data: NotificationPreference[] }` |
| PUT | `/api/v1/me/notification-preferences` | — | `{ preferences: {type, channel, enabled}[] }` | `{ data: NotificationPreference[] }` |

### 6.4 Invitations (invitee side) — InvitationsModule

| Method | Path | Perm | Request | Response |
|---|---|---|---|---|
| POST | `/api/v1/invitations/accept` | — (verified email matching invitation) | `{ token }` | `{ data: { organization: OrganizationSummary, membershipId } }` · 410 `INVITATION_EXPIRED` · 403 `EMAIL_NOT_VERIFIED` · 403 `LIMIT_EXCEEDED` |
| POST | `/api/v1/invitations/decline` | — | `{ token }` | 204 |

### 6.5 Organizations — OrganizationsModule

| Method | Path | Perm | Ent | Request | Response |
|---|---|---|---|---|---|
| POST | `/api/v1/orgs` | — (verified email) | — | `CreateOrganizationRequest { name, slug? }` | 201 `{ data: Organization }` (creator = owner; trial started if default plan has trial) |
| GET | `/api/v1/orgs/:orgId` | `organization.read` | — | — | `{ data: Organization }` |
| GET | `/api/v1/orgs/:orgId/context` | — (member) | — | — | `{ data: OrganizationContext }` = `{ organization, membership, permissions: string[], scopedPermissions: ScopedGrant[], entitlements: EntitlementSnapshot, subscription: SubscriptionSummary\|null, modules: InstalledModuleSummary[], navigation: NavigationItem[] }` |
| PATCH | `/api/v1/orgs/:orgId` | `organization.update` | — | `UpdateOrganizationRequest { name?, slug?, logoUrl? }` | `{ data: Organization }` |
| POST | `/api/v1/orgs/:orgId/transfer-ownership` | `organization.transfer` (owner) | — | `{ membershipId }` | `{ data: Organization }` |
| DELETE | `/api/v1/orgs/:orgId` | `organization.delete` (owner) | — | `{ confirmSlug }` | 202 (soft delete; 422 if live paid subscription / open invoices) |
| POST | `/api/v1/orgs/:orgId/leave` | — (member, not last owner) | — | — | 204 |

### 6.6 Members — MembershipsModule

| Method | Path | Perm | Ent | Request | Response |
|---|---|---|---|---|---|
| GET | `/api/v1/orgs/:orgId/members` [page] | `members.read` | — | `?q=&status=&roleId=&sort=` | `{ data: Member[] }` = `{ id, user: {id,name,email,image}, status, joinedAt, roles: MemberRoleAssignment[] }` |
| GET | `/api/v1/orgs/:orgId/members/:membershipId` | `members.read` | — | — | `{ data: MemberDetail }` (incl. overrides) |
| POST | `/api/v1/orgs/:orgId/members/:membershipId/suspend` | `members.update` | — | `{ reason? }` | `{ data: Member }` |
| POST | `/api/v1/orgs/:orgId/members/:membershipId/reactivate` | `members.update` | `limit.members` | — | `{ data: Member }` |
| DELETE | `/api/v1/orgs/:orgId/members/:membershipId` | `members.delete` | — | — | 204 (status REMOVED; 422 last owner) |
| GET | `/api/v1/orgs/:orgId/members/:membershipId/effective-permissions` | `roles.read` | — | — | `{ data: EffectivePermissions }` (explain view: grants, denies, sources) |

### 6.7 Invitations (admin side) — InvitationsModule

| Method | Path | Perm | Ent | Request | Response |
|---|---|---|---|---|---|
| GET | `/api/v1/orgs/:orgId/invitations` [page] | `members.read` | — | `?status=pending` | `{ data: Invitation[] }` (no token) |
| POST | `/api/v1/orgs/:orgId/invitations` | `members.create` (+ `roles.assign` if roleIds include non-`member`) | `limit.members` | `CreateInvitationRequest { email, roleIds: uuid[], message? }` | 201 `{ data: Invitation }` (raw token only in email) |
| POST | `/api/v1/orgs/:orgId/invitations/:id/resend` | `members.create` | — | — | `{ data: Invitation }` (rotates token, extends expiry) |
| DELETE | `/api/v1/orgs/:orgId/invitations/:id` | `members.create` | — | — | 204 (REVOKED) |

### 6.8 Roles & permissions — RolesModule / PermissionsModule

| Method | Path | Perm | Ent | Request | Response |
|---|---|---|---|---|---|
| GET | `/api/v1/orgs/:orgId/permissions` | `roles.read` | — | — | `{ data: PermissionDefinition[] }` (core + active modules, grouped by `group`) |
| GET | `/api/v1/orgs/:orgId/roles` [page] | `roles.read` | — | `?type=system\|custom` | `{ data: Role[] }` = `{ id, key, name, description, isSystem, permissionKeys, memberCount }` |
| GET | `/api/v1/orgs/:orgId/roles/:roleId` | `roles.read` | — | — | `{ data: Role }` |
| POST | `/api/v1/orgs/:orgId/roles` | `roles.manage` | `flag.custom_roles` | `CreateRoleRequest { key, name, description?, permissionKeys[] }` | 201 `{ data: Role }` (422 `PRIVILEGE_ESCALATION`) |
| PATCH | `/api/v1/orgs/:orgId/roles/:roleId` | `roles.manage` | `flag.custom_roles` | `{ name?, description? }` | `{ data: Role }` (409 for system roles) |
| PUT | `/api/v1/orgs/:orgId/roles/:roleId/permissions` | `roles.manage` | `flag.custom_roles` | `{ permissionKeys[] }` | `{ data: Role }` |
| DELETE | `/api/v1/orgs/:orgId/roles/:roleId` | `roles.manage` | — | `?reassignToRoleId=` | 204 (assignments removed or reassigned in tx) |
| GET | `/api/v1/orgs/:orgId/members/:membershipId/roles` | `roles.read` | — | — | `{ data: MemberRoleAssignment[] }` |
| POST | `/api/v1/orgs/:orgId/members/:membershipId/roles` | `roles.assign` | — | `AssignRoleRequest { roleId, scope?: { type, id } }` | 201 `{ data: MemberRoleAssignment }` (owner role: owners only) |
| DELETE | `/api/v1/orgs/:orgId/members/:membershipId/roles/:assignmentId` | `roles.assign` | — | — | 204 (422 last owner) |
| GET | `/api/v1/orgs/:orgId/members/:membershipId/overrides` | `roles.read` | — | — | `{ data: PermissionOverride[] }` |
| PUT | `/api/v1/orgs/:orgId/members/:membershipId/overrides` | `roles.assign` | — | `UpsertOverrideRequest { permissionKey, effect: "allow"\|"deny", scope?, reason?, expiresAt? }` | `{ data: PermissionOverride }` (422 on owner memberships) |
| DELETE | `/api/v1/orgs/:orgId/members/:membershipId/overrides/:overrideId` | `roles.assign` | — | — | 204 |

### 6.9 Subscription & plans — SubscriptionsModule / BillingModule

| Method | Path | Perm | Request | Response |
|---|---|---|---|---|
| GET | `/api/v1/orgs/:orgId/plans` | `billing.read` | `?currency=` | `{ data: PlanWithPrices[] }` (public + plans visible to org) |
| GET | `/api/v1/orgs/:orgId/subscription` | `billing.read` | — | `{ data: Subscription \| null }` = `{ id, status, plan, price, currentPeriodStart/End, trialEndsAt, cancelAtPeriodEnd, scheduledChange, version }` |
| POST | `/api/v1/orgs/:orgId/subscription/checkout` [Idem] | `billing.manage` | `CheckoutRequest { planPriceId, provider: "stripe"\|"chapa"\|"arifpay", successUrl?, cancelUrl? }` (urls must be on APP_URL) | `{ data: CheckoutResponse { paymentId, invoiceId, checkoutUrl, expiresAt } }` · free plan → `{ data: { subscription } }` |
| POST | `/api/v1/orgs/:orgId/subscription/trial` | `billing.manage` | `{ planPriceId }` | 201 `{ data: Subscription }` (once per org) |
| POST | `/api/v1/orgs/:orgId/subscription/change-plan` [Idem] | `billing.manage` | `{ planPriceId, provider? }` | `{ data: { subscription, invoice?, checkoutUrl? } }` (upgrade: proration invoice; downgrade: scheduled; 422 `BUSINESS_RULE_VIOLATION` if over limits) |
| POST | `/api/v1/orgs/:orgId/subscription/cancel` | `billing.manage` | `{ atPeriodEnd: boolean, reason? }` | `{ data: Subscription }` |
| POST | `/api/v1/orgs/:orgId/subscription/resume` | `billing.manage` | — | `{ data: Subscription }` (clears `cancelAtPeriodEnd`) |
| GET | `/api/v1/orgs/:orgId/subscription/history` [page] | `billing.read` | — | `{ data: SubscriptionEvent[] }` |
| GET | `/api/v1/orgs/:orgId/billing/profile` | `billing.read` | — | `{ data: BillingProfile }` |
| PUT | `/api/v1/orgs/:orgId/billing/profile` | `billing.manage` | `BillingProfileInput` | `{ data: BillingProfile }` |

### 6.10 Payments & payment methods — PaymentsModule

| Method | Path | Perm | Request | Response |
|---|---|---|---|---|
| GET | `/api/v1/orgs/:orgId/payments` [page] | `billing.read` | `?status=&invoiceId=` | `{ data: Payment[] }` |
| GET | `/api/v1/orgs/:orgId/payments/:paymentId` | `billing.read` | — | `{ data: Payment }` |
| POST | `/api/v1/orgs/:orgId/payments/:paymentId/verify` | `billing.read` | — | `{ data: Payment }` (server-to-server verify; used by the return page — redirect params ignored) |
| GET | `/api/v1/orgs/:orgId/payment-methods` | `billing.read` | — | `{ data: PaymentMethod[] }` |
| POST | `/api/v1/orgs/:orgId/payment-methods/setup` [Idem] | `billing.manage` | `{ provider: "stripe" }` | `{ data: { setupUrl \| clientSecret } }` |
| POST | `/api/v1/orgs/:orgId/payment-methods/:id/default` | `billing.manage` | — | `{ data: PaymentMethod }` |
| DELETE | `/api/v1/orgs/:orgId/payment-methods/:id` | `billing.manage` | — | 204 |
| POST | `/api/v1/webhooks/:provider` | public (signature) | raw provider body | 200 `{ received: true }` (always 200 after durable insert; 400 invalid signature) |

### 6.11 Invoices — InvoicesModule

| Method | Path | Perm | Request | Response |
|---|---|---|---|---|
| GET | `/api/v1/orgs/:orgId/invoices` [page] | `billing.read` | `?status=&from=&to=` | `{ data: InvoiceSummary[] }` |
| GET | `/api/v1/orgs/:orgId/invoices/:invoiceId` | `billing.read` | — | `{ data: Invoice }` (with items, payments) |
| GET | `/api/v1/orgs/:orgId/invoices/:invoiceId/pdf` | `billing.read` | — | 302 to short-lived signed URL (202 if still rendering) |
| POST | `/api/v1/orgs/:orgId/invoices/:invoiceId/pay` [Idem] | `billing.manage` | `{ provider }` | `{ data: CheckoutResponse }` |

### 6.12 Entitlements & usage — EntitlementsModule / UsageModule

| Method | Path | Perm | Request | Response |
|---|---|---|---|---|
| GET | `/api/v1/orgs/:orgId/entitlements` | — (member) | — | `{ data: EntitlementSnapshot }` = `{ planKey, source, features: Record<featureKey, { type, enabled, limit: number\|null, used?: number }> }` |
| GET | `/api/v1/orgs/:orgId/usage` | `billing.read` | `?featureKey=&periodStart=` | `{ data: UsageSummary[] }` |
| GET | `/api/v1/orgs/:orgId/usage/records` [cursor] | `billing.read` | `?featureKey=` | `{ data: UsageRecord[] }` |

Usage *recording* is internal (`UsageService.record()`), not a public endpoint.

### 6.13 Audit logs — AuditLogsModule

| Method | Path | Perm | Ent | Request | Response |
|---|---|---|---|---|---|
| GET | `/api/v1/orgs/:orgId/audit-logs` [cursor] | `audit.read` | — | `?action=&actorUserId=&resourceType=&resourceId=&outcome=&from=&to=` | `{ data: AuditLogEntry[] }` |
| GET | `/api/v1/orgs/:orgId/audit-logs/:id` | `audit.read` | — | — | `{ data: AuditLogEntry }` |
| POST | `/api/v1/orgs/:orgId/audit-logs/export` | `audit.read` | `flag.audit_export` | same filters | 202 `{ data: { jobId } }` → notification with download link |

### 6.14 Settings — SettingsModule

| Method | Path | Perm | Request | Response |
|---|---|---|---|---|
| GET | `/api/v1/orgs/:orgId/settings` | `settings.read` | — | `{ data: OrganizationSettings }` (registry defaults merged) |
| PATCH | `/api/v1/orgs/:orgId/settings` | `settings.manage` | `Partial<OrganizationSettings>` (keys validated by registry) | `{ data: OrganizationSettings }` |

### 6.15 Modules — ModulesRegistryModule / ModuleInstallationsModule

| Method | Path | Perm | Ent | Request | Response |
|---|---|---|---|---|---|
| GET | `/api/v1/orgs/:orgId/modules/catalog` | `modules.read` | — | — | `{ data: CatalogModule[] }` = manifest summary + `installable: boolean` + `blockedReasons[]` (missing features, deps) |
| GET | `/api/v1/orgs/:orgId/modules` | `modules.read` | — | — | `{ data: ModuleInstallation[] }` |
| GET | `/api/v1/orgs/:orgId/modules/:moduleKey` | `modules.read` | — | — | `{ data: ModuleInstallationDetail }` |
| POST | `/api/v1/orgs/:orgId/modules/:moduleKey/install` [Idem] | `modules.install` | manifest `requiredFeatures` + `module.<key>` + `limit.installed_modules` | `{ version?, configuration? }` | 201 `{ data: ModuleInstallation }` |
| POST | `/api/v1/orgs/:orgId/modules/:moduleKey/activate` | `modules.manage` | requiredFeatures | — | `{ data: ModuleInstallation }` |
| POST | `/api/v1/orgs/:orgId/modules/:moduleKey/deactivate` | `modules.manage` | — | — | `{ data: ModuleInstallation }` (409 if an active dependent exists) |
| DELETE | `/api/v1/orgs/:orgId/modules/:moduleKey` | `modules.install` | — | `{ confirm: true }` | 202 (UNINSTALLING → UNINSTALLED) |
| GET | `/api/v1/orgs/:orgId/modules/:moduleKey/configuration` | `modules.read` | — | — | `{ data: { values, schema } }` |
| PUT | `/api/v1/orgs/:orgId/modules/:moduleKey/configuration` | `modules.manage` | — | `{ values }` (JSON Schema validated) | `{ data: { values } }` |
| * | `/api/v1/orgs/:orgId/m/:moduleKey/*` | per module route | per module | module contracts | module contracts (see PLUGIN-ARCHITECTURE §8) |

### 6.16 Platform admin — AdminModule (`/api/v1/admin/*`)

`PLATFORM_SUPPORT` = read endpoints only; `PLATFORM_ADMIN` = all. Every call audited with `actor_type=PLATFORM_ADMIN`, `organization_id` set when acting on an org.

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/admin/organizations` [page] | support | list/search orgs (`?q=&status=`) with plan & member count |
| GET | `/admin/organizations/:orgId` | support | detail: subscription, usage, installs (no tenant business data) |
| POST | `/admin/organizations/:orgId/suspend` · `/reactivate` | admin | platform suspension `{ reason }` |
| PUT | `/admin/organizations/:orgId/entitlement-overrides` | admin | `{ featureKey, enabled, limitValue?, reason, expiresAt? }` |
| DELETE | `/admin/organizations/:orgId/entitlement-overrides/:featureKey` | admin | remove override |
| GET | `/admin/users` [page] · `/admin/users/:userId` | support | users + memberships |
| POST | `/admin/users/:userId/disable` · `/enable` | admin | disable revokes all sessions |
| PATCH | `/admin/users/:userId/platform-role` | admin | `{ platformRole }` (cannot demote self) |
| GET/POST | `/admin/plans` | support/admin | list / create plan |
| PATCH | `/admin/plans/:planId` | admin | update plan metadata, visibility |
| PUT | `/admin/plans/:planId/entitlements` | admin | replace entitlements `{ featureKey, enabled, limitValue }[]` |
| POST | `/admin/plans/:planId/prices` | admin | add price (new immutable row) |
| POST | `/admin/plan-prices/:priceId/deactivate` | admin | deactivate price |
| GET | `/admin/features` | support | feature catalog |
| GET | `/admin/subscriptions` [page] | support | filter by status/plan |
| POST | `/admin/subscriptions/:id/transition` | admin | manual transition `{ to, reason }` (state machine enforced) |
| GET | `/admin/payments` [page] · `/admin/payments/:id` | support | payments across tenants |
| POST | `/admin/payments/:id/refund` [Idem] | admin | `{ amountMinor?, reason }` |
| POST | `/admin/payments/:id/reconcile` | admin | force verify with provider |
| POST | `/admin/invoices/:id/record-manual-payment` [Idem] | admin | `{ amountMinor, reference, paidAt }` (provider MANUAL) |
| POST | `/admin/invoices/:id/void` · `/mark-uncollectible` | admin | invoice corrections |
| GET | `/admin/webhook-events` [cursor] · POST `/admin/webhook-events/:id/retry` | support/admin | webhook inspection/replay |
| GET | `/admin/modules` · `/admin/modules/:moduleKey` | support | registry |
| POST | `/admin/modules/sync` | admin | re-sync registry from bundled manifests |
| PATCH | `/admin/modules/:moduleKey` | admin | `{ status: active\|deprecated\|disabled }` |
| GET/PATCH | `/admin/settings` | support/admin | platform settings |
| GET | `/admin/audit-logs` [cursor] | support | platform-wide audit (`?organizationId=`) |
| GET | `/admin/system/queues` | support | BullMQ queue stats |

## 7. Shared TypeScript contracts (index)

Defined in `packages/contracts/src` (types/constants/Zod only):

| File | Contents |
|---|---|
| `api/envelope.ts` | `ApiResponse<T>`, `ApiListResponse<T>`, `ApiErrorBody`, `ErrorCode` |
| `api/pagination.ts` | `PagePaginationQuery`, `CursorPaginationQuery`, `PagePagination`, `CursorPagination` |
| `auth/permissions.ts` | `CORE_PERMISSIONS`, `PermissionKey`, `SYSTEM_ROLES`, `SYSTEM_ROLE_GRANTS` |
| `auth/context.ts` | `AuthorizationScope`, `EffectivePermissions`, `OrganizationContext` |
| `billing/subscription.ts` | `SubscriptionStatus`, `SUBSCRIPTION_TRANSITIONS`, `canTransition` type helpers |
| `billing/payment-provider.ts` | `PaymentProvider` and its input/output types, `NormalizedWebhookEvent` |
| `billing/money.ts` | `Money`, `CurrencyCode` |
| `billing/features.ts` | `CORE_FEATURES`, `FeatureKey`, `EntitlementSnapshot` |
| `modules/manifest.ts` | `ModuleManifest`, `NavigationItem`, `ModulePermissionDefinition` |
| `events/index.ts` | domain event names and payload types |
