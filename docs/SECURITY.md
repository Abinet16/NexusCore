# NexusCore — Security Architecture

Status: **Revision 2 — three services (2026-12-07)** · Owner: System Architect · Verifier: QA, Security & DevOps Engineer

Baseline: OWASP ASVS 4.0 Level 2, OWASP API Security Top 10 (2023). Related: [MULTI-TENANCY](./MULTI-TENANCY.md), [AUTHORIZATION](./AUTHORIZATION.md), [BILLING §9](./BILLING.md), [PLUGIN-ARCHITECTURE §10](./PLUGIN-ARCHITECTURE.md).

---

## 1. Assets

| Asset | Sensitivity |
|---|---|
| Tenant business data (module data, members, settings) | High — confidentiality across tenants |
| Credentials, sessions, invitation/reset tokens | Critical |
| Authorization state (roles, overrides, platform roles) | Critical — integrity |
| Subscription, invoice, payment records | High — integrity, auditability |
| Provider secrets (Stripe/Chapa/ArifPay keys, webhook secrets), `BETTER_AUTH_SECRET` | Critical |
| Audit logs | High — integrity (append-only) |

## 2. Trust boundaries & threat model (STRIDE summary)

```mermaid
flowchart LR
  U[Browser - untrusted] -->|TB1 HTTPS| WEB[web Next.js]
  WEB -->|TB2 same-origin rewrite| CORE[core-api]
  WEB -->|TB2| BILL[billing-service]
  PROV[Payment providers - semi-trusted] -->|TB3 webhooks| BILL
  BILL <-->|TB6 internal REST<br/>Service JWT, mTLS-ready| CORE
  CORE -->|TB4 role nexus_core| DBc[(schema core)]
  BILL -->|TB4 role nexus_billing| DBb[(schema billing)]
  CORE & BILL & WRK --> RD[(Redis)]
  WRK[worker] --> DBc & DBb
  WRK -->|TB5 outbound| PROV
  ADM[Platform admin - privileged] -->|TB1| WEB
  MOD[First-party module code - trusted, in-process in core-api] -.-> CORE
```

| Threat | Example | Primary controls |
|---|---|---|
| **S**poofing | Session theft, forged webhook, invitation token guessing, forged internal service call | HttpOnly/Secure/SameSite cookies, Better Auth sessions with DB revocation, webhook signatures + server-side verify, 256-bit hashed single-use invitation tokens, Ed25519 service tokens on private ports |
| **T**ampering | Client sends `organizationId`, price, permission claims; webhook replay | Org from path + membership check, prices only from DB, permissions computed server-side, webhook dedupe by `(provider, event id)`, conditional state updates |
| **R**epudiation | Admin denies changing roles/refunding | Append-only `audit_logs` (DB trigger), `request_id`, actor type, before/after |
| **I**nformation disclosure | Cross-tenant read, verbose errors, secrets in logs | Tenant extension + repository contract, 404 for foreign ids, error filter hides internals, pino redaction, signed short-lived file URLs |
| **D**enial of service | Login brute force, webhook floods, expensive list queries | Redis rate limits (Better Auth + Throttler), body size limits, page/limit caps, query timeouts (`statement_timeout`), queue backpressure |
| **E**levation of privilege | Member grants self `roles.manage`; module escalates; platform admin abuse | Anti-escalation rules (AUTHORIZATION §6), owner protections, module namespace enforcement, platform roles separate from tenant RBAC, all admin actions audited |

## 3. Controls

