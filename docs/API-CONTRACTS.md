# NexusCore — API Contracts

Status: **Revision 2 — three services (2026-12-07)** · Owner: System Architect · Shared file: changes need Architect + Orchestrator approval.

Zod schemas and TS types for every request/response below live in `@nexuscore/contracts` (`packages/contracts/src`). Backend DTOs are generated from them with `nestjs-zod`; Swagger/OpenAPI is generated from the DTOs per service at `/api/docs` (non-production) and exported to `apps/core-api/openapi.json` and `apps/billing-service/openapi.json` in CI; internal APIs get separate `openapi.internal.json` files.

---

## 1. Conventions

| Topic | Rule |
|---|---|
| Base path | `/api/v1` (REST). Better Auth handler: `/api/auth/*` (core-api). Internal service APIs: `/internal/v1/*` on private ports only (§8) |
| Service routing | **billing-service** serves `/api/v1/orgs/:orgId/billing/**`, `/api/v1/public/plans`, `/api/v1/admin/billing/**`, `/api/v1/webhooks/**`; **core-api** serves everything else (ARCHITECTURE §6.1). Same envelope, errors, pagination and auth semantics in both |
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
| 403 | `TWO_FACTOR_REQUIRED` | Platform role on `/admin/*`, or member of an org with `security.require_2fa`, without 2FA (`meta.reason`: `platform_role` \| `organization`) |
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
| 503 | `DEPENDENCY_UNAVAILABLE` | Another NexusCore service is unreachable and the operation fails closed (e.g. limit-gated create while billing is down; any billing route while core-api is down) (`meta.dependency`) |
| 401 | `SERVICE_UNAUTHORIZED` | Internal APIs only: missing/invalid service token or scope |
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
| GET | `/api/v1/public/plans` **(billing)** | public | `?currency=` | `{ data: PublicPlan[] }` — plan + active prices + entitlement summary |
| GET | `/api/v1/public/invitations/:token` | public | — | `{ data: InvitationPreview }` (org name, inviter name, email masked, expiresAt) or 410 |

### 6.2 Auth (Better Auth, `/api/auth/*`) — AuthModule

Provided by Better Auth (not re-implemented): `POST /sign-up/email`, `POST /sign-in/email`, `POST /sign-out`, `GET /get-session`, `POST /send-verification-email`, `GET /verify-email`, `POST /request-password-reset`, `POST /reset-password`, `POST /change-password`, `POST /change-email`, `POST /update-user`, `GET /list-sessions`, `POST /revoke-session`, `POST /revoke-other-sessions`, `POST /revoke-sessions`. The frontend uses `better-auth/react` client exclusively for these. Better Auth rate limiting enabled (Redis secondary storage).

