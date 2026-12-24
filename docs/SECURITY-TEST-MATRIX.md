# NexusCore — SECURITY §4 test matrix (P11-1)

Status: **all 11 release-gate rows Covered** (2026-12-21) · Owner: QA, Security & DevOps · Source of the rows: [SECURITY §4](./SECURITY.md#4-critical-security-tests-qa-release-gates-mapped-to-controls) · Findings: [SECURITY-REVIEW-P11](./SECURITY-REVIEW-P11.md)

Paths are relative to the repository root. `int` = integration test against the real app, Postgres and Redis
(`pnpm --filter <service> test:int`); `unit` = `pnpm test`. Tests marked **new (P11-1)** were added in this phase.
Core-api and billing-service route matrices are *generated from the live Nest router*, so new routes are covered
automatically (and a matrix that discovers nothing fails).

Legend: **Covered** = every "test design (minimum)" clause of SECURITY §4 has an automated test; **Partial** = some
clauses only; **Missing** = none. Before P11-1: rows 1, 2, 4, 8, 10 were Partial; 3, 5, 6, 7, 9, 11 Covered.

| # | Test | Before | Now |
|---|---|---|---|
| 1 | Cross-tenant data access | Partial (billing had no router matrix) | **Covered** |
| 2 | Unauthorized organization switching | Partial (no tampered `ui.last_organization_id`) | **Covered** |
| 3 | Privilege escalation | Covered | **Covered** |
| 4 | Direct API access without permission | Partial (billing routes sampled only) | **Covered** |
| 5 | Removed member retaining access | Covered | **Covered** |
| 6 | Expired invitation reuse | Covered | **Covered** |
| 7 | Duplicate payment webhooks | Covered | **Covered** |
| 8 | Subscription bypass | Partial (spoofed return / client return URLs) | **Covered** |
| 9 | Unauthorized module installation | Covered | **Covered** |
| 10 | Sensitive information exposure | Partial (responses, billing, logs of URLs) | **Covered** |
| 11 | Internal API abuse (service boundary) | Covered (+ case-variant gate, new) | **Covered** |

## #1 Cross-tenant data access

| Clause (SECURITY §4) | Test | Status |
|---|---|---|
| User A × every core tenant route with org B id → 403/404 | `apps/core-api/src/__tests__/cross-tenant.int.test.ts:196` (403 NOT_A_MEMBER), `:214` (unknown/malformed id 404), `:185` (no session 401), `:180` (every route declares a permission), `:145` (harness not vacuous) | Covered |
| A's org with B's resource ids → 404, B untouched | `cross-tenant.int.test.ts:237`, body smuggling `:278`; `module-security.int.test.ts:186`, `reporting-analytics.int.test.ts` (cross-tenant matrix), `project-management.int.test.ts` | Covered |
| **Billing** route matrix (every route of the second service) | **new (P11-1)** `apps/billing-service/src/__tests__/security-matrix.int.test.ts:262` (not vacuous, nothing tenant-scoped public), `:287` (401), `:302` (foreign org 403 NOT_A_MEMBER on every tenant route) | Covered |
| **Billing** A's session + B's invoice/payment ids → 404, B untouched | **new** `security-matrix.int.test.ts:391` (invoice detail, PDF, pay); existing `invoices.int.test.ts:199`, `billing-web.int.test.ts:190,201,226,287`, `billing-lifecycle.int.test.ts:567` | Covered |
| Repository two-org tests (tenant Prisma extension) | `apps/core-api/src/__tests__/tenant-isolation.int.test.ts:61,72,89`; `packages/service-kit/src/__tests__/tenant-scope.test.ts` (unit) | Covered |
| Cross-schema SELECT denied (per-service DB roles) | `packages/db-core/src/__tests__/schema-isolation.int.test.ts:35,48`; `packages/db-billing/src/__tests__/schema-isolation.int.test.ts:35,48` | Covered |

## #2 Unauthorized organization switching

| Clause | Test | Status |
|---|---|---|
| Non-member uses another org's id / slug; `/context` for a foreign org → 403/404 | `apps/core-api/src/__tests__/rbac-security.int.test.ts:72` (every B route incl. `/context`, unknown ids 404), `:85` (slug is not an id; `/me/organizations` lists own only), `:94` (denials audited) | Covered |
| Tampered `ui.last_organization_id` | **new** `apps/core-api/src/__tests__/security-matrix.int.test.ts:56` (setting pointed at org B: 403 on `/orgs/B`, `/context`, `/members`, `/settings`; B not listed; non-uuid → 400) | Covered |

## #3 Privilege escalation

`apps/core-api/src/__tests__/rbac-security.int.test.ts`: `:111` admin without `billing.manage` creates role with it → 422 `PRIVILEGE_ESCALATION`; `:122` edit/ALLOW override escalation (DENY allowed); `:145` self-role assignment 403/422; `:159` non-owner assigns owner (direct and via invitation) → 422; `:176` system role edit/delete → 409, owners cannot get overrides; `:193` denials audited. Pure rules: `apps/core-api/src/__tests__/access-policy.test.ts`; `module-security.int.test.ts:214` (module permission grant ceiling). **Covered.**

## #4 Direct API access without permission

| Clause | Test | Status |
|---|---|---|
| Every core route: member lacking the permission → 403 `PERMISSION_DENIED` | `rbac-security.int.test.ts:216` (generated from the router; `@MemberOnly` stay open) | Covered |
| DENY override beats role grant | `rbac-security.int.test.ts:237`; evaluator matrix `packages/service-kit/src/__tests__/authz.test.ts:53-74` (every scope combination) | Covered |
| Boot fails on undecorated tenant route | `packages/service-kit/src/__tests__/authz.test.ts:192` (Nest app fails to start); `cross-tenant.int.test.ts:180` | Covered |
| **Billing** every route: member with no grants → 403, read-only member cannot reach any `billing.manage` route, admin routes need a platform role | **new** `apps/billing-service/src/__tests__/security-matrix.int.test.ts:319` (empty grants), `:335` (read-only vs manage), `:353` (admin: 401 / 403 `PLATFORM_ROLE_REQUIRED` / support read-only, incl. `/API/V1/ADMIN` casing); existing `principal.int.test.ts:286` (deny precedence, default deny) | Covered |

## #5 Removed member retaining access

Core: `rbac-security.int.test.ts:260` (removal mid-session → next request 403, `authz:ver` bumped + published, cached set unused), `:297` (suspended → 403, reactivation restores), `:308` (role change effective immediately), `:320` (sign-out → `sess:revoked`); `internal-authz.int.test.ts:75` (resolve reflects it). Billing: `principal.int.test.ts:244` (removed member → 403 on the next billing request via `authz:ver`), `:256` (sign-out 401 without calling core; `user:ver` bump re-resolves). **Covered.**

## #6 Expired invitation reuse

`rbac-security.int.test.ts:341` (expired → 410, row becomes EXPIRED), `:352` (twice → 410; concurrent accepts → one membership), `:364` (old token after resend → 410), `:375` (different verified email 403; revoked/unknown 410), `:390` (only the SHA-256 hash is stored); `rbac-flows.int.test.ts:190` (expiry job). **Covered.** Public preview: no oracle and per-client rate limit — **new** `security-matrix.int.test.ts:269,280`.

## #7 Duplicate payment webhooks

`apps/billing-service/src/__tests__/payments-security.int.test.ts:234` (N sequential + concurrent duplicates ×4 signature schemes: fake, Stripe, Chapa, ArifPay → one effect), `:255` (modified body with the original signature rejected, nothing stored), `:275` (org A webhook cannot affect org B), `:287`; `webhooks.int.test.ts:176,190`. **Covered.**

## #8 Subscription bypass

| Clause | Test | Status |
|---|---|---|
| Concurrent invites cannot exceed `limit.members` | `apps/core-api/src/__tests__/entitlements-security.int.test.ts:42`, `:65` (accept/reactivate seat-checked) | Covered |
| Feature route without entitlement → 403 | `entitlements-security.int.test.ts:98`, `:140` (suspended → read-only), `:155,224,273` (billing down fails closed) | Covered |
| Tamper plan/price/status client-side impossible | `billing-lifecycle.int.test.ts:461` (member without `billing.manage`), `:480` (client-supplied plan/entitlement/status fields rejected), `:513`, `:529` | Covered |
| Spoof success redirect → no state change | **new** billing `security-matrix.int.test.ts:420` (return-page URLs + forged pay body change nothing; plan stays free, invoice OPEN, payment PENDING) | Covered |
| Redirect params ignored / validated (open redirect) | **new** `:450` (`onAppOrigin` table), `:470` (attacker success/cancel URLs never reach the provider), `:492` (same-origin honoured) | Covered |

## #9 Unauthorized module installation

`apps/core-api/src/__tests__/module-security.int.test.ts:70,86,106,137,150,168,186,214` plus `module-installations.int.test.ts`, `module-host.int.test.ts`; pure rules `module-installations-rules.test.ts`, `module-route-check.test.ts`. **Covered** (see SECURITY §4 row 9 for the clause list).

## #10 Sensitive information exposure

| Clause | Test | Status |
|---|---|---|
| Responses never include token hashes / password hashes / secrets | **new** core `security-matrix.int.test.ts:79` (invitation create/list, members, roles, org, context, settings, audit, `/me*` walked for forbidden keys; invitation `tokenHash` value never appears); **new** billing `security-matrix.int.test.ts:512` (subscription, invoices, payments, profile, payment methods, entitlements, usage); `rbac-security.int.test.ts:390` (hash-only storage) | Covered |
| Invitation preview omits tokens | **new** core `:110` (masked email, no token/email/hash) | Covered |
| 500s generic, no stack/SQL | `packages/service-kit/src/__tests__/http-pipeline.test.ts:149,156`; **new** core `:127` (malformed ids, foreign ids, injection-looking bodies, malformed JSON); **new** billing `security-matrix.int.test.ts:552` (webhook errors) | Covered |
| Log snapshot / redaction | `packages/observability/src/__tests__/logger.test.ts:47`; **new** `packages/service-kit/src/__tests__/access-log.test.ts` (query strings — ArifPay notify token, reset tokens — cookies, authorization never logged); `audit-logs.int.test.ts:125` (audit metadata redacted) | Covered |
| Cookie flags (supporting §3.1) | **new** core `:166,178` (HttpOnly, SameSite=Lax, Path=/, 7 d, Secure + `__Secure-` when on) | Covered |

## #11 Internal API abuse (service boundary)

| Clause | Test | Status |
|---|---|---|
| `/internal/*` via the public listener / ingress → 404 | `packages/service-kit/src/__tests__/http-pipeline.test.ts:190` (+ **new** case-variant gate `:200`), `internal-ping.int.test.ts:152` in core-api and billing-service, **new** `security-matrix.int.test.ts` (core `:240`, billing `:587`), `apps/web/src/lib/__tests__/edge-routes.test.ts:45` (rewrites never target `/internal`) | Covered |
| No / expired / wrong-`aud` / replayed / forged token → 401 `SERVICE_UNAUTHORIZED` | `apps/core-api/src/__tests__/internal-ping.int.test.ts:108-145`, `apps/billing-service/src/__tests__/internal-ping.int.test.ts:107-144`, `packages/service-kit/src/__tests__/service-token.test.ts:40-189` (valid, expiry, skew, future/TTL>60 s, aud, replay, scope matrix, forged, tampered, non-EdDSA, jti not consumed on failure) | Covered |
| Out-of-scope caller → 401 | `internal-authz.int.test.ts:110`, `apps/billing-service/src/__tests__/usage.int.test.ts:191`, `billing-lifecycle.int.test.ts:529`, `http-pipeline.test.ts:223` | Covered |

## Supporting regressions added in P11-1 (not a §4 row)

| Control | Test |
|---|---|
| CSRF `originGuard` (§3.2): foreign `Origin` / `Referer` / `Sec-Fetch-Site: cross-site` → 403 before any handler; web origin, header-less clients, GET and webhooks pass | `packages/service-kit/src/__tests__/http-pipeline.test.ts:209`; core `security-matrix.int.test.ts:195,230` (PATCH `/me`, POST `/orgs`, Better Auth sign-out / revoke / change-password from `https://evil.example` → 403, state unchanged); billing `security-matrix.int.test.ts:574` |
| Next.js security headers (CSP, HSTS, framing, nosniff, referrer/permissions policy) | `apps/web/src/lib/__tests__/security-headers.test.ts` |
| Admin default-deny holds under `/API/V1/Admin/…` | core `security-matrix.int.test.ts:247`; billing route matrix |
| Preview rate limit per client behind a trusted proxy | core `security-matrix.int.test.ts:269` |

## Not covered by automation (accepted, tracked)

* ~~Webhook flood / per-IP rate limiting of `/webhooks/*` and `/public/plans` (R-3)~~ — now limited and tested: billing `rate-limits.int.test.ts`, service-kit `fixed-window-rate-limiter.test.ts`.
* ~~Per-email sign-in rate limit (R-4)~~ — now limited and tested: core-api `rate-limit.int.test.ts`.
* Per-caller limits on `/internal/*` (internal listener only; not implemented).
* mTLS for internal traffic (P11-2) and Postgres RLS (P11-2) are separate roadmap items.
* Browser-level header/CSRF behaviour is verified at the unit/integration level, not in Playwright.
