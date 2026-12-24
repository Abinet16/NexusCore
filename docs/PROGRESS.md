# NexusCore — Development Progress

Last updated: 2026-12-21 (P11-1 security test matrix, pen-test review, scans)

## Phase status

| # | Phase | Status | Notes |
|---|---|---|---|
| 1 | Product requirements & architecture | **Complete (revision 2, three services)** | User reviewed revision 1 on 2026-12-07 and requested ≤ 3 backend services + Prisma 6; revision 2 applies this |
| 2 | Monorepo & infrastructure foundation | **Implemented (chunks A–D); M0 verified locally — CI not yet run on GitHub; the 2 HIGH Prisma-CLI dependency findings are fixed by overrides (P11-1), CI re-run pending** | See “Phase 2 — Week 1 status” below |
| 3 | Authentication & multi-tenancy | **Implemented (chunks A + B, P3-1…P3-8); M1 verified locally end-to-end through the web UI — CI not yet run on GitHub** | See “Phase 3 — chunk A status” and “Phase 3 — chunk B status” below |
| 4 | Membership & authorization | **Implemented (chunks A + B, P4-1…P4-10); M2 verified locally end-to-end through the web UI — CI not yet run on GitHub** | See “Phase 4 — chunk A status” and “Phase 4 — chunk B status” below |
| 5 | Subscription & entitlement engine | **Implemented (P5-1…P5-8)**; some branches awaiting merge | See “Phase 5 — chunk B status” below |
| 6 | Payment integrations & invoicing | **Implemented (P6-1…P6-10) on main**; known gaps listed in BILLING.md “Phase 6” | See “Phase 6 — status” below |
| 7 | Audit logs, settings & notifications | **Implemented (P7-1…P7-4)**, committed on main | See “Phase 7 — status” below |
| 8 | Plugin & module infrastructure | **In progress (P8-1…P8-6 done)**, committed on main | See “Phase 8 — status” below |
| 9 | Frontend dashboard & administration | **Done (P9-1, P9-2a, P9-2b, P9-3, P9-4)** | See “Phase 9 — status” below |
| 10 | Example business modules | **Done (P10-1, P10-2)** | See “Phase 10 — status” below |
| 11 | Security & quality assurance | **Done (P11-1 … P11-4; mTLS plan documented, implementation deferred to Phase 12)** | See “Phase 11 — status” below |
| 12 | Deployment & documentation | Not started | |

## Phase 1 deliverables

| Deliverable | Path |
|---|---|
| Requirements, MVP scope, risks, **decisions** | `docs/PRD.md` |
| Architecture (3 services, monorepo, NestJS & Next.js structure, inter-service comms, sagas, failure modes, Compose topology) | `docs/ARCHITECTURE.md` |
| Database design (schemas `core` / `billing`) | `docs/DATABASE.md` |
| ERDs (Mermaid) | `docs/ERD.md` |
| Prisma 6 schema — core | `packages/db-core/prisma/schema.prisma` |
| Prisma 6 schema — billing | `packages/db-billing/prisma/schema.prisma` |
| API contracts (public + internal) | `docs/API-CONTRACTS.md` |
| Multi-tenancy | `docs/MULTI-TENANCY.md` |
| Authentication & authorization | `docs/AUTHORIZATION.md` |
| Billing | `docs/BILLING.md` |
| Plugin architecture | `docs/PLUGIN-ARCHITECTURE.md` |
| Security | `docs/SECURITY.md` |
| Roadmap, backlog, ownership, milestones, Week 1 | `docs/DEVELOPMENT-ROADMAP.md` |
| ADRs 0001–0015 (0001 superseded by 0012) | `docs/ADRs/` |
| Shared contracts (types/constants, incl. internal APIs, events, Redis keys) | `packages/contracts/src/` |

## Decisions recorded (user, 2026-12-07)

* **≤ 3 backend services**: core-api, billing-service, worker (ADR-0012); one Postgres instance with schemas `core` and `billing`, separate Prisma projects and DB roles, no cross-service FKs (ADR-0013); internal REST with Ed25519 service tokens, mTLS-ready (ADR-0014); outbox/inbox events and choreographed sagas (ADR-0015).
* **Prisma 6.**
* Defaults adopted: Stripe USD; Chapa & ArifPay ETB; platform tax 0 % (configurable); grace 7 days / suspension 30 days; audit retention 400 days; SMTP email; no admin impersonation; API keys post-MVP; org deletion blocked with unpaid invoices; container + Docker Compose hosting. (PRD §7)

## Verification actually performed

| Check | Tool | Result |
|---|---|---|
| `packages/db-core/prisma/schema.prisma` validity | Cached Prisma CLI **7.8.0** (no network; `npx prisma@6` unavailable) on a scratch copy with the datasource `url` line removed (Prisma 7 requires URLs in `prisma.config.ts`) | **Valid** |
| `packages/db-billing/prisma/schema.prisma` validity | same method | **Valid** |
| Contracts typecheck (incl. new internal/events files) | Cached TypeScript **7.0.2**, `tsc --noEmit -p packages/contracts/tsconfig.json` (strict) | **Pass** (exit 0) |
| Validation with Prisma 6 itself | — | **Not run** (npm registry unreachable); first Phase 2 task re-validates with the pinned Prisma 6 |
| Migrations / tests | — | Not applicable yet |

## Phase 2 — Week 1 status (2026-12-07)

| Item | Status | Where |
|---|---|---|
| P2-1…P2-4 workspace, config, contracts, db-core/db-billing (Prisma 6, migrations, seeds, roles) | Done (chunk A, `87cbca1`) | `packages/*`, `infra/postgres-init` |
| P2-5…P2-8, P2-13 observability, service-kit, core-api + billing-service skeletons, service keys, internal ping | Done (chunk B, `2fa370c`) | `apps/core-api`, `apps/billing-service`, `scripts/generate-service-keys.mjs`, `e2e/` |
| P2-9, P2-10 worker (outbox relays, inbox consumers), web shell + rewrites | Done (chunk C, `9093beb`) | `apps/worker`, `apps/web` |
| P2-11 Dockerfiles + full Compose (`edge`/`internal`, migrate jobs) | Done (chunk D) | `infra/docker/*.Dockerfile`, `infra/compose/docker-compose.yml`, `infra/compose/env/`, `.dockerignore` |
| P2-12 GitHub Actions CI | Written + `actionlint` clean; **not yet executed on GitHub** (repo has no remote run yet) | `.github/workflows/ci.yml` |
| M0 verification script | Done | `scripts/m0-verify.sh` |

### Chunk D design notes

* Images: `node:22-alpine` (ships libssl3 for the Prisma musl engine; no package installs), multi-stage
  `pnpm fetch` → `pnpm install --offline` → `turbo run build --filter=<app>...` → `pnpm deploy --legacy --prod`;
  runtime = deploy output only, `USER node`, npm/corepack/yarn removed, Docker `HEALTHCHECK` on `/health/ready`
  (web: `/`). Sizes (local, arm64): core-api 498 MB, billing-service 498 MB, worker 547 MB, web 286 MB
  (Next.js `output: standalone`, enabled only via `NEXT_OUTPUT=standalone`), migrate-* 759 MB (contains the Prisma CLI + tsx).
* `migrate-core` / `migrate-billing`: one-shot, `prisma migrate deploy` as `nexus_migrator_*`, then the idempotent
  seed as the runtime role; apps depend on `service_completed_successfully`.
* Networks: `edge` = web, core-api, billing-service; `internal` = everything else + the two APIs. New optional
  service-kit setting `INTERNAL_HOST` binds the internal listener to the `<svc>.internal` alias (internal-network
  address only), so 4100/4200 refuse connections from `edge`. Web is on `edge` only (stricter than §13's
  “internal (all services)”). App containers: `read_only`, `cap_drop: ALL`, `no-new-privileges`.
* Config: committed non-secret env files `infra/compose/env/<svc>.env`; DB URLs interpolated from root `.env`;
  service keys = git-ignored `apps/<svc>/.env.local` mounted read-only at `/app/.env.local` (Compose `secrets`),
  not visible in `docker inspect`. Web rewrite targets are **build args** (Next.js bakes rewrites at build time).
* Host ports configurable: `NEXUS_WEB_PORT` (this machine: 3010, as 3000 is taken), `NEXUS_CORE_API_PORT`,
  `NEXUS_BILLING_API_PORT`. Postgres/Redis stay published on 127.0.0.1 for the host dev workflow.

### Verification actually performed (chunk D, 2026-12-07, macOS arm64, Docker 29.9.3, Compose v5.7.1)

| Check | Command | Result |
|---|---|---|
| Lint (incl. boundary rules) | `pnpm lint` | exit 0 — 20/20 tasks |
| Typecheck | `pnpm typecheck` | exit 0 — 19/19 tasks |
| Unit tests | `pnpm test` | exit 0 — config 14 pass (node:test); ui 2, web 28, observability 8, billing-service 2, core-api 3, worker 14, service-kit 44 (+1 new: internal listener bind address) |
| Format | `pnpm format:check` | “All matched files use Prettier code style!” |
| Build | `pnpm build` | exit 0 |
| Drift | `pnpm --filter @nexuscore/db-{core,billing} db:migrate:drift` | “No difference detected.” (both) |
| Integration | `pnpm test:int` (dev infra) | db-core 7, db-billing 6, core-api 11, billing-service 11, worker 3 — all pass |
| Internal e2e | `pnpm test:e2e:internal` | 13 tests, 13 pass, 0 fail |
| Workflow lint | `docker run rhysd/actionlint:1.7.7` | no findings |
| Image builds | `docker compose build` | 6/6 images built |
| Trivy 0.58.1 (`--severity HIGH,CRITICAL --ignore-unfixed`) | per image | core-api, billing-service, worker, web: **0**; migrate-core / migrate-billing: **2 HIGH** (deepmerge-ts 7.1.5 CVE-2026-40345, effect 3.21.0 CVE-2026-121707 — both via the Prisma 6 CLI) |
| pnpm audit | `pnpm audit --prod --audit-level high` | **2 high** (same two packages, path `@prisma/client>prisma>@prisma/config`); 8 total incl. dev (1 low, 5 moderate, 2 high) |
| gitleaks 8.21.2 | git history (10 commits) + new files | no leaks found |
| osv-scanner v2.0.2 | lockfile scan | **Not verified locally** — image pulled but the OSV API query did not finish within ~15 min (slow network); runs in CI |
| Fresh-volume full stack | `docker compose -p nexuscore-m0 up -d --wait` (alt. host ports) | all healthy in ~21 s; migrations applied by the jobs; `scripts/m0-verify.sh`: **0 failures** |
| Existing dev stack | `docker compose --profile observability up -d --wait` | migrate jobs “No pending migrations”, seeds idempotent; `scripts/m0-verify.sh`: **0 failures**; app containers removed afterwards, infra left running |
| Worker inbox pipeline on the fresh stack | worker container stopped, `pnpm --filter @nexuscore/worker test:int` against it | 3/3 pass |

### M0 checklist (ROADMAP §3)

| Criterion | Result | Evidence |
|---|---|---|
| postgres (2 schemas, 4 roles), redis, web, core-api, billing-service, worker up | **Pass** | `docker compose ps`: all healthy; fresh volume ran `01-schemas.sql` |
| Health green on all | **Pass** | Docker healthchecks (`/health/ready` incl. DB + Redis) healthy for all 4 apps |
| web reaches both services through rewrites | **Pass** | `GET :3010/api/health/{core,billing}/ready` → 200 `"status":"ok"`; `/internal/v1/ping` via web → 404 |
| Signed internal ping both directions | **Pass** | from inside the containers: core-api → `billing-service.internal:4200` and billing-service → `core-api.internal:4100` signed → 200 with correct caller; unsigned → 401 |
| Outbox event from each service reaches the other domain | **Pass** (relay + consumer queue) | `core.outbox_events` `organization.created` → DISPATCHED → job completed on `events.billing`; `billing` `audit.record_requested` → `events.core`. No production handlers exist yet (P3+), so no inbox row in the container run; inbox/dedupe proven by the worker integration test against the same stack |
| Both migrations apply | **Pass** | migrate jobs exit 0, “Applying migration … All migrations have been successfully applied.”; `_prisma_migrations` complete in both schemas |
| Internal ports / DB / Redis not reachable from `edge`, not published | **Pass** | probe container on `<project>_edge`: 4000/4300/3000 open; core-api:4100, billing-service:4200 → ECONNREFUSED; `*.internal`, postgres, redis, worker → ENOTFOUND; `docker compose port core-api 4100` → not published |
| CI green | **Not verified** | workflow not yet run on GitHub; expected red until the 2 HIGH Prisma-CLI findings are decided (security job: pnpm audit; docker job: Trivy on migrate-* images) |
| One trace web → billing → core, outbox → worker in Jaeger (Day 5 review) | **Not verified** | containers run with tracing off by default (`NEXUS_CONTAINER_OTLP_ENDPOINT`) |

