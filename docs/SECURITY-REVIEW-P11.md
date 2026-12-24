# NexusCore — Security review, Phase 11 (P11-1)

Date: 2026-12-21 · Reviewer: QA, Security & DevOps · Scope: code read of the high-risk areas listed below (not just name
greps), a pen-test style attack pass with executable regression tests, dependency and image scans.
Companion: [SECURITY-TEST-MATRIX](./SECURITY-TEST-MATRIX.md) (every §4 row mapped to tests).

Severity uses likelihood × impact for this architecture (cookie sessions, three services, first-party modules).
Status: **Fixed** (code/config change + regression test), **Recommendation** (open, tracked), **Accepted** (documented risk).

## Summary

| ID | Severity | Title | Status |
|---|---|---|---|
| F-1 | Medium | Case-variant paths bypassed the internal-listener gate (`/Internal/v1/*` answered 200 on the **public** port) | Fixed |
| F-2 | Medium | No `Origin` check on cookie-authenticated mutations (SECURITY §3.2 `OriginGuard` did not exist) | Fixed |
| F-3 | Medium | Web app sent no security headers (no CSP, HSTS, framing protection, nosniff, referrer/permissions policy) | Fixed |
| F-4 | Low–Medium | Client-supplied checkout return URLs (`successUrl`/`cancelUrl`) were forwarded to providers unchecked (open redirect) | Fixed |
| F-5 | Low–Medium | `trust proxy` never configured: `req.ip` was the proxy address (preview rate limit was one global bucket; audit IPs wrong) | Fixed (needs deploy config, R-2) |
| F-6 | Low | Admin default-deny regex was case-sensitive (latent fail-open for any future undecorated `/admin` route) | Fixed |
| F-7 | High (scanner) / low real risk | Prisma 6 CLI transitive deps `deepmerge-ts` 7.1.5, `effect` 3.21.0 | Fixed (overrides, verified) |
| R-1 | Low | CSP still needs `'unsafe-inline'` for scripts/styles (Next bootstrap + Ant Design CSS-in-JS) | Recommendation |
| R-2 | Medium (deploy) | `AUTH_TRUSTED_PROXIES` unset in Compose/prod: Better Auth trusts a single-entry `X-Forwarded-For` | Documented (P11-2: `.env.example` + Compose env; value to be set at deployment, P12-1) |
| R-3 | Medium | No rate limiting on webhooks, public plans and internal endpoints (SECURITY §2 promises Throttler) | **Fixed (2026-12-24)** for webhooks and public plans: per client IP, `WEBHOOK_RATE_LIMIT` / `PUBLIC_PLANS_RATE_LIMIT`, billing `TRUSTED_PROXIES`. Internal endpoints: not limited (internal listener only reachable from services; NetworkPolicy) |
| R-4 | Low–Medium | Sign-in is rate limited per IP only (SECURITY §3.1 says per IP **and** per email) | **Fixed (2026-12-24)**: `AUTH_SIGNIN_EMAIL_RATE_LIMIT` (10 / 15 min per hashed e-mail, any IP) |
| R-5 | Medium (misconfig) | `FakePaymentProvider` (default webhook secret) is registered whenever `NODE_ENV != production` | **Fixed (P11-2)** |
| R-6 | Low | Module table prefix = initials, collisions possible (`project-management` / `payment-methods` → `pm_`) | Recommendation |
| R-7 | Low | `PLUGIN_NOTIFICATIONS` only checks that the type prefix is *a* registered module, not the caller | Recommendation |
| R-8 | Low | Better Auth `GET /api/auth/list-sessions` returns raw session tokens to JS (HttpOnly bypass after an XSS) | Recommendation |
| R-9 | Info | Breached-password check and platform 2FA were P11-4; RLS done in P11-2, mTLS deferred to Phase 12 (plan in SECURITY §3.10a) | **Fixed (P11-4: HIBP check, TOTP 2FA, platform-role + org enforcement)**; mTLS tracked |
| A-1 | Info | ArifPay notify token is static per secret (replayable) | Accepted |
| A-2 | Info | Webhook provider enumeration (404 unknown vs 400 bad signature) | Accepted |
| A-3 | Info | Compose sets `SWAGGER_ENABLED=true` for the local stack | Accepted (production default is off) |