### 3.1 Authentication & sessions
* Better Auth email/password; password min 10 chars, checked against Have I Been Pwned (k-anonymity range API, `Add-Padding`, 2 s timeout, **fail-open** with a `auth_breached_password_check_unavailable` log metric; `AUTH_BREACHED_PASSWORD_CHECK`, P11-4) on sign-up, change and reset; hashing by Better Auth (scrypt).
* TOTP two-factor (Better Auth `twoFactor`, P11-4): secrets and backup codes encrypted at rest, single-use backup codes, per-challenge attempt budget + account lock-out + `/two-factor/*` rate limit, disable needs password + code, enabling ends other sessions, all events audited. Details: AUTHORIZATION §1.2 "Two-factor".
* Email verification required before creating orgs or accepting invitations.
* Session cookie: `HttpOnly; Secure; SameSite=Lax; Path=/`, 7-day expiry, sliding daily; cookie cache disabled → revocation immediate.
* Sign-in, sign-up, password reset, verification-email: rate-limited per IP and per email (Better Auth rate limiter on Redis); generic responses ("if the account exists…") to avoid enumeration.
* Password change/reset revokes other sessions. Platform-admin user disable deletes all sessions.

### 3.2 CSRF & browser security
* Same-origin architecture; `SameSite=Lax` cookies; Better Auth `trustedOrigins` origin check; API `OriginGuard` rejects state-changing requests whose `Origin`/`Referer` is not `APP_URL` (webhooks exempt).
* Next.js security headers: strict CSP (nonce-based scripts, `frame-ancestors 'none'`), HSTS (preload in prod), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` minimal. API uses `helmet`.
* No tokens in `localStorage`; React escaping; no `dangerouslySetInnerHTML` with user content (lint rule).

### 3.3 Authorization & tenancy
See AUTHORIZATION.md and MULTI-TENANCY.md. Key invariants: default deny, explicit deny precedence, every tenant route declares a permission (boot check), org only from path, membership re-validated per request, cache keys versioned.
* **Postgres RLS (P11-2, MULTI-TENANCY §8):** every tenant-owned table of `core` and `billing` (organization_id NOT NULL; 23 tables) has a FORCE'd policy keyed on transaction-local `app.current_organization_id` / `app.bypass_rls`. The runtime roles are non-owner, non-superuser, no `BYPASSRLS`; no context means no rows and rejected writes. Request code runs under the organization context (tenant client); only the system client (platform admin, worker, webhook correlation, scans) sets the bypass — the list is in MULTI-TENANCY §8.3. Hybrid tables with a nullable `organization_id` (`audit_logs`, `notifications`, `roles`, `outbox_events`, `webhook_events`) remain filter-only (§8.5).

### 3.4 Input validation & output encoding
* Zod validation for every body/query/param (global pipe; unknown keys rejected). Lengths bounded; emails normalised lower-case; slugs `^[a-z0-9](-?[a-z0-9])*$` 3–48 chars.
* JSON body limit 1 MB (webhooks 1 MB raw). Upload (logos) via pre-signed URLs, content-type allow-list (png/jpeg/webp/svg sanitised → reject svg in MVP), max 2 MB.
* Prisma parameterised queries; raw SQL only via tagged templates.
* Redirect URLs (checkout success/cancel) validated to be on `APP_URL` (open-redirect prevention).

### 3.5 Secrets & configuration
* Secrets only from environment / secret manager; `.env` files git-ignored; `.env.example` contains placeholders only. Gitleaks in CI.
* Zod-validated config at boot; app refuses to start with missing/weak secrets (e.g. `BETTER_AUTH_SECRET` < 32 bytes).
* Separate provider keys and webhook secrets per environment; rotation procedure documented in Phase 12 runbook; Stripe restricted keys with minimum scopes.
* Logs redact cookies, authorization headers, passwords, tokens, secrets, provider payload fields outside an allow-list.

### 3.6 Payments & webhooks
* Hosted checkout only — no card data touches NexusCore (keeps PCI scope at SAQ A).
* Webhooks: raw-body signature verification (Stripe `constructEvent`, Chapa HMAC), timing-safe comparisons, invalid → 400 without storing; dedupe via unique `(provider, provider_event_id)`; processing is asynchronous and idempotent; **verify with the provider API before applying** (mandatory for Chapa/ArifPay); amount/currency must match the expected payment.
* Browser return parameters are never trusted; they only trigger server-side verification.
* Refunds and manual payments: platform admin only, idempotent, audited.

### 3.7 Data protection
* TLS everywhere (edge→web→api; DB/Redis TLS in prod). Postgres encryption at rest (managed disk encryption). Backups encrypted, PITR, restore tested quarterly (Phase 12).
* PII minimisation: audit metadata excludes secrets and full payloads; IP addresses retained with audit logs only.
* User deletion = anonymisation (name/email replaced, sessions/accounts deleted) to preserve financial and audit integrity (soft references design).
* Tenant files under `orgs/{orgId}/` with signed URLs (≤ 5 min).

### 3.8 Platform administration
* Separate `/admin` UI and `/api/v1/admin/*` routes guarded by `platformRole`; SUPPORT read-only; no tenant business data endpoints; every call audited (incl. reads of sensitive lists).
* First platform admin created via CLI seed command only; role changes audited; an admin cannot demote themselves (prevents zero-admin state).
* **2FA is mandatory for platform roles (P11-4, as built):** `/api/v1/admin/*` (core-api and billing-service) answers `403 TWO_FACTOR_REQUIRED` until the account has verified TOTP; there is no production bypass. Local dev / e2e enroll the seeded admin through the real endpoints with a TOTP generator (`apps/web/e2e/support/admin-2fa.ts`); the spec removes the 2FA again afterwards. Organizations can require 2FA of members (`security.require_2fa`).

### 3.9 Modules
First-party only, compiled in; manifest validation; permission namespace enforcement; SDK-only access to core; tenant-scoped DB client; hooks in worker with timeouts. No dynamic `require`/`eval` of module code from DB or network.

### 3.10 Infrastructure & supply chain
* Containers: multi-stage, non-root, read-only FS where possible, minimal base images; Trivy scans in CI (fail on critical).
* Dependencies: lockfile, `pnpm audit` / OSV scanner in CI, Renovate with grouped updates; exact pinning for Better Auth and provider SDKs.
* CI secrets scoped to environments; production deploy requires approval.
* DB roles: app role without DDL rights in prod; migration role separate; audit purge role separate.

### 3.10a Service-to-service security (ADR-0014)
* Internal APIs only on private ports and the `internal` network; ingress and Next.js never route `/internal/*` (tested).
* Every internal call: `Authorization: Service <JWT>` (Ed25519, ≤ 60 s, `aud` checked, `jti` replay cache, scope matrix `INTERNAL_SCOPE_MATRIX`). token check always on. **mTLS (staging plan, deferred to Phase 12 deployment):** the transport code is not implemented — `INTERNAL_TLS_ENABLED=true` is rejected at boot (`bootstrap.ts`) so it cannot be enabled by mistake. Staging plan: (1) issue a private CA and per-service client/server certificates (cert-manager or the platform mesh), SAN = the service's `*.internal` name; (2) terminate/verify mTLS on the internal listeners either in a sidecar/mesh (Envoy/Linkerd; the services keep listening on plain HTTP bound to the pod/`internal` network only) or natively by adding an `https.createServer` for the internal listener with `requestCert`/`rejectUnauthorized` and a client-side `Agent` with cert/key/ca in `InternalHttpClient`, behind `INTERNAL_TLS_*` (cert, key, CA paths); (3) the Ed25519 service token stays mandatory on top (a valid certificate alone never authorises); (4) rotate certificates automatically (< 30 days) and verify with a staging test that a call without a client certificate, and one with a valid token but a certificate from another CA, are refused. Production uses the same mechanism.
* billing-service never trusts identity headers; it re-resolves the principal from the session cookie via core-api (cache keyed by Redis version keys so revocation is immediate).
* Least privilege data access: DB role per service (`nexus_core` → schema `core`, `nexus_billing` → schema `billing`), migrator roles separate; CI test proves cross-schema `SELECT` fails.
* Secrets segregation: provider keys and webhook secrets only in billing-service and worker; `BETTER_AUTH_SECRET` only in core-api; each service has its own Ed25519 private key; trusted public keys per caller with `kid` rotation.
* Internal endpoints are read-mostly/idempotent and return only data for the explicit `organizationId`; they are rate-limited per caller and logged with caller identity.

### 3.11 Logging, monitoring, incident response
* Security-relevant metrics/alerts: auth failure spikes, `authz_decisions_total{decision="deny"}` spikes per org, webhook signature failures, amount mismatches, admin actions outside business hours (Phase 11).
* Incident runbook and postmortem template (Phase 12).

## 4. Critical security tests (QA release gates) mapped to controls

| # | QA critical test | Controls under test | Test design (minimum) |
|---|---|---|---|
| 1 | Cross-tenant data access | Path org + membership guard (core) / principal resolution (billing), tenant Prisma extensions, 404 policy, per-service DB roles | Route matrix over **both** services: user A × every tenant route with org B id → 403/404; A's org with B's resource ids → 404; repository two-org tests; cross-schema SELECT denied |
| 2 | Unauthorized organization switching | `TenantContextGuard` membership check; no server-side "active org" | Non-member uses another org's id/slug; tampered `ui.last_organization_id` setting; `/context` for foreign org → 403/404 |
| 3 | Privilege escalation | Grant ceiling, owner-only rules, self-modification ban, system roles immutable | Admin without `billing.manage` creates role with it → 422; member assigns self role → 403/422; non-owner assigns owner → 422; edit system role → 409 |
| 4 | Direct API access without permission | Default deny, `@RequirePermissions` boot check, PermissionsGuard | For every route, member lacking the permission → 403 `PERMISSION_DENIED`; DENY override beats role grant; boot fails on undecorated tenant route (unit) |
| 5 | Removed member retaining access | Membership re-validation per request, `authz_version` bump | Remove member mid-session → next core **and billing** request 403 (billing principal cache bypassed via `authz:ver`); suspended member → 403; sign-out → billing 401 (`sess:revoked`); cached permission set not reused |
| 6 | Expired invitation reuse | Hashed single-use tokens, expiry, email binding, resend rotation | Accept after expiry → 410; accept twice → 410; old token after resend → 410; different verified email → 403 |
| 7 | Duplicate payment webhooks | Unique `(provider, provider_event_id)`, conditional updates, BullMQ jobId | Same webhook ×2 sequential and concurrent → one payment success, one invoice payment, one subscription transition, one audit entry |
| 8 | Subscription bypass | Backend entitlement checks, limits under advisory lock, prices from DB, redirect params ignored | Exceed `limit.members` via concurrent invites → only allowed count succeeds; call feature route without entitlement → 403; spoof success redirect → no state change; tamper `planPriceId` amount impossible |
| 9 | Unauthorized module installation | `modules.install` permission, entitlement + dependency checks, platform-disabled modules | Member without permission → 403; plan lacking `module.<id>` → 403 `ENTITLEMENT_REQUIRED`; missing dependency → 422; module routes when INACTIVE → 403 `MODULE_NOT_ACTIVE`. **Automated:** `module-security.int.test.ts` (+ `module-installations` / `module-host` int tests) also cover the audited `DENIED` row, DENY override on `modules.install`, `modules.manage` ≠ install, platform-disabled (install 404, activate 422), cross-tenant, grant ceiling |
| 10 | Sensitive information exposure | Error filter, log redaction, DTO allow-listing, token hashing | Responses never include `token_hash`, password hashes, provider secrets, stack traces; 500s generic; log snapshot test with redaction; invitation list omits tokens |
| 11 | Internal API abuse (service boundary) | Service tokens, scopes, private ports | Call `/internal/*` via public ingress → 404; no/expired/wrong-`aud`/replayed token → 401 `SERVICE_UNAUTHORIZED`; out-of-scope caller → 401 |

Each row (1–11) must have automated tests in CI before Phase 11 sign-off; a failing row blocks release (QA release gate).
