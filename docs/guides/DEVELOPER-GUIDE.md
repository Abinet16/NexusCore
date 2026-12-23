# Developer guide

Audience: engineers working on NexusCore itself or building modules on it. Status: P12-3, written against the code of
2026-12-23. Companion documents: [BUILDING-A-MODULE.md](./BUILDING-A-MODULE.md), [OPERATOR-GUIDE.md](./OPERATOR-GUIDE.md),
[ARCHITECTURE.md](../ARCHITECTURE.md), [MULTI-TENANCY.md](../MULTI-TENANCY.md), [SECURITY.md](../SECURITY.md).

## 1. Prerequisites

* Node 22 (`.nvmrc`), pnpm 11 (`corepack enable`), Docker with Compose v2.
* Free ports: web 3000, core-api 4000 (public) / 4100 (internal), billing-service 4300 / 4200, worker 4400,
  Postgres, Redis and Mailpit from `.env`. Change them in `.env` if they clash.

## 2. First setup

```bash
cp .env.example .env
for f in apps/*/.env.example packages/*/.env.example; do cp "$f" "${f%.example}"; done
cp apps/web/.env.example apps/web/.env.local
pnpm install
pnpm infra:up                                      # postgres (schemas + roles), redis, mailpit
pnpm build                                         # also generates both Prisma clients
pnpm db:migrate:core && pnpm db:migrate:billing    # as the migrator roles
pnpm keys:generate                                 # Ed25519 service keys -> apps/*/.env.local (git-ignored)
pnpm db:seed                                       # plans, permissions, optional platform admin
pnpm dev
```

Optional settings, all in the git-ignored `.env.local` / `.env` of the app (never commit them):

| Variable | App | Purpose |
|---|---|---|
| `SEED_PLATFORM_ADMIN_EMAIL`, `SEED_PLATFORM_ADMIN_PASSWORD` | core-api | `pnpm db:seed` creates a platform admin. It must enroll TOTP on first visit to `/admin` (platform roles require 2FA). |
| `FAKE_PAYMENT_PROVIDER_ENABLED`, `FAKE_PROVIDER_WEBHOOK_SECRET` | billing-service **and** worker | Local checkout without a real provider. The secret needs at least 8 characters. Never enable in production. |
| `AUTH_BREACHED_PASSWORD_CHECK` | core-api | HIBP k-anonymity check on sign-up/password change (fails open when HIBP is unreachable). |

Mail goes to Mailpit (UI port from `.env`). Tracing: `docker compose --profile observability up -d`. Metrics:
`docker compose --profile monitoring up -d` (Prometheus, Grafana; see [OPERATIONS.md](../OPERATIONS.md)).

## 3. Repository map

| Path | What lives there |
|---|---|
| `apps/web` | Next.js app: org workspace `/o/<slug>`, admin area `/admin`, same-origin proxy of `/api/*` |
| `apps/core-api` | identity, organizations, RBAC, audit, settings, notifications, module registry and module host |
| `apps/billing-service` | plans, subscriptions, entitlements, payments, invoices, webhooks |
| `apps/worker` | outbox relays, consumers, renewals, dunning, reconciliation, e-mail |
| `packages/contracts` | zod schemas, error codes, event types shared by every app |
| `packages/service-kit` | Nest bootstrap, service tokens, tenancy and RLS clients |
| `packages/db-core`, `packages/db-billing` | Prisma 6 schemas, migrations, seeds |
| `packages/plugin-sdk` | what modules may import (manifest, server tokens, web props) |
| `plugins/project-management`, `plugins/reporting` | the two reference modules |
| `infra/` | Docker images, dev/prod Compose, Kubernetes reference, OTel collector, monitoring |
| `load/` | load tests ([PERFORMANCE.md](../PERFORMANCE.md)) |
| `docs/api/` | generated OpenAPI documents |

## 4. Daily commands