## Fixed findings

### F-1 Internal gate bypass by path casing — Medium
* **Where:** `packages/service-kit/src/bootstrap/bootstrap.ts` `listenerGate`.
* **Exploit:** the gate compared `req.path.startsWith('/internal/')` case-sensitively while Express routes
  case-insensitively. `GET /Internal/v1/ping` on the **public** port skipped the gate and reached the handler
  (reproduced: 200 with a valid service token, before the fix). An attacker holding or replaying any service
  token could therefore call internal APIs through the edge, defeating the network segregation promised by
  SECURITY §3.10a ("ingress never routes `/internal/*`"). Without a token the `ServiceTokenGuard` still returned 401.
* **Fix:** gate evaluates the lower-cased path on both listeners.
* **Tests:** `http-pipeline.test.ts:200`, core `security-matrix.int.test.ts:240`, billing `security-matrix.int.test.ts`.

### F-2 Missing CSRF origin check — Medium
* **Where:** SECURITY §3.2 and ARCHITECTURE describe an API `OriginGuard`; none existed (only Better Auth's own
  `trustedOrigins` check on `/api/auth/*`). All `/api/v1` mutations relied on `SameSite=Lax` alone.
* **Exploit:** any same-site but cross-origin page (sibling sub-domain, takeover, or an XSS on a different origin of
  the registrable domain) or a browser that ignores `SameSite` can submit a credentialed `POST/PATCH/DELETE`
  (e.g. change roles, start a checkout, delete a member).
* **Fix:** `originGuard` middleware in service-kit (both services): for `POST/PUT/PATCH/DELETE` on the public
  listener, a present `Origin` (else `Referer`) must equal the `APP_URL` origin, `Sec-Fetch-Site: cross-site` without
  either header is refused; header-less requests (non-browser clients — CSRF needs a browser) and provider webhooks
  pass. Responds `403 PERMISSION_DENIED` with `meta.reason = ORIGIN_NOT_ALLOWED`.
* **Operational note:** the web origin must equal `APP_URL` (already required by Better Auth `trustedOrigins`).
* **Tests:** `http-pipeline.test.ts:209` (matrix incl. `null` origin, look-alike hosts, scheme downgrade, Referer, fetch
  metadata, webhooks), core `security-matrix.int.test.ts:195,230` (PATCH `/me`, POST `/orgs`, Better Auth sign-out,
  revoke-sessions, change-password; state unchanged), billing `security-matrix.int.test.ts` ("CSRF").