These endpoints respond in Better Auth's own format (`{ code, message }`), not the `/api/v1` envelope. Codes the UI must handle: `EMAIL_NOT_VERIFIED` (403, sign-in before verification), `ACCOUNT_DISABLED` (403, sign-in of a platform-disabled user — NexusCore hook), `INVALID_EMAIL_OR_PASSWORD` (401), `PASSWORD_COMPROMISED` (400, sign-up/change/reset), 429 when rate limited. Two-factor (P11-4): sign-in of a 2FA account answers `200 { twoFactorRedirect: true, twoFactorMethods }` without a session; `POST /api/auth/two-factor/{enable,verify-totp,verify-backup-code,generate-backup-codes,disable}` (`INVALID_CODE` 401, `INVALID_BACKUP_CODE` 401, `TWO_FACTOR_CODE_REQUIRED` 400 on disable without `code`, `TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE` 400). `GET /api/v1/me` includes `twoFactorEnabled`. Session cookie: `better-auth.session_token` (`__Secure-better-auth.session_token` when secure cookies are on). Verification and reset links point at `BETTER_AUTH_URL` (the web origin) `/api/auth/verify-email?token=…&callbackURL=…` and `/api/auth/reset-password/{token}?callbackURL=…`.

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
| GET | `/api/v1/orgs/:orgId/context` | — (member) | — | — | `{ data: OrganizationContext }` (entitlements/subscription from core's billing snapshot cache; `entitlementsDegraded` when last-known-good served) = `{ organization, membership, permissions: string[], scopedPermissions: ScopedGrant[], entitlements: EntitlementSnapshot, subscription: SubscriptionSummary\|null, modules: InstalledModuleSummary[], navigation: NavigationItem[] }` — Phase 4: `entitlements`/`subscription` are `null` and `modules`/`navigation` empty until P5-3/P8 |
| PATCH | `/api/v1/orgs/:orgId` | `organization.update` | — | `UpdateOrganizationRequest { name?, slug?, logoUrl? }` | `{ data: Organization }` |
| POST | `/api/v1/orgs/:orgId/transfer-ownership` | `organization.transfer` (owner) | — | `{ membershipId }` | `{ data: Organization }` |
| DELETE | `/api/v1/orgs/:orgId` | `organization.delete` (owner) | — | `{ confirmSlug }` | 202 (soft delete; 422 if billing reports not eligible — live paid subscription / open invoices; 503 `DEPENDENCY_UNAVAILABLE` if billing unreachable) |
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

### 6.9 Subscription & plans — billing-service (SubscriptionsModule / BillingModule / AccountsModule)

All routes in §6.9–§6.12 are served by **billing-service**; authentication and permission resolution via core-api `POST /internal/v1/authz/resolve` (AUTHORIZATION §10).

| Method | Path | Perm | Request | Response |
|---|---|---|---|---|
| GET | `/api/v1/orgs/:orgId/billing/plans` | `billing.read` | `?currency=` | `{ data: PlanWithPrices[] }` (public + plans visible to org) |
| GET | `/api/v1/orgs/:orgId/billing/subscription` | `billing.read` | — | `{ data: Subscription \| null }` = `{ id, status, plan, price, currentPeriodStart/End, trialEndsAt, cancelAtPeriodEnd, scheduledChange, version }` |
| POST | `/api/v1/orgs/:orgId/billing/subscription/checkout` [Idem] | `billing.manage` | `CheckoutRequest { planPriceId, provider: "stripe"\|"chapa"\|"arifpay", successUrl?, cancelUrl? }` (urls must be on APP_URL) | `{ data: CheckoutResponse { paymentId, invoiceId, checkoutUrl, expiresAt } }` · free plan → `{ data: { subscription } }` |
| POST | `/api/v1/orgs/:orgId/billing/subscription/trial` | `billing.manage` | `{ planPriceId }` | 201 `{ data: Subscription }` (once per org) |
| POST | `/api/v1/orgs/:orgId/billing/subscription/change-plan` [Idem] | `billing.manage` | `{ planPriceId, provider? }` | `{ data: { subscription, invoice?, checkoutUrl? } }` (upgrade: proration invoice; downgrade: scheduled; 422 `BUSINESS_RULE_VIOLATION` if over limits) |
| POST | `/api/v1/orgs/:orgId/billing/subscription/cancel` | `billing.manage` | `{ atPeriodEnd: boolean, reason? }` | `{ data: Subscription }` |
| POST | `/api/v1/orgs/:orgId/billing/subscription/resume` | `billing.manage` | — | `{ data: Subscription }` (clears `cancelAtPeriodEnd`) |
| GET | `/api/v1/orgs/:orgId/billing/subscription/history` [page] | `billing.read` | — | `{ data: SubscriptionEvent[] }` |
| GET | `/api/v1/orgs/:orgId/billing/profile` | `billing.read` | — | `{ data: BillingProfile }` |
| PUT | `/api/v1/orgs/:orgId/billing/profile` | `billing.manage` | `BillingProfileInput` | `{ data: BillingProfile }` |

### 6.10 Payments & payment methods — billing-service PaymentsModule

| Method | Path | Perm | Request | Response |
|---|---|---|---|---|
| GET | `/api/v1/orgs/:orgId/billing/payments` [page] | `billing.read` | `?status=&invoiceId=` | `{ data: Payment[] }` |
| GET | `/api/v1/orgs/:orgId/billing/payments/:paymentId` | `billing.read` | — | `{ data: Payment }` |
| POST | `/api/v1/orgs/:orgId/billing/payments/:paymentId/verify` | `billing.read` | — | `{ data: Payment }` (server-to-server verify; used by the return page — redirect params ignored) |
| GET | `/api/v1/orgs/:orgId/billing/payment-methods` | `billing.read` | — | `{ data: PaymentMethod[] }` |
| POST | `/api/v1/orgs/:orgId/billing/payment-methods/setup` [Idem] | `billing.manage` | `{ provider: "stripe" }` | `{ data: { setupUrl \| clientSecret } }` |
| POST | `/api/v1/orgs/:orgId/billing/payment-methods/:id/default` | `billing.manage` | — | `{ data: PaymentMethod }` |
| DELETE | `/api/v1/orgs/:orgId/billing/payment-methods/:id` | `billing.manage` | — | 204 |
| POST | `/api/v1/webhooks/:provider` | public (signature) | raw provider body | 200 `{ received: true }` (always 200 after durable insert; 400 invalid signature) |

### 6.11 Invoices — billing-service InvoicesModule

| Method | Path | Perm | Request | Response |
|---|---|---|---|---|
| GET | `/api/v1/orgs/:orgId/billing/invoices` [page] | `billing.read` | `?status=&from=&to=` | `{ data: InvoiceSummary[] }` |
| GET | `/api/v1/orgs/:orgId/billing/invoices/:invoiceId` | `billing.read` | — | `{ data: Invoice }` (with items, payments) |
| GET | `/api/v1/orgs/:orgId/billing/invoices/:invoiceId/pdf` | `billing.read` | — | 302 to short-lived signed URL (202 if still rendering) |
| POST | `/api/v1/orgs/:orgId/billing/invoices/:invoiceId/pay` [Idem] | `billing.manage` | `{ provider }` | `{ data: CheckoutResponse }` |

### 6.12 Entitlements & usage — billing-service EntitlementsModule / UsageModule

| Method | Path | Perm | Request | Response |
|---|---|---|---|---|
| GET | `/api/v1/orgs/:orgId/billing/entitlements` | — (member) | — | `{ data: EntitlementSnapshot }` = `{ planKey, source, features: Record<featureKey, { type, enabled, limit: number\|null, used?: number }> }` |
| GET | `/api/v1/orgs/:orgId/billing/usage` | `billing.read` | `?featureKey=&periodStart=` | `{ data: UsageSummary[] }` |
| GET | `/api/v1/orgs/:orgId/billing/usage/records` [cursor] | `billing.read` | `?featureKey=` | `{ data: UsageRecord[] }` |

Usage *recording* is internal (Redis `UsageMeter` from service-kit + `UsageService`), not a public endpoint. Core features that need entitlements use the snapshot inside `GET /orgs/:orgId/context` (core) or the internal API — the frontend may also call `/billing/entitlements`.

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

### 6.16 Platform admin (`/api/v1/admin/*`)

Core-domain admin routes are served by core-api; **billing admin routes live under `/api/v1/admin/billing/*` and are served by billing-service** (platform role resolved via core internal API). Paths below marked **(B)** are billing-service.

`PLATFORM_SUPPORT` = read endpoints only; `PLATFORM_ADMIN` = all. Every call audited with `actor_type=PLATFORM_ADMIN`, `organization_id` set when acting on an org.

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/admin/organizations` [page] | support | **Implemented (P9-2a).** `?q=&status=active\|suspended\|deleted&sort=createdAt\|-createdAt\|name\|-name&page=&pageSize=` → `AdminOrganizationSummary { id, name, slug, logoUrl, status, memberCount, suspendedAt, suspendedReason, createdAt }`. Plan lives in billing: use `GET /admin/billing/subscriptions?organizationId=` |
| GET | `/admin/organizations/:organizationId` | support | **Implemented.** `AdminOrganizationDetail` = summary + `createdById`, `updatedAt`, installed `modules[]` (no tenant business data); unknown/malformed id → 404 |
| POST | `/admin/organizations/:organizationId/suspend` · `/reactivate` | admin | **Implemented.** suspend `{ reason }` (required, ≤500); reactivate `{}`. → `AdminOrganizationSummary`. 409 `CONFLICT` when already in that state; audit `platform.organization_suspended\|reactivated` (`organization_id` set) + outbox `organization.status_changed`. Path param is `organizationId` (not `orgId`: not a tenant route) |
| PUT | `/admin/billing/organizations/:orgId/entitlement-overrides` **(B)** | admin | `{ featureKey, enabled, limitValue?, reason, expiresAt? }` |
| DELETE | `/admin/billing/organizations/:orgId/entitlement-overrides/:featureKey` **(B)** | admin | remove override |
| GET | `/admin/users` [page] · `/admin/users/:userId` | support | **Implemented.** `?q=` (email/name) `&status=active\|disabled&platformRole=user\|platform_support\|platform_admin&sort=` → `AdminUserSummary { id, name, email, emailVerified, platformRole, disabledAt, createdAt }`; detail adds `memberships[] { organizationId, organizationName, organizationSlug, status }` (never credentials/sessions) |
| POST | `/admin/users/:userId/disable` · `/enable` | admin | disable revokes all sessions → `{ data: AdminUserStatus { id, email, disabledAt, revokedSessions? } }`; 422 `BUSINESS_RULE_VIOLATION` (`meta.rule = self_disable`) when disabling oneself |
| PATCH | `/admin/users/:userId/platform-role` | admin | `{ platformRole }` (cannot demote self) |
| GET/POST | `/admin/billing/plans` **(B)** | support/admin | list / create plan |
| PATCH | `/admin/billing/plans/:planId` **(B)** | admin | update plan metadata, visibility |
| PUT | `/admin/billing/plans/:planId/entitlements` **(B)** | admin | replace entitlements `{ featureKey, enabled, limitValue }[]` |
| POST | `/admin/billing/plans/:planId/prices` **(B)** | admin | add price (new immutable row) |
| POST | `/admin/billing/plan-prices/:priceId/deactivate` **(B)** | admin | deactivate price |
| GET | `/admin/billing/features` **(B)** | support | feature catalog |
| GET | `/admin/billing/subscriptions` [page] **(B)** | support | `?status=&planKey=&organizationId=` → `AdminSubscriptionView` (with `organizationName`) |
| POST | `/admin/billing/subscriptions/:id/transition` **(B)** | admin | manual transition `{ to, reason }` (state machine enforced) |
| GET | `/admin/billing/payments` [page] · `/admin/billing/payments/:id` **(B)** | support | **Implemented (P9-2a).** `?status=&organizationId=&invoiceId=&provider=stripe\|chapa\|arifpay\|manual` → `AdminPaymentView` (`PaymentView` + `organizationId`) |
| GET | `/admin/billing/invoices` [page] · `/admin/billing/invoices/:id` **(B)** | support | **Implemented (P9-2a).** `?status=draft\|open\|paid\|void\|uncollectible&organizationId=&from=&to=` → `AdminInvoiceSummaryView`; detail `AdminInvoiceView` (items + `organizationId`) |
| POST | `/admin/billing/payments/:id/refund` [Idem] **(B)** | admin | `{ amountMinor?, reason }` |
| POST | `/admin/billing/payments/:id/reconcile` **(B)** | admin | force verify with provider |
| POST | `/admin/billing/invoices/:id/record-manual-payment` [Idem] **(B)** | admin | `{ amountMinor, reference, paidAt }` (provider MANUAL) |
| POST | `/admin/billing/invoices/:id/void` **(B)** | admin | implemented: `{ reason? }`, OPEN unpaid only (409 `INVALID_STATE_TRANSITION` otherwise), audited via outbox. `mark-uncollectible` not implemented |
| GET | `/admin/billing/webhook-events` [cursor] · POST `/admin/billing/webhook-events/:id/retry` **(B)** | support/admin | webhook inspection/replay |
| GET | `/admin/modules` · `/admin/modules/:moduleKey` | support | registry |
| POST | `/admin/modules/sync` | admin | re-sync registry from bundled manifests |
| PATCH | `/admin/modules/:moduleKey` | admin | **Implemented (P9-2a).** `{ status: active\|deprecated\|disabled }` → `AdminModuleDetail`; non-active modules leave org catalogs and cannot be installed (existing installs keep running); idempotent; audit `platform.module_status_changed`. `GET /admin/modules` rows carry `platformEnabled` (= status ACTIVE) |
| GET/PATCH | `/admin/settings` | support/admin | platform settings (core) |
| GET/PATCH | `/admin/billing/settings` **(B)** | support/admin | billing settings (grace, suspension, tax, fallback/default plan, seller details) |
| POST | `/admin/billing/accounts/:orgId/ensure` **(B)** | admin | re-run billing provisioning for an org |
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
| `events/index.ts` | `IntegrationEvent` envelope, `EVENT_TYPES`, payload types, `EVENT_QUEUES`, `EVENT_SUBSCRIPTIONS` |
| `internal/service-auth.ts` | `ServiceName`, ports, `INTERNAL_SCOPES`, `INTERNAL_SCOPE_MATRIX`, `ServiceTokenClaims`, timeouts |
| `internal/core-internal.ts` | `ResolvePrincipalRequest/Response`, `CompiledPermissionSet`, org summary, usage gauges, billing contacts |
| `internal/billing-internal.ts` | `EntitlementSnapshotResponse`, `DeletionEligibilityResponse`, `EnsureBillingAccount*` |
| `internal/redis-keys.ts` | cross-service Redis key conventions and TTLs |

## 8. Internal service APIs (`/internal/v1/*`)

Private ports only (core-api `:4100`, billing-service `:4200`); never routed by ingress or Next.js. Every request: `Authorization: Service <JWT>` (ADR-0014), `X-Request-Id`, `traceparent`. Responses use the same envelope (`{ data }` / `{ error }`). Types in `packages/contracts/src/internal/*`.

| Provider | Method & path | Scope | Callers | Request → Response |
|---|---|---|---|---|
| core-api | `POST /internal/v1/authz/resolve` | `authz:resolve` | billing-service | `ResolvePrincipalRequest { cookieHeader, organizationId? }` → `ResolvePrincipalResponse` (user, platformRole, sessionTokenHash, userVersion, org + membership + `CompiledPermissionSet` + authzVersion) |
| core-api | `GET /internal/v1/organizations/:orgId` | `organizations:read` | billing-service, worker | → `InternalOrganizationSummary` |
| core-api | `GET /internal/v1/organizations/:orgId/usage-gauges` | `organizations:read` | billing-service | → `UsageGaugesResponse` (for downgrade validation) |
| core-api | `GET /internal/v1/organizations/:orgId/billing-contacts` | `organizations:read` | billing-service, worker | → `BillingContactsResponse` |
| billing-service | `GET /internal/v1/entitlements/:orgId` | `entitlements:read` | core-api, worker | → `EntitlementSnapshotResponse` (fallback plan snapshot if account not yet provisioned) |
| billing-service | `GET /internal/v1/accounts/:orgId/deletion-eligibility` | `accounts:read` | core-api | → `DeletionEligibilityResponse` |
| billing-service | `POST /internal/v1/accounts/:orgId/ensure` | `accounts:write` | core-api, worker | `EnsureBillingAccountRequest` → `EnsureBillingAccountResponse` (idempotent) |
| billing-service | `POST /internal/v1/usage/consume` | `usage:write` | core-api, worker | `ConsumeUsageRequest { organizationId, meterKey, quantity, idempotencyKey? }` → `ConsumeUsageResponse { used, limit, remaining, applied }` (hard limit → `LIMIT_EXCEEDED`) |

Rules: internal endpoints are read-mostly and idempotent; no end-user business mutations are exposed internally (those go through events). Timeouts and circuit breakers per ADR-0014. Breaking changes require a new path version (`/internal/v2`) and both versions live for one release.