| Command | When |
|---|---|
| `pnpm lint`, `pnpm typecheck`, `pnpm test` | before every commit (unit tests, no infrastructure) |
| `pnpm test:int` | integration suites against the dev Postgres/Redis (see troubleshooting) |
| `pnpm test:e2e:internal` | service-to-service smoke |
| `pnpm e2e` | Playwright browser suites; builds the apps and starts its own servers |
| `pnpm docs:openapi` | after changing a public controller or DTO; commit the regenerated `docs/api/*.openapi.json` |
| `pnpm docs:check-refs` | after editing a guide: every path, script, env var and symbol it names must exist |
| `pnpm format` | Prettier |

CI runs all of the above plus migration drift, secret scanning, dependency audits, image builds and Trivy
(`.github/workflows/ci.yml`).

## 5. API reference

The public APIs are documented as OpenAPI 3 in `docs/api/core-api.openapi.json` and
`docs/api/billing-service.openapi.json`. They are generated from the Nest module graph without a database
(`pnpm build` first, then `pnpm docs:openapi`) and CI fails when they are stale (`pnpm docs:openapi:check`) or invalid
(`pnpm docs:openapi:lint`). Internal `/internal/v1` routes and Better Auth's `/api/auth/*` are not in them; the
internal contracts are in [API-CONTRACTS.md](../API-CONTRACTS.md). In development the running services also serve
Swagger UI at `/api/docs` (off in production unless `SWAGGER_ENABLED` is set).

## 6. Rules that are easy to break

* **Tenancy.** Read and write tenant data through the tenant client so Postgres row-level security applies.
  The bypass (system) client is only for the paths listed in [MULTI-TENANCY.md §8.3](../MULTI-TENANCY.md).
* **Authorization.** Every public route is deny-by-default; declare its permission. Check the organization
  in the path against the session's membership, never trust IDs from the body.
* **Events.** Cross-service changes go through the transactional outbox in the same transaction as the write;
  consumers must be idempotent (inbox).
* **Migrations** are forward-only and must keep the previous application version working (rollback = app only).
  A new tenant table needs `organization_id`, an index on it and the RLS policy (see BUILDING-A-MODULE §4).
* **Modules** import only `@nexuscore/plugin-sdk` and `@nexuscore/contracts`; lint enforces the boundary.
* **Web.** Ant Design 6: no `List` component, `suffix` instead of the removed `suffixIcon` prop, `Alert` takes `title`. Use the CSS tokens
  (`--color-text-muted`, `--color-border`, `--color-surface`) and keep one `main` landmark per page; the axe tests check it.
* **Secrets** never go in a committed file. Dev keys live in git-ignored `.env.local`.

## 7. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Integration tests fail randomly (audit logs, auth flows) | `pnpm dev` (especially the worker) shares the dev database and consumes the test's events | stop the dev stack, then `pnpm test:int`; or run one workspace at a time |
| Web unit tests time out only in a full `pnpm test` | antd is slow in jsdom under parallel load | already mitigated (5 s async budget in `apps/web/src/test/setup.ts`); re-run, then look for a real hang |
| A bundled module shows as disabled after the tests | the registry sync of a test run disabled it | restart core-api: sync re-enables modules it disabled itself (`registry_sync`); modules an admin disabled stay disabled |
| `PASSWORD_COMPROMISED` on sign-up | the password is in the HIBP corpus | use a unique password (test fixtures included) |
| `/admin` asks for two-factor setup | platform roles require TOTP | enroll in the card on `/admin`; e2e uses `E2E_ADMIN_EMAIL`/`E2E_ADMIN_PASSWORD` and enrolls automatically |
| Checkout has no provider locally | fake provider not enabled | set the fake-provider variables (section 2) in billing-service and worker, restart both |
| Queries return nothing / `permission denied` after pulling | new migration (e.g. RLS) not applied or services not restarted | `pnpm db:migrate:core && pnpm db:migrate:billing`, `pnpm build`, restart `pnpm dev` |
| `pnpm e2e` cannot start | ports 3000/4000/4300 are taken by your dev servers | stop `pnpm dev` first |
| Prometheus shows no app metrics | collector container has an old config | `docker compose --profile monitoring up -d --force-recreate otel-collector` |
| `pnpm docs:openapi` says `dist` not found | apps not built | `pnpm build` |
| `pnpm docs:openapi:check` fails in CI | a public route or DTO changed | `pnpm build && pnpm docs:openapi`, commit `docs/api/` |