## Phase 3 — chunk A status (2026-12-08, backend P3-1…P3-7)

| Item | Status | Where |
|---|---|---|
| P3-1 Better Auth (pinned `better-auth@1.7.29`, exact) at `/api/auth/*`: email+password, required verification, reset, session list/revoke; DB-authoritative sessions + Redis secondary storage (`ba:*`), cookie cache off; global default-deny `SessionGuard` + `@Public`; `sess:revoked:{sha256(token)}` on every ended session, `user:ver` bump on revoke-all/disable/enable | Done | `apps/core-api/src/modules/auth/**`, AUTHORIZATION §1.2 “As implemented” |
| P3-2 Mailer port + SMTP adapter (nodemailer), templates verify/reset/invite, `notification.email_requested` outbox event → worker queue `events.notifications` → consumer `notification.deliver-email` (inbox dedupe, one-time link scrubbed after send) | Done | `apps/core-api/src/modules/notifications/**`, `apps/worker/src/worker.module.ts` |
| P3-3 AuditLogsModule core: `AuditService.record(tx, …)` inside the business transaction, metadata redaction, append-only verified (update/delete rejected) | Done | `apps/core-api/src/modules/audit-logs/**` |
| P3-4 UsersModule: `GET/PATCH /api/v1/me` (platform role in response), `POST /api/v1/admin/users/:userId/disable|enable` (PLATFORM_ADMIN; disable revokes all sessions and blocks sign-in) | Done | `apps/core-api/src/modules/users/**` |
| P3-5 OrganizationsModule: `POST /orgs` (one tx: org + owner membership + owner role + audit + outbox `organization.created`), `GET/PATCH /orgs/:orgId`, slug rules, `TenantContextGuard`, `GET /me/organizations`; billing saga step `billing.org-provisioning` (billing account + default `free` subscription, `entitlements_version = 1`, outbox `subscription.status_changed` + `entitlements.changed`) | Done | `apps/core-api/src/modules/organizations/**`, `apps/billing-service/src/modules/accounts/**` |
| P3-6 Tenant scoping: `TENANT_MODELS` (db-core, db-billing) + `createTenantScopedClient` (service-kit) + `createTenantClient` / `TenantRepository` / `TransactionHost` (core-api) + `dataAccess` lint rule (core-api, billing-service) | Done | `packages/service-kit/src/tenancy/tenant-scope.ts`, `packages/config/eslint/index.mjs` |
| P3-7 Cross-tenant matrix harness generated from the Nest router | Done | `apps/core-api/src/__tests__/cross-tenant.int.test.ts` |
| Dev platform admin seed (credentials from env / git-ignored `.env.local`, never committed) | Done | `apps/core-api/src/cli/seed-platform-admin.ts` (`pnpm db:seed`) |
| P3-8 Web pages | Done (chunk B) | see “Phase 3 — chunk B status” |

### Verification actually performed (chunk A, 2026-12-08, macOS arm64, Node 22.23.1, Compose infra: postgres, redis, mailpit)

| Check | Command | Result |
|---|---|---|
| Lint (boundaries + new data-access rule) / typecheck / unit tests / build | `pnpm turbo run lint typecheck test build` | **40/40 tasks successful**. Unit: config 21 (node:test, incl. 6 new data-access lint tests), ui 2, observability 8, web 28, service-kit 54 (+10: tenant scope, session token), billing-service 2, core-api 16 (+13: resolver, slugs, templates, SMTP options, config), worker 15 (+1) |
| Integration | `pnpm test:int` | **14/14 tasks**: db-core 7, db-billing 6, core-api **33** (auth-flows 6, organizations 5, cross-tenant 7, tenant-isolation 3, rate-limit 1, internal-ping 11), billing-service 11, worker **4** (event-pipeline 3, **M1 end-to-end 1**) — all pass |
| Drift | `pnpm --filter @nexuscore/db-{core,billing} db:migrate:drift` | “No difference detected.” (both) — **no schema change / no new migration** in chunk A |
| Internal e2e | `pnpm test:e2e:internal` | 13 tests, 13 pass, 0 fail |
| Format | `pnpm format:check` | clean |
| Dependency audit | `pnpm audit --prod --audit-level high` | 2 high — the **same two** pre-existing Prisma-CLI findings (deepmerge-ts GHSA-ggr8-5vv4-36mx, effect GHSA-7589-6fvf-x4pw), now also reachable via better-auth's optional `prisma` peer; nodemailer pinned to `^10.6.4` (no advisories) |
| Dev DB | `pnpm db:seed` | seeds idempotent; dev platform admin `admin@nexuscore.local` created (password only in git-ignored `apps/core-api/.env.local`); sign-in + `GET /api/v1/me` → `platform_admin` verified against the built core-api |

Integration coverage (all against real Postgres/Redis/Mailpit): register → verification email captured in Mailpit → verify (302 + session cookie) → `/me` → login from a 2nd device → list-sessions (2) → logout (next request 401, `sess:revoked` marker present); password reset (email → token → reset; single-use; old sessions and old password rejected); single-session revoke effective on the very next request; revoke-all bumps `user:ver`; platform admin disable (sessions deleted, next request 401, sign-in `403 ACCOUNT_DISABLED`, audit row, enable restores); non-admin → `403 PLATFORM_ROLE_REQUIRED`; profile update refreshes the cached Better Auth user; org creation transaction (owner membership + owner role + audit + outbox payload + `authz:ver` key); slug rules (409 on explicit duplicate, suffix on derived duplicate, 400 reserved/invalid, body smuggling 400); permissions (member 200 GET / 403 PATCH with `meta.permission`); suspended membership → 403 `NOT_A_MEMBER` + DENIED audit row; suspended org 403; deleted org 404; AuditService rollback atomicity + redaction + append-only; tenant client two-org isolation (reads, P2025 on foreign update/delete, stamped creates, inside transactions); rate limit (4th sign-in per IP within 10 s → 429, Redis-backed). **M1 test** (`apps/worker/src/__tests__/m1-provisioning.int.test.ts`): built core-api as a child process + in-process worker → sign-up → worker delivers the verification email (Mailpit, outbox scrubbed, inbox row) → verify → create org → worker relays `organization.created` → billing account + ACTIVE `free` USD subscription + one subscription event + 2 billing outbox events; replaying the event as a new job → `duplicate`, still exactly one account/subscription/inbox row. Cross-tenant harness: routes discovered from the router (`GET`/`PATCH /api/v1/orgs/:orgId`); every tenant route decorated; no session 401; foreign org 403 `NOT_A_MEMBER`; unknown/malformed id 404 `ORGANIZATION_NOT_FOUND`; write-body smuggling 400.

### Chunk A design notes / deviations

* **No Prisma schema change** was needed: Better Auth 1.7.29 works on the existing `users/sessions/accounts/verifications` tables (ids from `uuid(7)` defaults, `generateId: false`); emails are lower-cased by Better Auth and protected by `users_email_lower_uq`.
* Tenant scoping is a typed **proxy** around a Prisma client or transaction client (`createTenantScopedClient`, service-kit) instead of `$extends`, because interactive-transaction clients cannot be extended; db packages export the DMMF-derived `TENANT_MODELS` (MULTI-TENANCY §4.1 updated).
* `PermissionsGuard` uses an **interim org-wide resolver** (owner = all core permissions, role grants, org-scoped overrides with deny precedence, no cache/scopes/modules) until P4-2/P4-3 deliver the compiled-set resolver and boot-time route check.
* Email events carry one-time links: the delivery consumer scrubs `payload.data` after sending and `events.notifications` jobs are removed on completion (failed: 24 h). A crash between SMTP accept and commit can send an email twice (at-least-once).
* Contracts (additive): Zod request schemas for organizations/profile, `Organization`, `MyOrganization`, `UserProfile`, `AdminUserStatus`, `SESSION_COOKIE_NAMES`, email templates, event `notification.email_requested` → queue `events.notifications`, `REDIS_KEYS.betterAuth`. The P2 worker pipeline test now uses `organization.updated` for its probe because `organization.created` has a real billing consumer.
* New config: core-api `BETTER_AUTH_SECRET` now **required** (`pnpm keys:generate` writes a dev value to `apps/core-api/.env.local`), `BETTER_AUTH_URL`, `AUTH_SECURE_COOKIES`, `AUTH_RATE_LIMIT_ENABLED`, `AUTH_TRUSTED_PROXIES`; worker `SMTP_URL` (required), `MAIL_FROM`, `NOTIFICATION_CONSUMER_CONCURRENCY`. CI integration job gains a Mailpit service.
* Jest on Node 22 cannot `require()` ESM natively (Node ≥ 24.9 can): the shared Jest preset transpiles Better Auth's ESM-only dependency graph with SWC; at runtime Node 22.12+ loads it via `require(esm)`.

### Open items from chunk A

1. **Image size / scan regression (needs DevOps decision):** `pnpm deploy --prod` of core-api now contains better-auth's *optional* peers resolved from the workspace (`next`, `react`, `react-dom`, `prisma` CLI) — local deploy `node_modules` 706 MB. Options: pnpm peer-resolution setting in `pnpm-workspace.yaml` (shared file, not touched) or pruning in `core-api.Dockerfile`. Docker images were **not rebuilt/scanned** in chunk A.
2. Express `trust proxy` is not configured, so audit `ip_address` is the immediate peer (web/ingress) address; Better Auth's limiter uses `X-Forwarded-For` (+ `AUTH_TRUSTED_PROXIES`).
3. Not in chunk A (later items): `GET /orgs/:orgId/context` (P4-7), Redis org cache `org:v1:{orgId}` (guard re-reads per request), API `OriginGuard` (SECURITY §3.2), billing `ensure` API + provisioning scan (P5-0), `authz_version` bump publisher usage for RBAC changes (P4).

## Phase 3 — chunk B status (2026-12-08, web P3-8)

| Item | Status | Where |
|---|---|---|
| Better Auth browser client (`better-auth/react`, pinned **1.7.29** = core-api) behind a thin wrapper that normalises `{ data, error }` into `AuthRequestError`; same-origin `/api/auth` through the rewrites | Done | `apps/web/src/lib/auth-client.ts`, `src/features/auth/auth-api.ts` |
| Pages: `/login`, `/register`, `/verify-email` (“check your inbox” + resend, landing of the email link `?status=verified`, link errors `?error=` + resend), `/forgot-password`, `/reset-password` (`?token=` / `?error=INVALID_TOKEN`) | Done | `src/app/(auth)/**`, `src/features/auth/**` |
| `/select-organization` (memberships from `GET /me/organizations`, empty state, create organization via `POST /orgs`), account header with user menu | Done | `src/app/(app)/select-organization`, `src/features/organizations/**`, `src/components/shells/account-shell.tsx` |
| Workspace `/o/[orgSlug]`: slug resolved against the caller’s memberships (404 state otherwise), header with organization switcher + user menu (sign out), sider placeholder (real navigation P9), overview from `GET /orgs/:orgId` | Done | `src/app/(app)/o/[orgSlug]/**`, `src/features/workspace/**`, `src/components/shells/dashboard-shell.tsx` |
| Route protection: Next 16 `src/proxy.ts` (cookie-presence check only, UX) → `/login?next=…` for `/o/**`, `/select-organization`, `/account/**`, `/admin/**`; client redirect on API 401; open-redirect-safe `next` handling | Done | `src/proxy.ts`, `src/lib/session-cookie.ts`, `src/lib/safe-redirect.ts` |
| After login → safe `next`, else last workspace (localStorage, re-validated against memberships), else picker | Done | `src/features/session/post-login.ts` |
| Contract error codes → UI messages (Better Auth codes + `/api/v1` envelope codes, `VALIDATION_FAILED` details → form fields, 409 slug conflict → slug field); loading / empty / error+retry states; labelled forms, `role=alert`/`status` live regions; responsive (checked at 390 px and 1280 px) | Done | `src/lib/error-messages.ts` |
| Form validation from shared Zod schemas (`@nexuscore/contracts`) via `zodRule()` | Done | `src/lib/form-rules.ts`; new additive contracts `auth/credentials.ts` |
| Playwright E2E M1 + root script `pnpm test:e2e:web` (builds apps, Playwright starts core-api, billing-service, worker and `next start` on **E2E_WEB_PORT=3100**) | Done | `apps/web/playwright.config.ts`, `apps/web/e2e/**` |
| CI job `e2e-web` (Postgres/Redis/Mailpit services, migrate, seed, keys, Chromium, Playwright; report uploaded on failure) | Written + `actionlint` clean; **not yet executed on GitHub** | `.github/workflows/ci.yml` |