### F-3 No browser security headers on the web app — Medium
* **Where:** `apps/web/next.config.ts` had no `headers()`; the API had helmet, the UI had nothing.
* **Exploit/impact:** clickjacking of billing/role screens, MIME sniffing, no HSTS, no CSP to limit XSS blast radius.
* **Fix:** `apps/web/src/lib/security-headers.ts` applied to every route: CSP (`default-src 'self'`,
  `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, same-origin
  connect/img/font, `upgrade-insecure-requests` in production), `X-Frame-Options: DENY`, `nosniff`,
  `Referrer-Policy: strict-origin-when-cross-origin`, minimal `Permissions-Policy`, `COOP: same-origin`, HSTS with
  preload in production only. Development additionally allows `'unsafe-eval'`/websockets for HMR.
* **Tests:** `apps/web/src/lib/__tests__/security-headers.test.ts`. Not exercised in a real browser/Playwright run
  (see Gaps).
* **Residual:** R-1.

### F-4 Open redirect via checkout return URLs — Low–Medium
* **Where:** `checkoutRequestSchema`, `changePlanRequestSchema`, `payInvoiceRequestSchema` accept `successUrl` /
  `cancelUrl` as any `z.url()`; `PaymentsService.pay` forwarded them to Stripe/Chapa/ArifPay.
* **Exploit:** an authenticated user (or a CSRF'd one, before F-2) starts a hosted checkout whose success/cancel page
  redirects to an attacker site — a phishing hop from the real Stripe page; `javascript:`/`data:` schemes are
  accepted by `z.url()` and depend on the provider to reject.
* **Fix:** `onAppOrigin()` keeps only same-origin http(s) URLs, otherwise falls back to the default page (silent
  fallback so a half-built invoice is never left behind by a validation error).
* **Tests:** billing `security-matrix.int.test.ts` ("#8": URL table, attacker URLs never reach the provider, same-origin
  honoured).

### F-5 `trust proxy` not configured — Low–Medium
* **Where:** `req.ip` feeds the invitation-preview rate limiter (`PublicInvitationsController`) and audit `ip_address`.
  Behind the web rewrite/ingress it was always the proxy's address.
* **Impact:** the "per client address" limit (30/min) was one bucket for all users — any client could exhaust it and
  lock everybody out of invitation previews; audit rows recorded the proxy IP instead of the client's.
* **Fix:** `configureServiceApp({ trustedProxies })` sets Express `trust proxy` to the CIDR list
  `AUTH_TRUSTED_PROXIES` (the same list Better Auth already uses); core-api `main.ts` passes it. Empty list keeps
  the old behaviour (nothing trusted, so `X-Forwarded-For` can never be spoofed into a new bucket).
* **Tests:** core `security-matrix.int.test.ts:269` (429 after the limit for one client, others unaffected, extra
  prepended `X-Forwarded-For` entries do not mint buckets).
* **Deploy action:** R-2.

### F-6 Case-sensitive admin path check — Low
`PlatformRoleGuard` (core) and `PrincipalGuard` (billing) default-denied undecorated routes under
`/api/v1/admin` with a case-sensitive regex; `/API/V1/Admin/...` matches the same route in Express but skipped the
check. All current admin handlers carry `@PlatformRoles`, so nothing was exploitable; the regex is now `/i`.
Tests: core `security-matrix.int.test.ts:247`, billing admin matrix (casing variants on every admin route).

### F-7 Prisma 6 CLI dependency CVEs — scanner High, low real risk
* `pnpm audit --prod`: before — 2 high (deepmerge-ts `<8` GHSA-ggr8-5vv4-36mx, effect `<=3.22.0` GHSA-7589-6fvf-x4pw),
  both only through `prisma → @prisma/config` (CLI/config loader; used by `prisma generate` and `migrate`, bundled
  into the `migrate-*` images, **not** loaded by core-api/billing-service/worker/web runtime code paths).
* **Fix:** `overrides` in `pnpm-workspace.yaml`: `deepmerge-ts: 8.0.3`, `effect: 3.22.6`. **Verified:** `pnpm install`
  (lockfile +2 −2), `pnpm db:generate` (both clients, Prisma 6.19.3), `pnpm db:migrate:core` / `db:migrate:billing`
  against the dev database ("No pending migrations"), `db:migrate:status` ("Database schema is up to date"),
  `db:migrate:drift` ("No difference detected") — i.e. config loading, engine resolution and the migrator wrapper
  all work with the patched packages; `pnpm audit --prod` → **No known vulnerabilities**. The overrides can be
  dropped when Prisma ≥ 6.19.4 / 7 ships patched ranges.
* `pnpm audit` (all deps): remaining findings are dev-only and not in any runtime image — moderate `minimatch` ×2 and
  `glob` ×3 (build/lint tooling), low `esbuild` (dev server/tsx).

## Recommendations (open)

* **R-1 Nonce-based CSP.** Issue a per-request nonce in `proxy.ts`, pass it to Next (`script-src 'nonce-…'
  'strict-dynamic'`) and to Ant Design's CSS-in-JS (`StyleProvider nonce`), then drop `'unsafe-inline'`. Requires
  dynamic rendering for pages; measure the cost first.
* **R-2 (documented in P11-2: `apps/core-api/.env.example`, `infra/compose/env/core-api.env`; the actual CIDRs are a deployment value, P12-1) Set `AUTH_TRUSTED_PROXIES`** in the Compose/k8s reference (P12-1) to the web/ingress CIDRs and make the
  ingress overwrite (not append) `X-Forwarded-For`. Without it Better Auth trusts a single-entry header, so a client
  reaching core-api directly can rotate IPs to dodge the sign-in limit; behind the web rewrite the header has two
  entries and is ignored (limit degrades to "unknown client").
* **R-3 Rate limiting for unauthenticated surfaces:** `/api/v1/webhooks/*` (each call hits the DB; unknown-provider
  404 is cheap but signature-failure path logs a warning), `/api/v1/public/plans`, and per-caller limits on
  `/internal/*` (SECURITY §3.10a promises them). Preferred: ingress limits plus the existing
  `FixedWindowRateLimiter` pattern in billing.
* **R-4 Per-email sign-in throttling / progressive delay** (credential stuffing across many IPs against one account);
  Better Auth's limiter keys by IP only.
* **R-5 (fixed in P11-2: `FAKE_PAYMENT_PROVIDER_ENABLED=true` required, never in production — boot refused —, no default secret outside `NODE_ENV=test`; tests in billing-service/worker `config.test.ts` and `payments.test.ts`) Make the fake payment provider opt-in.** `buildProviders` registers it for every `NODE_ENV != production`
  with default secret `dev-fake-webhook-secret`. All Dockerfiles/Compose set `NODE_ENV=production`, but a container
  started without it would accept forged "paid" webhooks. Require an explicit `FAKE_PROVIDER_ENABLED=true` (no
  default secret) and refuse to boot when real provider keys are configured together with the fake.
* **R-6 Module table-prefix uniqueness.** `tablePrefixOf` derives the prefix from key initials; add a registry-sync
  check that bundled modules have distinct prefixes (a collision would let one module's restricted client see the
  other's tables). First-party modules only today.
* **R-7 Bind module notification types to the calling module** (`PluginNotificationsAdapter` uses the type's first
  segment, not `ctx.moduleKey`).
* **R-8 Better Auth `list-sessions`** returns every session `token` of the caller to JavaScript. After an XSS this
  yields session theft that `HttpOnly` was meant to prevent. Strip `token` in an after-hook (the UI needs only
  id/ip/user agent/dates) or expose a sanitised `/me/sessions`.
* **R-9** Breached-password check (HIBP) and platform-role 2FA: **done in P11-4** (AUTHORIZATION §1.2 "Two-factor"; residual: billing sees a changed `security.require_2fa` after ≤ 60 s, backup codes are encrypted not hashed, audit rows of 2FA events are written after the plugin's commit). RLS: done in P11-2; mTLS for internal traffic: plan documented, deployment in Phase 12.

## Accepted

* **A-1** ArifPay notify callbacks are unsigned; the URL carries `HMAC(secret, "arifpay-notify")`. The token is static,
  but authenticity is never trusted from the payload: `verifyPayment` against ArifPay is mandatory before any state
  change, amount/currency must match, and processing is idempotent (unique event id) — a replay is a no-op.
* **A-2** `POST /webhooks/:provider` distinguishes unknown provider (404) from bad signature (400); provider names are
  public knowledge.
* **A-3** `infra/compose/env/core-api.env` sets `SWAGGER_ENABLED=true` for the local stack; with `NODE_ENV=production`
  the default is off and the P12 reference must not set it.

## Areas reviewed with no new finding

| Area | Verdict |
|---|---|
| Auth/session & cookies | Better Auth: scrypt, min 10 chars, verified e-mail required, DB-authoritative sessions, cookie cache off, `HttpOnly; SameSite=Lax; Path=/; Max-Age 7 d`, `Secure` + `__Secure-` forced in production (tests added); disabled users blocked at session create; password change/reset revokes other sessions |
| Password reset | One-hour token, single use, sessions revoked, redirect validated against `trustedOrigins`, generic responses; e-mail data scrubbed after delivery (outbox) |
| Invitation tokens | 256-bit random, SHA-256 at rest, lookup by hash, single-use claim, resend rotates, e-mail binding, uniform 410, preview masked + rate limited (limit now per client) |
| Tenant guard / `orgId` | Only from the path, UUID-validated, membership re-read every request, 404 for unknown, audited 403; body smuggling rejected by strict DTOs; matrix tests on both services |
| AccessPolicy / evaluator | Grant ceiling, owner-only, self-modification, last-owner rules in one place; evaluator is deny-first over all scope combinations (exhaustively unit tested); module permissions not yet active are only grantable by holders |
| Module host | Route check at boot (every module route declares manifest-owned permissions), `ModuleActiveGuard` (404 / MODULE_NOT_ACTIVE / entitlement), restricted DB proxy blocks raw SQL/transactions/core models, `PLUGIN_INSIGHTS` raw SQL is tagged-template with an explicit `organization_id` predicate and a 366-day cap |
| Internal service tokens | Ed25519 only, ≤ 60 s TTL, `aud`/issuer/scope matrix, `jti` replay cache that is not consumed by failed verifications, tolerance 30 s; keys per service |
| Webhooks | Raw body kept only for `/webhooks/`, Stripe timestamp tolerance + HMAC, Chapa HMAC, timing-safe compares, invalid → 400 and nothing stored, unique `(provider,event id)`, verify-with-provider before applying, amount/currency match, tenant resolved from our DB not the payload |
| Idempotency-Key | Scope `user:org`, request hash of method+path+canonical body, lock + takeover, 24 h TTL, replay header; different body → 409 |
| File outputs | Audit export path built from UUIDs and re-checked with `resolve(...).startsWith(root + sep)`; invoice PDF store likewise; CSV exports (audit, reporting) neutralise `= + - @ TAB CR`, RFC 4180 quoting, row/byte caps; PDF filename from generated number |
| SSRF | Provider clients use fixed base URLs and `encodeURIComponent` on every interpolated id; no user-supplied URL is fetched anywhere server-side |
| Error leakage / logging | Global filter maps everything to the envelope, 500 generic, no query strings in access logs, pino redaction of cookies/authorization/tokens/secrets (tests added) |
| Security headers (API) | helmet on every non-Swagger route; `x-powered-by` off; no CORS enabled (same-origin architecture) |
| Secrets / config | Zod-validated at boot, `.env` ignored, `.env.example` placeholders only, provider keys only in billing-service/worker config, gitleaks in CI |

## Scans

| Scan | Result |
|---|---|
| `pnpm audit --prod --audit-level high` | before: 2 high (F-7); **after: No known vulnerabilities** |
| `pnpm audit` (full) | 8 before → 6 after: 5 moderate (`minimatch`, `glob`) + 1 low (`esbuild`), all dev tooling, none in runtime images |
| `pnpm exec eslint` / `pnpm lint` | clean (rules in `packages/config/eslint`: service boundaries `no-restricted-imports`/`no-restricted-syntax`, `no-explicit-any`, etc.; no `dangerouslySetInnerHTML`/`eval` in the web source — grep) |
| Trivy / gitleaks | see the latest result in `docs/PROGRESS.md` (Phase 11). Previous baseline (Phase 2): app images 0 HIGH/CRITICAL, migrate images 2 HIGH (= F-7) |
| osv-scanner | not installed locally; runs in CI (`security` job) |

## Gaps in this review

* No dynamic scan (ZAP/Nuclei) and no browser-level verification of the new web headers against a running
  production build; the header set is unit tested only.
* Business-logic abuse of billing flows (proration edge cases, refund races) was reviewed only through the existing
  suites, not fuzzed.
* Provider adapters were read against their documentation as encoded in tests; no sandbox calls were made.