### Verification actually performed (chunk B, 2026-12-08, macOS arm64, Node 22.23.1, Compose infra: postgres, redis, mailpit)

| Check | Command | Result |
|---|---|---|
| Lint / typecheck / unit tests / build (no cache) | `pnpm turbo run lint typecheck test build --force` | **40/40 tasks successful**. Unit: config 21, ui 2, observability 8, service-kit 54, billing-service 2, core-api 16, worker 15, **web 94** (+66: 15 suites — api-client, edge routes, health, safe redirect, error messages, zod form rules, proxy, post-login, auth wrapper, login / register / password-recovery / verify-email components, organization hooks, create-organization form, workspace shell incl. sign-out) |
| Boundary lint | probe file importing `@prisma/client`, `@nexuscore/db-core`, `@nexuscore/core-api/domain` from web | 3 × `no-restricted-imports` errors (rules hold); web source imports none of them |
| Format | `pnpm format:check` | clean |
| **Playwright M1** | `pnpm test:e2e:web` / `pnpm --filter @nexuscore/web test:e2e` | **1/1 passed** — 5 consecutive passes after disabling the auth rate limiter for E2E (3 back-to-back + 2 later, incl. the root script); before that change one back-to-back run failed with 429 (≈ 10 s per run). Flow: anonymous `/select-organization` → `/login?next=…` → register → “check your inbox” → sign-in before verification refused (`EMAIL_NOT_VERIFIED` + resend) → verification email delivered by the worker, read from the Mailpit API (link on the web origin `/api/auth/verify-email`) → link opened in a second browser context → “Email verified” → login → picker empty state → create organization → `/o/<derived-slug>` with switcher, overview (status `active`, role Owner) → picker → switch back → sign out → protected page redirects, `GET /api/v1/me` 401 → login again lands in the last workspace. All four servers stopped afterwards; test users/orgs (`m1-e2e-*@example.test`) remain in the dev DB |
| Workflow lint | `docker run rhysd/actionlint:1.7.7` | no findings |
| Dependency audit | `pnpm audit --prod --audit-level high` | 2 high — the same two pre-existing Prisma-CLI findings; no new advisories from the added packages |

### M1 checklist (ROADMAP §3: sign up → verify email → create org → see workspace; cross-tenant harness; billing provisioning)

| Criterion | Result | Evidence |
|---|---|---|
| Sign up → verify email → create org → see workspace (UI) | **Pass (local)** | Playwright M1 spec above |
| Cross-tenant harness passing on existing routes | **Pass (local)** | chunk A `cross-tenant.int.test.ts` (7) |
| `organization.created` provisions billing account (free plan), exactly once | **Pass (local)** | chunk A `m1-provisioning.int.test.ts`; the E2E run uses the same worker relay |
| CI green | **Not verified** | workflow (incl. new `e2e-web` job) not yet run on GitHub; security/docker jobs still expected red on the 2 Prisma-CLI findings |

### Chunk B design notes / deviations

* **Contracts (additive, shared file):** `packages/contracts/src/auth/credentials.ts` — `PASSWORD_MIN_LENGTH` (10) / `PASSWORD_MAX_LENGTH` (128) mirroring core-api's Better Auth config, `emailSchema`, `newPasswordSchema`, `signUpFormSchema`, `signInFormSchema`, `emailOnlyFormSchema`, `resetPasswordFormSchema`, `AUTH_ERROR_CODES`. No endpoint or payload change. core-api still hard-codes 10/128 (could import the constants later).
* Verification `callbackURL` = `/verify-email?status=verified` (Better Auth appends `?error=…` on failure); reset `redirectTo` = `/reset-password`. Only relative paths are sent (accepted by Better Auth's origin check).
* Proxy is an optimistic cookie-presence check (Next 16 guidance); it does not redirect signed-in users away from `/login` to avoid loops with a stale/revoked cookie. Authorization stays in the API.
* Workspace bootstrap resolves slug → org id through `GET /me/organizations` until `GET /orgs/:orgId/context` exists (P4-7).
* E2E: core-api runs with `AUTH_RATE_LIMIT_ENABLED=false` (overridable via `E2E_AUTH_RATE_LIMIT=true`) — back-to-back local runs hit the real per-IP sign-in limiter (the UI correctly showed “Too many attempts”); the limiter keeps its own integration test. core-api/billing-service ports stay 4000/4300 because rewrite targets are baked at build time; only the web port is configurable.
* New web deps: `better-auth@1.7.29`, `zod@^4.6.7` (already in the workspace); dev: `@playwright/test@~1.65.2`, `jest-environment-jsdom@^30.5.2`, `@testing-library/{react,dom,user-event,jest-dom}`. Web Jest now also runs `*.test.tsx` (SWC TSX transform; jsdom per file via docblock). Root `.gitignore` gains Playwright output dirs; root `package.json` gains `test:e2e:web`.

## Phase 4 — chunk A status (2026-12-08, backend P4-1…P4-7, P4-9, P4-10)

| Item | Status | Where |
|---|---|---|
| P4-1 Permission catalog + system roles + grants seed: seed now also **prunes stale core grants** of system roles and bumps every org's `authz_version` when the catalog/grants changed (idempotent: second run `changed=0`) | Done | `packages/db-core/prisma/seed.ts` |
| P4-2 Resolver: pure `compilePermissionSet` (core) + shared pure `evaluatePermission` (service-kit `authz-evaluator`), Redis compiled-set cache `authz:v1:{org}:{membership}:{authzVersion}` + catalog cache `authz:mods:v1:…`, request memo; `AuthzChangeService` (authz_version++ first → row lock, outbox `authorization.changed`, post-commit `authz:ver`) on every RBAC / membership change; worker backup consumer `authorization.publish-version`. **Interim resolver removed** (`permission-resolver.ts` + its test) | Done | `apps/core-api/src/modules/authorization/**`, `packages/service-kit/src/authz/**`, `apps/core-api/src/domain/authz-version-sync.handler.ts` |
| P4-3 `PermissionsGuard` (ALL / ANY / resource-scoped / `@MemberOnly`, privileged-denial audit), decorators moved to service-kit (core re-exports), **boot-time check** `TenantRouteCheckModule` — startup fails on an undecorated `:orgId` route | Done | `packages/service-kit/src/authz/authz-decorators.ts`, `tenant-route-check.module.ts` |
| P4-4 MembershipsModule: list [page] (`q`, `status`, `roleId`, `sort`), detail (+ overrides), suspend / reactivate / remove / leave, last-owner + owner-only + self rules; removal deletes grants, emits `membership.removed`, access ends on the next request | Done | `apps/core-api/src/modules/memberships/**` |
| P4-5 InvitationsModule: create / list / resend (token rotation) / revoke, public preview (rate-limited), accept (verified + email-bound, single use, re-join of removed members) / decline; invite email via the existing outbox → worker → SMTP pipeline; worker `tenancy` queue job `invitation.expire-scan` | Done | `apps/core-api/src/modules/invitations/**`, `apps/core-api/src/domain/jobs/invitation-expiry.ts`, `apps/worker/src/{worker.module,queues/*}.ts` |
| P4-6 RolesModule (custom roles CRUD, delete with `reassignToRoleId`, scoped assignments) + PermissionsModule (catalog, ALLOW/DENY overrides with scope + expiry); `AccessPolicy` anti-escalation | Done | `apps/core-api/src/modules/{roles,permissions}/**`, `authorization/application/access-policy.service.ts` |
| P4-7 `GET /orgs/:orgId/context` (permissions part) + `GET …/members/:membershipId/effective-permissions` explain view | Done | `organizations.service.ts`, `memberships.controller.ts` |
| P4-9 SECURITY §4 #2–#6 integration tests; cross-tenant harness extended to all 27 tenant routes with org-B resources of every kind | Done | `apps/core-api/src/__tests__/rbac-security.int.test.ts`, `cross-tenant.int.test.ts` |
| P4-10 core internal APIs `authz/resolve`, organization summary, usage gauges, billing contacts (scopes per `INTERNAL_SCOPE_MATRIX`); Redis `authz:ver` / `user:ver` / `sess:revoked` (writers existed since P3; `authz:ver` now on every RBAC change); **billing-service `PrincipalModule`** (global default-deny `PrincipalGuard`, 60 s version-keyed principal cache, fail-closed 503, `billing.manage` denial → `audit.record_requested`) | Done | `apps/core-api/src/internal/core-internal.controller.ts`, `organizations/application/organization-internal.service.ts`, `apps/billing-service/src/modules/principal/**` |
| P4-8 Web (members, invitations, roles, permission matrix, acceptance page, PermissionGate) | Done in chunk B | see “Phase 4 — chunk B status” |

### Verification actually performed (chunk A, 2026-12-08, macOS arm64, Node 22, Compose infra: postgres, redis, mailpit)

| Check | Command | Result |
|---|---|---|
| Lint / typecheck / unit tests / build (no cache) | `pnpm turbo run lint typecheck test build --force` | **40/40 tasks successful**. Unit: config 21, ui 2, observability 8, web 94, service-kit **78** (+24: evaluator deny precedence over all org/resource/ancestor combinations, default deny, accessible scopes, TTL, route scanning, **Nest app with an undecorated tenant route fails `init()`**), billing-service 2, core-api **18** (−6 interim resolver tests removed, +8 compiled-set/explain tests), worker 15 |
| Format | `pnpm format:check` | clean |
| Integration | `pnpm test:int` | **14/14 tasks**: db-core 7, db-billing 6, core-api **70** (auth-flows 6, organizations 5, cross-tenant 7, tenant-isolation 3, rate-limit 1, internal-ping 11, **rbac-security 20, rbac-flows 13, internal-authz 4**), billing-service **20** (internal-ping 11, **principal 9**), worker **6** (event-pipeline 3, M1 1, **tenancy-jobs 2**) — all pass |
| Drift | `pnpm --filter @nexuscore/db-{core,billing} db:migrate:drift` | “No difference detected.” (both) — **no schema change, no new migration** |
| Internal e2e | `pnpm test:e2e:internal` | 13 tests, 13 pass, 0 fail |
| Playwright M1 | `pnpm test:e2e:web` (and once more via `pnpm --filter @nexuscore/web test:e2e`) | 1/1 passed both times; all servers stopped afterwards (ports 3100/4000/4100/4200/4300/4400 free) |
| Seed | `pnpm db:seed` (twice for db-core) | idempotent: `permissions=19 systemRoles=4 … changed=0 orgAuthzBumped=0`; dev DB migrated + seeded |
| Dependency audit | `pnpm audit --prod --audit-level high` | 2 high — the **same two** pre-existing Prisma-CLI findings (deepmerge-ts, effect); no dependency added |

SECURITY §4 coverage (all against real Postgres/Redis): **#2** member of A → 403 `NOT_A_MEMBER` on B's `/`, `/context`, `/members`, `/roles`, `/permissions`, `/invitations`; B's slug as id → 404; `/me/organizations` lists own orgs only; denials audited. **#3** admin creates a role with `billing.manage` → 422 `PRIVILEGE_ESCALATION` (no row); adding it via PUT or an ALLOW override → 422, DENY override allowed; member self-assign → 403, admin self-assign → 422 `self_modification`; non-owner assigns / invites the owner role → 422 `owner_only`; admin suspend/remove owner → 422; system role PATCH/PUT/DELETE → 409; override on owner → 422; privileged denials audited `DENIED`. **#4** generated from the router: a role-less ACTIVE member gets 403 `PERMISSION_DENIED` on **every** `@RequirePermissions` tenant route (> 20), `/context` (MemberOnly) 200 with `permissions: []`; DENY override beats the member role grant and its removal restores access on the next request; boot failure on an undecorated route (unit). **#5** removal mid-session: authz_version +1 in DB and `authz:ver` published, next core request 403 on `/members`, `/context`, `/`, compiled set of the old version never reused, `/internal/v1/authz/resolve` → `membership: null`, grants deleted, `membership.removed` + `authorization.changed` outbox rows; suspended → 403 then reactivated → 200; role change effective on the next request; sign-out → `sess:revoked` + resolve `authenticated: false`; **billing side** (principal.int): cached principal reused until `authz:ver` changes, then re-resolved → 403 `NOT_A_MEMBER`; `user:ver` bump → re-resolve; `sess:revoked` → 401 without calling core; core down + no cache → 503. **#6** accept after expiry → 410 (row → EXPIRED, preview 410); two concurrent accepts → exactly one 200 + one 410, one membership; third → 410; old token after resend → 410, new works; different verified email → 403 `invitation_email_mismatch`; revoked → 410; unknown token → 410; only the SHA-256 hash is stored.

### Chunk A design notes / deviations

* **No Prisma schema change.** Decline has no `DECLINED` enum value: a declined invitation is `REVOKED` with `revoked_by_id` = invitee and audit action `invitation.declined`. `invitations.ttl_days` comes from core-api env `INVITATION_TTL_DAYS` (default 7) until the settings registry (P7).
* **Contracts (additive, shared files):** `auth/rbac.ts` (Zod request schemas + `Member`, `MemberDetail`, `MemberRoleAssignment`, `PermissionOverride`, `Invitation`, `InvitationPreview`, `AcceptInvitationResponse`, `Role`, `PermissionDefinition`, `RBAC_RULES`, `emptyCommandRequestSchema`), `AccessibleScopes`, `resolvePrincipalRequestSchema`, event payload types (`MembershipCreated/Removed`, `InvitationCreated/Accepted`), `EVENT_SUBSCRIPTIONS['authorization.changed']`, `REDIS_KEYS.authzCatalog / billingPrincipalUser / rateLimit`, `CACHE_TTL_SECONDS.authzCatalog`. **Widened:** `OrganizationContext.entitlements` is now `EntitlementSnapshot | null` (null until P5-3; noted in API-CONTRACTS §6.5).
* Command routes without input (`reactivate`, `resend`, `leave`) take a strict empty body so a smuggled `organizationId` → 400 (harness rule). The cross-tenant “foreign resource id” check now accepts 400 for write probes whose empty body fails validation first, requires 404 for every GET/DELETE, and asserts B's rows are untouched.
* Entitlement gates are **not** enforced yet: `limit.members` on invite / accept / reactivate (P5-4) and `flag.custom_roles` on role writes (P5-3) — marked in code.
* Owner-only scope: an admin cannot suspend / reactivate / remove an owner membership (422 `owner_only`), an extension of §6.2 to keep owners out of non-owner reach.
* Grant ceiling on `PUT roles/:id/permissions` checks only **added** keys (removing grants never escalates).
* Billing principal cache keys use the versions read from Redis **at request time** (missing key → `0`); a Redis error on that read → 503 (fail closed). `CORE_INTERNAL_CLIENT` refusals (4xx) are also surfaced as 503.
* billing-service's internal ping controller is now `@Public()` (the new global PrincipalGuard otherwise applies).
* New config: core-api `INVITATION_TTL_DAYS`, `INVITATION_PREVIEW_RATE_LIMIT`; worker `INVITATION_EXPIRY_SCAN_INTERVAL_MS` (documented in `.env.example`).

### Open items from chunk A

1. ~~P4-8 web (chunk B), then M2 sign-off~~ — done in chunk B (local); CI sign-off pending.
2. billing-service platform-admin principal path (§10 step 6) and real billing routes (P5-0+); the PrincipalGuard is proven with a probe controller + a stub core that verifies service tokens — no cross-process core↔billing authorization e2e yet.
3. `override.expire-scan` job (ARCHITECTURE §9) not implemented — expired overrides are already ignored by the resolver and caches never outlive `nextExpiry`; the job would only clean rows.
4. Module install/activate `authz_version` bumps and module permissions in the catalog arrive with P8 (catalog query already includes permissions of ACTIVE modules).
5. CI not run on GitHub (unchanged).

## Phase 4 — chunk B status (2026-12-08, web P4-8)

| Item | Status | Where |
|---|---|---|
| Workspace bootstrap switched to `GET /orgs/:orgId/context` (slug → id still via `GET /me/organizations`; context revalidated on every workspace mount); `useWorkspace()` exposes `{ organization, context }` (membership, effective `permissions`, `scopedPermissions`); lost membership (403 `NOT_A_MEMBER` / 404) renders “Organization not found” | Done | `src/features/workspace/{workspace-shell,workspace-context}.tsx`, `features/organizations/api.ts` (`useOrganizationContext`, `useLeaveOrganization`) |
| `checkPermission` (all / any / resource-scoped), `usePermission`, `<PermissionGate>` (hide, fallback, or render-prop to disable), `<RequirePermission>` page gate (403 result before any query runs) — UX only, API enforces | Done | `src/features/authorization/**` |
| Sider navigation (Overview, Members `members.read`, Invitations `members.read`, Roles & permissions `roles.read`) generated from the effective permissions (full navigation: P9) | Done | `features/workspace/workspace-nav.tsx` |
| Members page `/o/[slug]/members`: paged table (server pagination + sort on name / joined), search `q`, status and role filters, suspend (optional reason) / reactivate / remove with confirmation, leave organization; actions hidden without `members.update` / `members.delete`, never on the caller's own row, owners protected from non-owners; RBAC errors (last owner, owner-only, self-modification, …) surfaced | Done | `features/members/members-page.tsx` |
| Member access drawer (`roles.read`): role assignments (assign incl. resource scope when the role's permissions declare scopable types; unassign), ALLOW / DENY overrides with scope, reason and expiry (`datetime-local` → ISO), effective-permissions **explain view** (org-wide keys, scoped grants/denies, sources); read-only for self, without `roles.assign`, for owner targets of non-owners; no overrides on owners | Done | `features/members/member-access-drawer.tsx` |
| Invitations page `/o/[slug]/invitations`: list (status filter, default `pending`, paged), invite modal (email, roles — `member` preselected, `owner` only for owners, non-member roles need `roles.assign`, optional message), resend (old link dies), revoke | Done | `features/invitations/invitations-page.tsx` |
| Public acceptance page **`/invitations/[token]`** (the email link `${APP_URL}/invitations/{token}`): preview (org, inviter, masked email, expiry) · anonymous → “Sign in to accept” / “Create an account” with `?next=` back to the invitation, carried **through the email-verification link** (`callbackURL=/verify-email?status=verified&next=…`, resend keeps it) · signed in → accept (→ new workspace) / decline · `invitation_email_mismatch` → explanation + “Switch account” (sign out → login with `next`) · `already_member`, 410 expired/revoked/used states · `referrer: no-referrer` | Done | `features/invitations/accept-invitation.tsx`, `app/(auth)/invitations/[token]/page.tsx`, `features/auth/*` |
| Roles page `/o/[slug]/roles`: system roles view-only, custom role create / edit (name, description via PATCH; permissions via PUT — only changed parts sent) / delete with optional `reassignToRoleId`; permission matrix grouped by catalog group with namespace badges and per-group select-all; keys the editor does not hold cannot be **added** (tooltip; removing is always possible) | Done | `features/roles/{roles-page,role-editor,permission-matrix}.tsx` |
| Error codes → messages: `meta.rule` first (`last_owner`, `owner_only`, `self_modification`, `owner_override`, `system_role_immutable`, `unknown_permission`, `unknown_role`, `invalid_scope`, `invitation_email_mismatch`, `already_member`), then codes (`PRIVILEGE_ESCALATION` incl. `meta.permission`, `BUSINESS_RULE_VIOLATION`, `INVITATION_EXPIRED`, `INVALID_STATE_TRANSITION`, `NOT_FOUND`, `LIMIT_EXCEEDED`, `ENTITLEMENT_REQUIRED`); per-call wording overrides (e.g. CONFLICT on invite / role key) | Done | `src/lib/error-messages.ts` |
| Mutations on `/orgs/:orgId/**` invalidate the org's whole query prefix (incl. the caller's own `/context`) after success and after 403/404 | Done | `features/workspace/use-tenant-mutation.ts`, `lib/query-keys.ts` (`tenant.*`) |
| Playwright **M2** spec + CI `e2e-web` runs M1 + M2 (job renamed) | Done (CI not executed on GitHub) | `apps/web/e2e/m2-team-rbac.spec.ts`, `.github/workflows/ci.yml` |

### Verification actually performed (chunk B, 2026-12-08, macOS arm64, Node 22, Compose infra: postgres, redis, mailpit)

| Check | Command | Result |
|---|---|---|
| Lint / typecheck / unit tests / build (no cache) | `pnpm turbo run lint typecheck test build --force` | **40/40 tasks successful**. Unit: ui 2, observability 8, service-kit 78, billing-service 2, core-api 18, worker 15, **web 142** (+48; 23 suites — new: permission checks, PermissionGate / RequirePermission, workspace shell from `/context` + gated nav + lost membership, members page (actions by permission, filters, suspend, remove, leave + last-owner), member access drawer (assign, escalation message, override with expiry, self read-only, explain view), invitations page (invitable roles, create, duplicate, resend/revoke, read-only), acceptance page (anonymous links with `next`, accept → workspace, email mismatch → switch account, decline, 410), permission matrix (grouping, select-all, grant ceiling, read-only), roles page (system view-only, create, partial save + escalation, delete with reassignment, no `roles.manage`), `next` through sign-up / verification / login, rule messages) |
| Format | `pnpm format:check` | clean |
| Boundary lint | probe file in web importing `@prisma/client`, `@nexuscore/db-core`, `@nexuscore/core-api/domain` | 3 × `no-restricted-imports` errors (rules hold); probe removed; web source imports none of them |
| **Playwright M1 + M2** | `pnpm test:e2e:web` (builds web, core-api, billing-service, worker), then `pnpm --filter @nexuscore/web test:e2e` repeatedly | **2/2 passed** — 4 passing runs of the M1+M2 suite before the 390 px step was added, and 3 consecutive passing runs of the final spec (M1 ≈ 4–5 s, M2 ≈ 10 s). Earlier iterations: (1) M1 failed because the login page carried `?next=/select-organization` into sign-up → fixed by carrying only invitation targets (`registrationNextPath`); (2) the new phone-width check caught a transient overflow while the sider collapses after hydration → the check now waits for the layout to settle. All servers stopped afterwards (ports 3100/4000/4100/4200/4300/4400 free); test users/orgs (`m1-e2e-*`, `m2-owner-*`, `m2-invitee-*@example.test`) remain in the dev DB |
| Workflow lint | `docker run rhysd/actionlint:1.7.7` | no findings |
| Seed | `pnpm db:seed` | `permissions=19 systemRoles=4 rolePermissions=57 changed=0 orgAuthzBumped=0` (dev DB migrated + seeded) |

M2 Playwright flow (two browser contexts, real services): owner registers → verifies (Mailpit link) → creates org → all four nav entries → creates custom role “Support <id>” (`organization.read`, `members.read`, `members.create`, `roles.read`; key auto-derived) → invites the invitee (member role preselected) → invitation email delivered by the worker (link `/invitations/<token>` on the web origin) → invitee opens it anonymously (preview with inviter) → “Create an account” → register → verification email → link → “Continue” returns to the invitation → accept → lands in `/o/<slug>` → gated UI: Members + Invitations visible, Roles hidden, no Suspend/Remove/Access buttons, no “Invite member”; API `POST …/invitations` → **403 `PERMISSION_DENIED`** → owner assigns the custom role in the access drawer, explain view shows `members.create` + `roles.read` → invitee reloads: Roles nav + “Invite member” appear, roles view-only (no “Create role”), “Access” offered but no “Remove”; API `POST …/roles` → **403 `PERMISSION_DENIED`** → members / invitations / roles pages have no horizontal scroll at 390 px → owner removes the invitee → invitee reload shows “Organization not found”, `GET …/context` → **403 `NOT_A_MEMBER`**.

### M2 checklist (ROADMAP §3: invite → accept → assign roles/overrides → permission-gated UI and API; security tests #2–#6 green)

| Criterion | Result | Evidence |
|---|---|---|
| Invite → accept → assign roles → permission-gated UI and API (UI) | **Pass (local)** | Playwright M2 above |
| Overrides (allow/deny, scope, expiry) through the UI | **Pass (unit / component)**; API side covered by chunk A integration tests | `member-access-drawer.test.tsx`; `rbac-flows.int.test.ts` |
| SECURITY §4 #2–#6 | **Pass (local)** | chunk A `rbac-security.int.test.ts`, `cross-tenant.int.test.ts` (not re-run in chunk B — no backend change) |
| CI green | **Not verified** | workflow not yet run on GitHub |

### Chunk B design notes / deviations

* **No backend, contract, schema or dependency change.** Only web code, the M2 spec, the CI job name/step and this file.
* Acceptance route is **`/invitations/[token]`** (matches the link core-api already sends, AUTHORIZATION §1.4), not `/invite/[token]`. It is public (not in the proxy matcher) and lives in the `(auth)` group.
* Sign-up keeps a safe `next` only when it comes from an invitation page (`registrationNextPath`); other `next` targets stay on the login page (keeps M1 behaviour: new accounts land on the picker).
* Overview no longer calls `GET /orgs/:orgId` without `organization.read` (falls back to the context's organization summary).
* Inviting requires `roles.read` in the UI as well (to list roles for `roleIds`); the button is disabled with a tooltip otherwise.
* Override expiry uses a native `datetime-local` input (no direct `dayjs` dependency in web).
* Role lists are loaded as one page of 100 (`PAGE_SIZE_MAX`) for selects and the roles table — fine for MVP custom-role counts; paging the roles table is a P9 item if needed.
* Entitlement gating (`flag.custom_roles`, `limit.members`) is not reflected in the UI yet (`/context.entitlements` is `null` until P5-3); API answers `ENTITLEMENT_REQUIRED` / `LIMIT_EXCEEDED` already have messages.
* jsdom test setup gains a `getComputedStyle(el, pseudo)` shim (Ant Design drawers/modals).

### Open items from chunk B

1. Run CI on GitHub (`e2e-web` now runs M1 + M2) and record the result.
2. P9: full navigation (modules + org configuration), member detail page, paging of the roles table, entitlement-aware gating once `/context.entitlements` is populated (P5-3).

## Phase 5 — chunk A status (2026-12-08, backend)

| Item | Status |
|---|---|
| P5-0 `ensure` (internal + admin), shared `AccountProvisioningService` (consumer, ensure, scan), worker `billing.provisioning-scan` (updates core mirror); platform-admin path in `PrincipalGuard` (§10 step 6, `@PlatformRoles`, default deny on `/admin/*`) | Done |
| P5-1 `GET /public/plans`, `GET /orgs/:orgId/billing/plans`, admin `GET /admin/billing/plans|features|subscriptions`, entitlement overrides PUT/DELETE | Done |
| P5-1 admin plan/price/plan-entitlement **write** CRUD, FeatureCatalogSync | **Not done** (request schemas exist in `contracts/billing/api.ts`) |
| P5-2 pure `SubscriptionStateMachine`, `SubscriptionTransitions` (optimistic version, `subscription_events`, outbox status/plan events, `audit.record_requested`), admin manual transition | Done |
| P5-3 `EntitlementsService` + `GET /internal/v1/entitlements/:orgId` (fallback for unknown orgs), `EntitlementChangeService` (account lock, version bump, `entitlements.changed`, post-commit `ent:ver` set-if-greater); core `EntitlementsClient` (max(ent:ver, mirror), `ent:v1` 10 min, `ent:lkg` 24 h, reads degrade, writes fail closed 503), `EntitlementGuard` + `@RequireFeature`, `/context` entitlements/subscription/`entitlementsDegraded`; core consumers `entitlements.mirror`, `audit.ingest` (minimal P7-1 slice) | Done |
| P5-4 `limit.members` (ACTIVE + live PENDING invitations, advisory lock) on invite / accept / reactivate; `flag.custom_roles` on role create / rename / permissions; usage-gauges aligned with BILLING §6.1 | Done |
| P5-5 UsageModule (consume, flush job, usage endpoints, `meter.api_requests` interceptor) | **Not done** — only `UsageMeter` + key parser in service-kit |
| P5-6 trial (once, replaces free), change-plan without payment (paid → 422 `payment_required`), downgrade scheduling + over-limit 422, cancel now / at period end, resume, fallback plan; worker `billing.lifecycle` scans (trial expiry, period end, grace 7 d, suspension 30 d, override expiry) | Done (checkout: Phase 6) |
| P5-8 SECURITY #8 + failure modes | Done: core `entitlements-security.int.test.ts` (5), billing `billing-lifecycle.int.test.ts` (7), billing `subscription-domain.test.ts` (8 unit) |

Verification (2026-12-08): `pnpm turbo run lint typecheck test build` 40/40; `pnpm test:int` all pass (db-core 7, db-billing 6, billing-service 27, core-api 75, worker 6); `pnpm test:e2e:internal` 13/13; `pnpm test:e2e:web` 2/2 (M2 now starts a Starter trial via the API before creating a custom role); drift clean (no schema change); seeds idempotent.

Deviations: no Idempotency-Key enforcement (P6-2); hard meters not enforced (P5-5 open); core test harness runs a signed billing stub (unlimited snapshot) by default; existing tests adjusted for the new audit/outbox consumers and one non-deterministic `findFirst`.

## Phase 5 — chunk B status (2026-12-09…11, one feature branch per item)

| Item | Branch | State |
|---|---|---|
| P5-1 admin plan/price/entitlement CRUD + admin list `includeInactive` | `feat/billing-admin-plans` | Merged (PR #4) |
| P5-1 FeatureCatalogSync (empty bundled manifest list until Phase 8) | `feat/billing-feature-catalog-sync` | Pushed, PR pending |
| P5-5 usage metering, flush job, usage endpoints, request meter | `feat/billing-usage-metering` | Merged (PR #2) |
| P5-5 internal `POST /internal/v1/usage/consume` (`usage:write` scope) | `feat/billing-internal-usage-consume` | Pushed, PR pending |
| P5-5 request-meter tests + fix: metering capped at 100 ms so it never stalls requests | `test/core-api-request-meter` | Pushed, PR pending |
| P5-7 web pricing page, billing overview, plan change | `feat/web-billing-overview` | Merged (PR #3) |
| P5-7 web usage view | `feat/web-usage-view` | Pushed, PR pending |
| P5-8 subscription-bypass + billing-down tests (no bugs found) | `test/billing-security-failure-modes` | Pushed, PR pending |

## Phase 6 — status

| Item | Branch | State |
|---|---|---|
| P6-1 invoices: drafts, finalise, gap-free numbering, tax (default 0%), void, org list/detail | `feat/billing-invoices` | Pushed, PR pending |
| P6-1 admin invoice void endpoint | `feat/billing-admin-invoice-void` (stacked on invoices) | Pushed, PR pending |
| P6-1 invoice PDF on `invoice.finalized` (local store, `INVOICE_PDF_DIR`) | `feat/worker-invoice-pdf-job` (stacked on invoices) | Pushed, PR pending |
| P6-2 payments core: provider registry, `applyResult`, Idempotency-Key, invoice pay endpoint | `feat/billing-payments-core` (stacked on invoices) | Pushed, PR pending |
| P6-3 webhook pipeline (verify, dedupe, inline process, admin replay) and admin refunds | main | Done |
| P6-4…P6-6 Stripe, Chapa, ArifPay adapters (ArifPay notify-token auth) | main | Done (mocked HTTP only) |
| P6-7 checkout and change-plan with negative PRORATION lines | main | Done |
| P6-8 renewal, collection and reconciliation scans | main | Done |
| P6-9 web billing tabs, invoice detail, checkout return page, payment methods | main | Done |
| P6-10 security test #7 and provider-failure tests (`payments-security.int.test.ts`), BILLING.md update | main | Done |

**Phase 6 known gaps:** no real-provider sandbox tests; ArifPay field shapes unverified; Stripe off-session saved-method charging TODO; refund webhooks not processed; `POST payments/:id/verify` not implemented; invoice PDFs served directly (no signed URL).

**Open decisions:**
- DECIDED (P6-7): proration credits are negative `PRORATION` items; migration `20261216090000_invoice_items_allow_negative_proration` relaxes `invoice_items_amount_ck`.
- The fake payment provider is registered for stripe/chapa outside production; staging must run with production config.

## Phase 7 — status (2026-12-18, committed directly on main)

| Item | State |
|---|---|
| P7-1 audit query API (filters, cursor, detail), admin cross-org view (itself audited), CSV export gated by `flag.audit_export`, `notification.requested` consumer, 400-day retention (trigger allows purge only for rows > 365 days inside a purge transaction) | Done |
| P7-2 settings registry (contracts) + org / personal / platform settings APIs, audited changes, seeded platform defaults | Done |
| P7-3 notification center, per-type × channel preferences, email delivery tracking, `platform.signup_enabled` enforced at sign-up | Done |
| P7-4 web: audit viewer + export, org settings, personal settings (locale, theme, preferences, sessions), notification bell | Done |

**Known gaps:** `security.require_2fa` stored but unenforced (no 2FA until post-MVP); theme saved but not applied; no "role changed" notification (event has no target user); audit export CSV only, status polled; API-CONTRACTS not yet updated for audit export paths; no browser/e2e run of the Phase 7 pages.

## Phase 8 — status (2026-12-21, committed directly on main)

| Item | State |
|---|---|
| P8-1…P8-4 module registry sync, installation lifecycle (install / activate / configure / deactivate / uninstall, hooks, entitlement-loss deactivation), module route host with `ModuleActiveGuard` | Done (`module-installations.int.test.ts`, `module-host.int.test.ts`) |
| P8-5 web: marketplace, installed modules, configuration auto-form, module route host and workspace nav entries, with unit tests | Done |
| P8-6 security test #9 “Unauthorized module installation” — `apps/core-api/src/__tests__/module-security.int.test.ts` (8 tests): audited DENIED on member install/uninstall, DENY override beats role grant, `modules.manage` without `modules.install`, missing entitlement / dependency / platform-disabled module, route states (404 / `MODULE_NOT_ACTIVE` / `ENTITLEMENT_REQUIRED`), cross-tenant, module-permission grant ceiling. No product bug found | Done |

## Phase 9 — status (2026-12-21)

| Item | State |
|---|---|
| P9-1 web: organization overview dashboard (plan/subscription, usage vs limits, members, latest invoices, modules, recent activity — each card gated by `/context` permissions, with skeleton / empty / error+retry states) and the dashboard widgets extension point (`features/modules/widget-registry.ts` `MODULE_WIDGETS`, rendered only for modules `active` in `/context`, per-widget error boundary), with unit tests | Done |
| P9-2a backend for the platform admin area (web UI is P9-2b). core-api: `GET /admin/organizations[/:organizationId]`, `POST …/suspend` (reason required) and `…/reactivate` (org status + `suspended_at/reason`, audit `platform.organization_*`, outbox `organization.status_changed`; enforced per request so tenant routes answer 403 `ORGANIZATION_SUSPENDED` at once), `GET /admin/users[/:userId]` (search, status/role filters, memberships) next to the existing disable/enable, `PATCH /admin/modules/:moduleKey` (platform-wide `active\|deprecated\|disabled`, audit `platform.module_status_changed`, `platformEnabled` flag on the registry list). billing-service: `GET /admin/billing/payments[/:id]` and `GET /admin/billing/invoices[/:id]` (cross-tenant, filters, page envelope). Reused unchanged: plans/prices/entitlements/archive, subscriptions list + transition, refund, invoice void, `/admin/settings`, `/admin/audit-logs`, user disable/enable. Contracts: `packages/contracts/src/admin/admin.ts` + admin payment/invoice schemas/views in `billing/api.ts`. Integration tests: `admin-platform.int.test.ts` (core, 9) and `admin-billing.int.test.ts` (billing, 7): 403 matrix for non-admins on every admin route, support read-only, filters/validation, audits | Done |
| P9-2b web: platform administration area `/admin/**` (`apps/web/src/features/admin`). Gate: `RequirePlatformRole` reads `platformRole` from `GET /me` (`user` → 403 page, nothing of the area mounts); `platform_support` is read-only (mutation buttons are not rendered, settings form disabled), `platform_admin` mutates; the API remains the enforcement. Own sider layout (`AdminShell`/`AdminNav`) and a "Platform administration" entry in the user menu for platform users. Pages: Organizations (search/status filter, paged table, detail drawer with installed modules, suspend with required reason, reactivate with confirm), Users (search/status/role filters, detail with memberships, disable/enable with confirm), Plans (list incl. archived, create/edit/archive-restore, add price; idempotency keys on create/add price), Subscriptions (status/plan/org filters), Payments (filters, detail), Invoices (filters, detail with items, void with optional reason for open unpaid invoices), Modules (registry, `platformEnabled`, active/deprecated/disabled switch with confirm), Platform settings (registry form), Activity (platform audit log, cursor + filters). TanStack Query hooks + `queryKeys.admin`; every admin mutation invalidates `['admin']`. 27 new tests in 5 files (access gating, support read-only, suspend/reactivate, module switch, list pages rows/empty/error, user-menu link) | Done |
| P9-3 web: accessibility, responsive and state-consistency pass. Checked every route/feature: single `h1` per page (page titles were h2/h3 → `h1`; drawer sections h5 → h3), `main` landmark + skip-to-content link in all four shells (dashboard shell had a nested `main`, fixed), `nav` with label, sider collapses below `lg` with a labelled toggle button (`aria-expanded`/`aria-controls`; the unlabelled antd zero-width trigger is gone) and overlays instead of pushing content at 375px, global `:focus-visible` outline, tables all have `aria-label` + `scroll x` + empty text (11 were missing), no antd `List`, no antd deprecation warnings in test output (`Alert title`, `Spin description`, Drawer `size` were already migrated), status tags carry text. Shared `components/query-state.tsx` (`QueryError` = `role=alert` + Retry; `LoadingSkeleton` = `role=status`, `aria-busy`, hidden skeleton so antd's empty `h3` is not announced) adopted in ~25 files (billing views, settings, admin, dashboard cards, drawers, notifications), admin-ui re-exports it. Added `jest-axe` + `@types/jest-axe` (devDeps) and `src/__tests__/a11y.test.tsx` (7 axe tests: sign-in, org dashboard, billing, members, marketplace, admin payments, dashboard shell landmarks/skip link) | Done |
| P9-4 Playwright critical flows (QA) in `apps/web/e2e` (reuses the M1/M2 harness: real core-api, billing-service, worker, Postgres, Redis, Mailpit; root `pnpm e2e` = `pnpm test:e2e:web`; docs in `e2e/README.md`; helpers in `e2e/support/{flows,admin-credentials,mailpit}.ts`; role/label locators, no sleeps, trace + screenshot on failure). Four independent specs, each with its own users/orgs: `p9-signup-org-invite` (signup → Mailpit verification → org → invite → second user signs in and accepts → sees org/member), `p9-billing-checkout` (owner changes Free → Business: real checkout through billing-service's built-in `FakePaymentProvider` (non-prod only, already existing) → pending invoice → return page shows the processing state → signed fake `payment.succeeded` webhook posted to billing-service → return page "Payment received", plan current, invoice paid; forged signature rejected), `p9-module-install` (catalog, empty state, installed list, nav, unknown module → 404; the install → active test is skipped: registry is empty until Phase 10), `p9-admin-smoke` (seeded platform admin lists, suspends and reactivates the spec's org, suspension enforced at once for members; ordinary user gets the 403 page; admin test skipped when no `SEED_PLATFORM_ADMIN_*`/`E2E_ADMIN_*` credentials). CI: the existing `e2e-web` job now seeds a random throwaway platform admin and runs the new specs. Local run 2× against the real stack: 7 passed, 1 skipped (module install), M1/M2 unchanged. No product bugs found | Done |

**Known gaps:** no module contributes widgets yet (registry empty until Phase 10); the web app has its own widget types mirroring `WebWidgetDefinition` (no `@nexuscore/plugin-sdk` dependency, eager components only); the activity card loads the audit page size (25) and shows 5; no browser run of the dashboard. P9-2b: no browser run of the admin area; detail views are drawers (no deep-linkable `/admin/organizations/:id` routes); not in the UI: plan entitlement editing, price deactivation, entitlement overrides, subscription manual transition, refund / reconcile / manual payment, platform-role change, module registry sync, billing settings, webhook events, queue stats (endpoints exist or are not built; no UI yet); filters by organization take a UUID (no org picker); admin module `status` is normalised to lower case client-side (API returns the DB enum casing). P9-2a: no admin impersonation (PRD); org list has no plan column (plan lives in billing: use `/admin/billing/subscriptions?organizationId=`); no `mark-uncollectible`, billing-settings or webhook-replay admin additions; disabling a module does not stop existing installations; admin reads are not individually audited (mutations are). P9-3: not checked — real screen reader (NVDA/VoiceOver) or browser runs, colour contrast (axe contrast rule needs real layout; disabled in jsdom), real 375px viewport / horizontal-scroll verification (done by code review only), keyboard-trap behaviour of the mobile sider overlay (no Escape-to-close, nav not auto-closed on link click), axe covers 6 representative pages, not every route; some multi-line alerts (audit, members, invitations, marketplace) keep their inline role=alert+Retry instead of the shared helper. P9-4: no real provider sandbox (hosted payment page is a Playwright stub, webhook signed with the fake provider's dev secret), no module install/activate in a browser (no installable module until Phase 10; that test is written but never executed), only Chromium, specs run serially (1 worker), CI run of the new specs not yet observed.

## Phase 10 — status (2026-12-21)

| Item | State |
|---|---|
| P10-1 Project Management demo module, end to end (`plugins/project-management`, package `@nexuscore/module-project-management`): **manifest** (`project-management` 1.0.0; permissions `projects.read/create/update/delete`, `tasks.read/manage` — `projects.update/delete` and `tasks.manage` scopable to resource type `project-management.project`; admin all, member `projects.read` + `tasks.read` + `tasks.manage`; nav “Projects” `/projects`; config `defaultTaskStatuses` (default `todo, in_progress, done`; first = initial, last = completion) + `allowGuestComments`; emits `project-management.task_completed`). **Data**: migration `20261221100000_pm_project_management` — `pm_projects`, `pm_tasks` (+ enum `pm_project_status`) with NOT NULL `organization_id` (FK → organizations, cascade), indexes, and a composite FK `(project_id, organization_id)` → `pm_projects(id, organization_id)` so a task can never point at another organization’s project. **Server part** (NestJS, SDK only): `ProjectsController` / `TasksController` under `/api/v1/orgs/:orgId/m/project-management/` — `GET/POST projects`, `GET/PATCH/DELETE projects/:id`, `POST projects/:id/archive|restore`, `GET/POST projects/:id/tasks`, `PATCH/DELETE projects/:id/tasks/:taskId`, `GET summary` (dashboard figures), `GET statuses`; Zod DTOs (strict: no client-supplied `organizationId`), page envelope; resource-scoped permission checks on `:projectId` routes; audit `module.project-management.{project_created,updated,archived,restored,deleted,task_created,task_updated,task_deleted}`; assignee must be an ACTIVE member (PLUGIN_MEMBERS), assignment notifies the assignee (PLUGIN_NOTIFICATIONS, best effort), completing a task emits `project-management.task_completed` through the outbox (PLUGIN_EVENTS); tasks of an archived project are read-only (422 `BUSINESS_RULE_VIOLATION`). **`limit.projects`**: count-vs-limit check (see PLUGIN-ARCHITECTURE §11.1 note) — creating or restoring beyond the limit answers 403 `LIMIT_EXCEEDED` (`meta.feature/limit/current`); archived projects do not count. **Web part** (`web/`, source package transpiled by Next): `ProjectsPage` (filter, search, create/edit modal, archive/restore, delete), `ProjectDetailPage` (tasks: add, change status, assign member, delete; read-only when archived or without `tasks.manage`), dashboard widget `overview` (active projects vs limit, open/completed tasks) — registered through `MODULE_VIEWS` (P8-5) and `MODULE_WIDGETS` (P9-1) by the new `features/modules/web-module-adapter.tsx` (`viewFromWebModule`, route matching with `:param`, UX permission gate, `permissions` handed to pages). **Wiring**: `apps/core-api/src/modules.generated.ts` (server modules → `main.ts` and registry sync manifests) and `apps/billing-service/src/modules.generated.ts` (manifests → FeatureCatalogSync); no billing seed change was needed (the seed already has `module.project-management`, `limit.projects` and the plan entitlements). **SDK additions** (additive): `CurrentModuleContext` param decorator (`@nexuscore/plugin-sdk/server`, `@nestjs/common` peer), `ModulePageProps.permissions`, `WidgetProps`. New ESLint boundary `plugin` (`@nexuscore/config/eslint`): module packages may not import db-*, core-api, billing-service, worker, observability, `apps/**` or `@prisma/client`. **PLUGIN_DB** needed no code change: `restrictToModuleModels` already derives the allowed models from the `pm_` table prefix, so exactly `pmProject` / `pmTask` are reachable (tenant-scoped; `TENANT_MODELS` picks the models up from the DMMF) | Done |

**Tests (P10-1):** plugin unit tests 23 (domain rules, manifest, DTO schemas, limit logic with fake ports); core-api integration `project-management.int.test.ts` 11 (registry/permissions/nav, project CRUD + audit rows, tasks + notification + event + statuses + archived rule, member permission denials + project-scoped custom role, cross-tenant 404 matrix incl. foreign task ids, composite-FK refusal at DB level, limit incl. archive/restore and a concurrent-create race, per-org status configuration, deactivate → `MODULE_NOT_ACTIVE` / not installed 404 / entitlement lost, PLUGIN_DB restriction, validation); web 17 (`project-management.test.tsx`: registry registration, route matching/404/403, list/empty/error/create/limit error/archive, detail status change/assign/add/read-only/not-found, widget + dashboard gating); config boundary tests +2. The `p9-module-install` e2e install test no longer skips: it installs and activates Project Management in a real org and creates a project through the module UI.

**Known gaps (P10-1):** the project limit check is count-then-insert with a compensating re-count (the SDK exposes no transaction/lock to modules) — a burst of concurrent creates can briefly exceed the limit before the loser is rolled back, it cannot end above it; `PLUGIN_ENTITLEMENTS.consume` is still unimplemented (not needed here); task assignment uses `assignee_user_id` (soft reference to the user, what `PLUGIN_MEMBERS` resolves) instead of the `assignee_membership_id` of the architecture sketch; list endpoints require the org-wide `projects.read` / `tasks.read` (project-scoped grants apply to `:projectId` routes only, no “projects I can access” filtering) and the UI gates buttons on org-wide permissions only (a project-scoped lead sees no Edit button although the API allows it); audit rows are written in their own transaction (not atomic with the data change); no `purge` handler yet (uninstall keeps `pm_*` rows; nothing deletes them after `dataRetentionDays` — there is no purge job in core yet); `allowGuestComments` is stored but unused (no comments feature); the module pages use plain links (full page load) instead of client-side navigation; no tenant RLS exists in core yet (P11-2) — tenant isolation of `pm_*` is the tenant-scoped client plus the composite FK; the registry sync never re-enables a module that left the bundle and came back (a platform admin / seed must set it `ACTIVE`; the int suites boot without the module and therefore leave it `DISABLED` in a shared dev database); `modules.generated.ts` lists are maintained by hand (no generator/CI cross-check yet); no screen-reader/real-browser visual review of the new pages (Playwright only creates a project).

### P10-2 Reporting & Analytics module and registry fix (2026-12-21)

| Item | State |
|---|---|
| P10-2 Reporting & Analytics demo module (`plugins/reporting`, package `@nexuscore/module-reporting-analytics`, key `reporting-analytics` as seeded in billing; `module.reporting-analytics` + `flag.advanced_reporting` reused, nothing duplicated): **manifest** (permissions `dashboards.read/manage`, `exports.create`; admin all, member `dashboards.read`; nav "Reports" `/dashboards`; config `defaultDateRangeDays` 7–365 default 30, `weekStartsOn`); **server** via plugin-sdk only (overview of member growth, activity by day/action and plan usage vs limits; saved reports create/list/delete; synchronous size-capped CSV export; `flag.advanced_reporting` gates windows over 30 days and all exports with the standard `ENTITLEMENT_REQUIRED`); **SDK addition** `PLUGIN_INSIGHTS` (`PluginInsights`: tenant-scoped aggregated audit activity + member stats) with core adapter; **data** migration `20261221120000_ra_reporting_analytics` (`ra_saved_reports`); **web** page + dashboard widget (dependency-free bar charts, upgrade hint, CSV download); registered in core-api/billing-service `modules.generated.ts`, web registries and `next.config` transpile. Independent of project-management. | Done |
| Registry sync fix: sync used to mark bundled modules DISABLED when a process booted with another manifest list (core-api int suites) and never re-enabled them, breaking local e2e/dev. New column `modules.disabled_reason` (migration `20261221110000_module_disabled_reason`): sync-disabled modules carry `registry_sync` and are re-enabled when bundled again; an admin status change clears the reason, so admin-disabled modules are never touched. | Done |

**Tests (P10-2):** plugin unit tests 25 (manifest, rules/CSV, DTO schemas, service with fake ports incl. flag gating); core-api integration `reporting-analytics.int.test.ts` 10 (registry/permissions/nav, tenant-scoped overview data, cross-tenant 403/404 matrix, permission denials, flag gating before/after upgrade, saved reports + CSV + audit trail, validation, configuration, deactivate → `MODULE_NOT_ACTIVE` / not installed 404 / entitlement lost, PLUGIN_DB restriction and PLUGIN_INSIGHTS scoping/range validation); `modules-registry.int.test.ts` +1 (re-enable; admin-disabled untouched; admin takeover); web 11 (`reporting-analytics.test.tsx`). Full runs: `pnpm test` all green (web 279, core-api unit 86, plugin-sdk 32, billing 107, PM 23, reporting 25), core-api `test:int` 161 passed / 20 suites, billing `test:int` 98 passed, config 23 passed; lint and typecheck clean. The `p9-module-install` e2e was not changed or run.

**Known gaps (P10-2):** `weekStartsOn` is stored but unused; the activity aggregate counts all audit actions of the org (any holder of `dashboards.read` sees action names and counts, not actors or details); saved reports store a definition only (no scheduling, sharing or custom layouts); CSV export is synchronous (small by construction); audit rows are written in their own transaction; no `purge` handler; no browser run of the new page; modules disabled before `disabled_reason` existed (NULL reason) need one admin re-enable; parallel suites against the shared DB can still race on sync (int tests run `--runInBand`).

## Phase 11 — status (2026-12-21)

| Item | State |
|---|---|
| P11-1 SECURITY §4 test matrix, pen-test style review, scans | **Done.** All 11 rows Covered: [`SECURITY-TEST-MATRIX.md`](./SECURITY-TEST-MATRIX.md) maps every row to tests with file:line. Review and findings (7 fixed, 9 recommendations, 3 accepted): [`SECURITY-REVIEW-P11.md`](./SECURITY-REVIEW-P11.md) |
| P11-2 RLS, mTLS | **RLS done; mTLS deferred.** Postgres RLS on all 23 tenant-owned tables (core 11 incl. `pm_*`/`ra_*`, billing 12): policy on transaction-local `app.current_organization_id` / `app.bypass_rls`, FORCE'd, runtime roles non-owner. Tenant client runs every operation in the org context; the system client (platform admin, worker, webhook correlation, scans) sets the bypass — full list in [MULTI-TENANCY §8.3](./MULTI-TENANCY.md). Migrations `20261221130000_row_level_security` (db-core, db-billing) applied to the dev DB; drift clean. Tests: `db-core`/`db-billing` `rls.int.test.ts` (runtime role, raw SQL), core-api `rls.int.test.ts`, service-kit `rls.test.ts`. Not under RLS (follow-up): hybrid nullable-org tables `audit_logs`, `notifications`, `roles`, `outbox_events`, `webhook_events`. **mTLS for internal traffic: not implemented, plan documented** (SECURITY §3.10a, ARCHITECTURE §14) — deferred to Phase 12 deployment (`INTERNAL_TLS_ENABLED=true` stays rejected at boot). Also done here: R-5 fake payment provider opt-in (`FAKE_PAYMENT_PROVIDER_ENABLED`), R-2 `AUTH_TRUSTED_PROXIES` documented in `.env.example`/Compose env |
| P11-3 load test, authz cache hit ratio | **Done** (2026-12-22). `autocannon` 8.0.0 (root devDependency) driven by `load/` (`pnpm load:seed`, `pnpm load`, `pnpm load:cleanup`): 9 scenarios + mixed + mixed with RBAC churn against core-api/billing-service/worker; all p95 < 51 ms at 50 rps (target 300 ms), 0 errors, 300-2000 rps saturation per endpoint. Authz permission-set cache hit ratio 100 % steady state (82 % under 2 version bumps/s), invalidation verified live. New: `PermissionSetCache` hit/miss counters + `GET :4100/internal/v1/stats/authz-cache` (service token). Results, method and caveats: [`PERFORMANCE.md`](./PERFORMANCE.md). No product latency fix needed. Open: billing principal cache not instrumented, no soak test |
| P11-4 platform 2FA, breached-password check | **Done** (2026-12-21). Better Auth `twoFactor` plugin (TOTP + backup codes, secrets encrypted at rest), sign-in challenge step in the web login, enrollment/management card in account settings (QR via antd `QRCode`, no new dependency), mandatory for platform roles (core-api + billing-service `/admin/*` → `403 TWO_FACTOR_REQUIRED`, admin UI prompt) and enforced for orgs with `security.require_2fa` (tenant routes → same code, workspace prompt; `GET/PATCH /orgs/:orgId/settings` stay open; owner cannot enable the setting without own 2FA). Enabling ends other sessions; disable needs password + code; events audited (`user.two_factor_*`). Breached-password check (own HIBP k-anonymity implementation, fail-open, `AUTH_BREACHED_PASSWORD_CHECK`) on sign-up/change/reset. Migration `20261221140000_two_factor` (`users.two_factor_enabled`, `two_factors`; applied to dev DB, drift clean). Contracts: `TWO_FACTOR_REQUIRED`, `MeResponse.twoFactorEnabled`, optional `authz/resolve` fields. Tests: core-api `two-factor.int.test.ts` (17), `breached-password.test.ts` (6), billing `admin-billing` enforcement test, web `two-factor.test.tsx` + admin/workspace prompt tests; e2e `p9-admin-smoke` enrolls the seeded admin via TOTP and un-enrolls afterwards. |

**New tests (P11-1):** core-api `security-matrix.int.test.ts` (12: tampered `ui.last_organization_id`, response/error exposure, cookie flags, CSRF, case-variant internal/admin paths, preview rate limit per client); billing-service `security-matrix.int.test.ts` (16: router-generated route matrix, org A × org B invoice ids, spoofed success returns, return-URL validation, response exposure, CSRF, internal casing); service-kit `http-pipeline.test.ts` (+4: case-insensitive gate, `originGuard`) and `access-log.test.ts` (1); web `security-headers.test.ts` (2).

**Vulnerabilities fixed (most severe first):** F-1 internal routes reachable on the public port with a case-variant path (`/Internal/v1/*`; needs a valid service token) · F-2 no `Origin` check on cookie-authenticated mutations (new `originGuard` in service-kit, both services) · F-3 web app sent no CSP/HSTS/frame/nosniff headers (`apps/web/src/lib/security-headers.ts`) · F-4 client-supplied checkout `successUrl`/`cancelUrl` forwarded to providers (now same-origin only) · F-5 `trust proxy` never configured (preview rate limit was one global bucket; honours `AUTH_TRUSTED_PROXIES` now) · F-6 case-sensitive admin default-deny regex · F-7 Prisma CLI CVEs (below).

**New config (P11-2 / R-5):** billing-service and worker `FAKE_PAYMENT_PROVIDER_ENABLED` (default false; registers the FakePaymentProvider only outside production; refuses to boot in production) and `FAKE_PROVIDER_WEBHOOK_SECRET` (no default; required when enabled unless `NODE_ENV=test`). **Developers who used the fake provider locally must now set both in `apps/billing-service/.env` and `apps/worker/.env`.** The Playwright config sets them for the e2e stack (`E2E_FAKE_PROVIDER_WEBHOOK_SECRET`, default `e2e-fake-webhook-secret`); the billing/worker jest setups enable the flag for integration tests.

**Operational notes:** the browser origin must equal `APP_URL` for mutations (already required by Better Auth `trustedOrigins`); set `AUTH_TRUSTED_PROXIES` in deployments (R-2). Open recommendations R-1…R-9 (nonce CSP, webhook/public rate limits, per-email sign-in throttle, opt-in fake payment provider, session-token exposure in `list-sessions`, …) are in the review document.

### Verification actually performed (P11-1, 2026-12-21, macOS arm64, Node 22, Compose infra: postgres, redis, mailpit)

| Check | Command | Result |
|---|---|---|
| Lint | `pnpm lint` | 26/26 tasks successful |
| Typecheck | `pnpm typecheck` | 25/25 tasks successful |
| Unit tests | `pnpm test` | 23/23 tasks; ui 2, observability 8, plugin-sdk 32, service-kit 83, project-management 23, reporting 25, core-api 86, billing-service 107, worker 17, web 281 (46 suites) = 664 tests |
| core-api integration | `pnpm --filter @nexuscore/core-api test:int` | 172 passed, 1 failed of 173 (21 suites). The failure is `audit-logs.int.test.ts` “notification.requested stores in-app rows for billing contacts only” — **pre-existing flake**: it also fails 2/6 runs on the unmodified tree (git stash) and passes when re-run alone; cause is the developer's own `apps/worker` dev process consuming outbox rows of the shared dev database. Not related to P11-1 |
| billing-service integration | `pnpm --filter @nexuscore/billing-service test:int` | 114 passed / 114 (14 suites) |
| Dependency audit | `pnpm audit --prod --audit-level high` | **No known vulnerabilities** (was 2 high, see below). Full `pnpm audit`: 6 findings (5 moderate `minimatch`/`glob`, 1 low `esbuild`), dev tooling only |
| Prisma CLI with the overrides | `pnpm db:generate`, `pnpm db:migrate:core`, `pnpm db:migrate:billing` against the dev DB, `db:migrate:status`, `db:migrate:drift` | generate OK (Prisma 6.19.3, both clients); deploy “No pending migrations”; status “up to date”; drift “No difference detected” |
| Trivy / gitleaks | `aquasec/trivy:0.58.1`, `zricethezav/gitleaks:v8.21.2` images are present locally, `trivy` binary is not | **Not completed:** the Trivy vulnerability-DB download (mirror.gcr.io) stalled twice, so the existing `nexuscore/*:local` images (built before the overrides) were not re-scanned. Last known baseline (Phase 2): app images 0 HIGH/CRITICAL, migrate images 2 HIGH = the Prisma findings now fixed. CI runs Trivy, gitleaks and osv-scanner on every PR |

## Phase 12 — status (2026-12-22)

| Item | State |
|---|---|
| P12-1 Production Compose/k8s reference, migration jobs, secrets guidance | **Done** (reference level, see gaps). Standalone `infra/compose/docker-compose.prod.yml` (project `nexuscore-prod`; Caddy 2.10.2 TLS proxy `infra/compose/caddy/Caddyfile` mirroring `EDGE_ROUTES`, `/internal/**` never routed, X-Forwarded-For overwritten, `AUTH_TRUSTED_PROXIES` = pinned edge subnet (R-2); only 80/443 published; Docker secrets for DB/Redis passwords and per-service dotenv files with Ed25519 keys, DB URLs, `BETTER_AUTH_SECRET`, provider keys; `migrate-core`/`migrate-billing` + `volume-init` gate app start; read_only/cap_drop/no-new-privileges, limits, restart, healthchecks, log rotation; `FAKE_PAYMENT_PROVIDER_ENABLED` absent). `scripts/generate-prod-secrets.mjs`. Kubernetes kustomize reference `infra/k8s/{base,jobs,examples}` (4 Deployments, Services, internal-listener Services, PDBs, core-api HPA, RWX PVCs, Ingress (only webhooks bypass web), default-deny + per-service NetworkPolicies, migration Jobs, PSA `restricted`). `docs/DEPLOYMENT.md` (env inventory per service, secret generation, rotation incl. `BETTER_AUTH_SECRET`/2FA impact, must-have checklist, migration order / forward-only / RLS migrator role / zero-downtime, mTLS plan reference). CI job `deploy-config`. |
| P12-2 Backup/restore runbook + restore drill, monitoring dashboards & alerts | **Done** (reference level, see gaps). `scripts/backup/{backup,restore,verify,prune}.sh` (POSIX sh; pg_dump -Fc of both schemas incl. RLS/FORCE/grants, `pg_dumpall --globals-only --no-role-passwords`, Redis RDB, volume tars, manifest with exact row counts, SHA256SUMS, optional `age` encryption, upload hook, 7/4/12 retention with self-test); optional `backup` profile in the prod Compose; Redis/BullMQ persistence analysis (AOF, lost-dispatch re-queue SQL); PITR guidance. **Restore drill executed** (below). Metrics: OTel metrics via the existing observability package -> OTLP -> collector Prometheus exporter (HTTP RED histogram, outbox pending/failed/oldest age, queue depth + job outcomes + scan item failures, authz cache lookups, webhook outcomes, uptime); `monitoring` Compose profile (Prometheus v3.5.0, Grafana 12.1.0), 3 provisioned dashboards, 17 alert rules (15 alerts) with `promtool` tests; `docs/OPERATIONS.md` (runbooks, per-alert first actions); CI steps for promtool/collector/dashboards/shellcheck/prune test. |
| P12-3 Developer docs, module guide, API reference, operator guide | **Done**. `docs/guides/DEVELOPER-GUIDE.md` (setup, repo map, commands, rules, troubleshooting), `docs/guides/BUILDING-A-MODULE.md` (tutorial mirroring `plugins/project-management`: naming, manifest, billing feature, Prisma + RLS migration, `PLUGIN_DB`, controllers, lifecycle, web part, registration, tests, security checklist), `docs/guides/OPERATOR-GUIDE.md` (day 1, plans/providers, modules, settings, orgs/users, audit, mail, day-2 routine, incidents, limits). OpenAPI: `pnpm docs:openapi` generates `docs/api/{core-api,billing-service}.openapi.json` from the Nest module graph in preview mode (no DB/Redis), internal routes excluded and asserted absent, every path parameter declared; CI drift check + Redocly lint. `pnpm docs:check-refs` verifies every path, script, env var, symbol and link named in the guides and README (CI). README status and doc index updated. **Gaps:** most operations have no `summary`/response schemas; no per-operation `security`; the tutorial's `meeting-notes` snippets were not compiled as a package; no published docs site. |
| P12-4 Release readiness report | **Done** (2026-12-23). [`RELEASE-READINESS.md`](./RELEASE-READINESS.md): M7 criteria met; verdict = release candidate for a staged pilot, GA blocked on B-1…B-6 (real provider sandboxes, rate limits R-3/R-4, alert delivery, staging cluster, mTLS, secret rotation/PITR rehearsal). CI on GitHub repaired (format, billing int key, turbo env pass-through for the seeded admin, gitleaks/osv exceptions, Trivy action pin, Alpine upgrade, `--prefer-offline`): first fully green run 51329616841. |
| GA blocker B-2 Rate limits (R-3, R-4) | **Done** (2026-12-24). `FixedWindowRateLimiter` moved to service-kit (opt-in fail-open). billing-service: `GET /public/plans` (60/min per client IP, fail closed) and `POST /webhooks/:provider` (600/min per client IP, before any provider/DB work, fail open) — `PUBLIC_PLANS_RATE_LIMIT`, `WEBHOOK_RATE_LIMIT`, new `TRUSTED_PROXIES` (set in prod Compose = edge subnet, k8s ConfigMap); core-api: per-e-mail sign-in throttle in the Better Auth `before` hook (`AUTH_SIGNIN_EMAIL_RATE_LIMIT`, 10 per 15 min across IPs, SHA-256 key, fail open, only with `AUTH_RATE_LIMIT_ENABLED`). Tests: service-kit unit 3, billing `rate-limits.int.test.ts` 2, core-api `rate-limit.int.test.ts` +1; full int 345 green. Not done: per-caller limits on `/internal/*`. |

### Verification actually performed (P12-1, 2026-12-22, macOS arm64, Docker 29.9.3, kubectl 1.36.1)

| Check | Command | Result |
|---|---|---|
| Compose config, dev | `docker compose config -q` | OK |
| Compose config, prod | `docker compose -f infra/compose/docker-compose.prod.yml --env-file infra/compose/prod.env.example config -q` (placeholder secret files) | OK; rendered file: exactly 3 published ports (proxy), no `FAKE_PAYMENT_PROVIDER_ENABLED`, no inline secrets |
| Prod stack boot | images rebuilt from current source (tag `p12smoke`, removed afterwards), `up -d --wait` with `NEXUS_SITE_ADDRESS=localhost`, ports 8088/8443 | all containers healthy; migrate-core/billing exited 0 (all migrations incl. RLS and 2FA applied by the migrator roles on an empty DB, both seeds ran); secrets mounted uid 1000 |
| Through the proxy (https://localhost:8443, `-k`) | `/api/health/core/ready`, `/api/health/billing/ready` | 200, 200 (redis + db up) |
| `/internal` not reachable | `/internal/v1/ping`, `/Internal/v1/ping`, `//internal/v1/ping` via proxy; `wget core-api:4100` from the proxy container | 404 x3 (proxy); connection refused from the edge network |
| Routing | unique paths, service logs inspected | `/api/v1/public/plans`, `/orgs/x/billing`, `/admin/billing`, `/webhooks/*` -> billing-service; `/orgs/x/members`, `/api/auth`, `/orgs/x/billingfoo` -> core-api; `/` -> web; unsigned webhook POST reaches billing (400) |
| Admin bootstrap CLI | `run --rm --entrypoint node core-api dist/cli/seed-platform-admin.js` | admin created |
| Teardown | `docker compose ... down -v` | prod project removed; dev stack, bunnabiz, farmos untouched |
| Kubernetes | `kubectl kustomize infra/k8s/base` and `/jobs`; `docker run ghcr.io/yannh/kubeconform:v0.6.7 -strict -kubernetes-version 1.31.0` | 31 resources valid, 0 invalid |
| Caddyfile | `caddy validate` (caddy:2.10.2-alpine) | Valid configuration |
| Workflow | `docker run rhysd/actionlint:1.7.7` | clean (found and fixed SC2251 `!` guards in the new job before finishing) |
| Format | `prettier --check/--write` on touched YAML/MJS | clean |

**Gaps (P12-1):** Kubernetes manifests never applied to a cluster (no server-side validation, NetworkPolicy/HPA/ingress/PSA behaviour untested; Postgres/Redis assumed managed, CIDR placeholders); Let's Encrypt issuance untested (Caddy internal CA used); `mode: 0400` on Compose secrets could not be confirmed on Docker Desktop (file showed 0600, owner uid 1000); mTLS still not implemented (plan: DEPLOYMENT §8); `BETTER_AUTH_SECRETS` versioned rotation is library-supported but unverified in this repo (documented as rehearse-in-staging); no rolling updates with plain Compose; invoices/audit-exports volumes need RWX/shared storage when scaled; web image bakes the domain (rebuild on change); Caddy health probes the admin API only; `internal` Compose network is not egress-restricted; resource limits are starting values, not load-tested; no registry push/deploy by design. The `/health/ready` probes are exposed as `/api/health/{core,billing}/{live,ready}` (existing web contract); raw `/health/*` is not routed at the edge.

### Verification actually performed (P12-2, 2026-12-22, macOS arm64, Docker 29.9.3)

| Check | Result |
|---|---|
| Restore drill (dev DB 89 MB, 57 tables -> fresh `postgres:16-alpine`) | backup 7-11 s, restore 2-3 s, `verify.sh` OK: 23 policies, 23 FORCE, migrations 7/3, 4 roles non-super non-bypass, row counts equal on 57 tables; `prisma migrate status` up to date (core + billing); runtime-role RLS smoke correct; bare-instance variant (globals + re-applied passwords) OK; negative test (deleted rows) fails verify; Redis RDB restored (31,390 keys equal); throwaway containers removed |
| Hardened backup container | `--read-only --cap-drop ALL` `postgres:16-alpine` produced a backup + passing healthcheck |
| Scripts | `shellcheck` (stable image) clean at warning level; `test-prune.sh` on macOS and busybox |
| Metrics end to end | monitoring profile + core-api/billing-service/worker (on the restored DB): HTTP, outbox, queue, job, authz cache, webhook metrics all reached Prometheus; Grafana provisioned 3 dashboards and answered a datasource query; 17/17 rules loaded |
| Defects found by the e2e run | `job` label collides with the collector's own (metric dropped) -> renamed `job_name`; fixed before finishing |
| `promtool check rules` / `check config` / `test rules`; collector `validate`; dashboards JSON | all pass |
| Compose | `docker compose config` dev (default + `--profile monitoring`) and prod (default + `--profile backup`) OK |
| Workflow | `rhysd/actionlint:1.7.7` clean |

**Gaps (P12-2):** see OPERATIONS §5 (drill open items) and §8: no Alertmanager/notification routing, no Prisma/DB-pool or web metrics, thresholds untuned, prod Compose/k8s do not deploy the monitoring stack, PITR documented not implemented, restore time on production-sized data unmeasured, `age`-encrypted restore and offsite hook untested, Redis total-loss behaviour of the version keys untested.

## Database changes

* Revision 2: single `packages/database` schema **removed** and split into `db-core` (28 models) and `db-billing` (22 models). New: `billing_accounts` (replaces `billing_profiles`; holds authoritative `entitlements_version`, org mirrors, `trial_used_at`), `billing_settings`, `inbox_events` (both), `outbox_events.traceparent` (both); `features.module_id` → `features.module_key`; `core.organizations.entitlements_version` is now a mirror. No migrations exist yet.

## Open items for the orchestrator/user

1. ~~Decide on the two HIGH findings in the Prisma 6 CLI dependency tree~~ **Resolved (P11-1, F-7):** `pnpm.overrides`
   in `pnpm-workspace.yaml` pin `deepmerge-ts` 8.0.3 and `effect` 3.22.6 (patched). Verified with `pnpm db:generate`, `db:migrate:core/billing`
   (no pending), `migrate status` and `migrate diff` against the dev DB; `pnpm audit --prod` is clean, so CI's security job should now pass and the
   `migrate-*` images should scan clean — **re-run the Trivy step in CI to confirm** (local Trivy DB download stalled). Drop the overrides when
   Prisma ships patched ranges; if a future Prisma upgrade breaks `@prisma/config`, remove them and use `auditConfig.ignoreGhsas` + `.trivyignore`.
2. ~~Push and run CI on GitHub; record the first green run here.~~ **Done:** run 51329616841 (2026-12-23, `1ba35d7`), all jobs green.
3. MinIO image unavailable (storage stub behind the `storage` profile) — Architect decision before P7/P8.
4. Jaeger end-to-end trace check (Day 5 review) still to be done with `NEXUS_CONTAINER_OTLP_ENDPOINT=http://otel-collector:4318`.

## Blockers

* None for Phase 3 start; see open item 1 for CI.
