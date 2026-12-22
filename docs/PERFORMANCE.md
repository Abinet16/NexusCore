# Performance and load testing (P11-3)

Status: measured 2026-12-22. Owner: QA, Security & DevOps. Numbers are **indicative**: one laptop runs the load generator,
the three services, Postgres and Redis at the same time.

## Targets (PRD, non-functional requirements)

| Target | Source |
|---|---|
| p95 < 300 ms for authenticated read endpoints at 50 rps on a single API instance | PRD NFR "Performance" |
| Authorization check < 5 ms when cached | PRD NFR "Performance" |
| Authz permission-set cache hit ratio: not specified in the docs, so **>= 95 % steady state** is used | this document |

## Environment

- Apple M4, 10 cores, 24 GB RAM, macOS, Node 22.23. Docker Desktop (8 GB) with Compose Postgres 16.14 and Redis (host ports 5435 / 6382), the other Compose services idle.
- `pnpm build`, then `node dist/main.js` for core-api (:4000 public, :4100 internal), billing-service (:4300 / :4200) and worker, one instance each. `NODE_ENV=development`, `LOG_LEVEL=warn`, OTEL exporter off, `AUTH_RATE_LIMIT_ENABLED=false`, fake payment provider enabled (seeding only).
- Row-level security is on (P11-2): runtime roles are non-owner, every tenant request runs in one transaction with `app.current_organization_id` set. 2FA enforcement (P11-4) is on: the platform admin used for the admin scenario is enrolled with TOTP.
- Tool: `autocannon` 8.0.0 (root devDependency, pinned). Chosen over k6 because it needs no Docker image or global binary and the scenarios share helpers (TOTP, service tokens, Prisma seeding) with the repository's JS code. Exact percentiles (p50/p95/p99) are computed from every response time, not from autocannon's histogram (which has no p95).
- Caveats: autocannon does not correct for coordinated omission; the generator competes with the services for CPU; the Docker Postgres/Redis hop is on loopback. Expect different absolute numbers on real hardware; treat the ratios and the absence of errors as the signal.

## How to run

```bash
pnpm infra:up && pnpm db:migrate:core && pnpm db:migrate:billing && pnpm db:seed && pnpm keys:generate
pnpm build
# start core-api, billing-service and worker (from apps/<name>) with:
#   LOG_LEVEL=warn OTEL_EXPORTER_OTLP_ENDPOINT= AUTH_RATE_LIMIT_ENABLED=false \
#   FAKE_PAYMENT_PROVIDER_ENABLED=true FAKE_PROVIDER_WEBHOOK_SECRET=load-fake-webhook-secret node dist/main.js
pnpm load:seed          # --orgs 5 --members 10 --projects 20 --tasks 5 (defaults)
pnpm load               # all scenarios; --only members,me  --rate 50  --duration 20  --connections 10
pnpm load:cleanup       # removes the TOTP enrollment from the seeded admin (also done at the end of `pnpm load`)
```

- `load/seed.mjs` only uses public APIs (sign-up, org creation, checkout + signed fake-provider webhook so each org has a paid invoice, module install, roles, invitations accepted with tokens read from the outbox, projects, tasks). Prisma is used for what no API offers (mark e-mail verified, read invitation tokens); RLS is never disabled. It writes `load/.data/fixture.json` (git-ignored: session cookies, admin TOTP secret).
- `pnpm load` consumes the fixture, so seed again before each run (the admin's 2FA is restored at the end). Needs `SEED_PLATFORM_ADMIN_EMAIL` / `_PASSWORD` in `apps/core-api/.env.local` (the same as the e2e suite).
- Cache counters are read from core-api's internal port with a signed billing-service service token (billing-service keys from `apps/billing-service/.env.local`).

## Scenarios

Seed: 5 organizations x (1 owner + 10 members, 3 roles incl. 2 custom, Business plan with a paid invoice, Project Management active, 20 projects x 5 tasks). 55 users.

| Scenario | Request |
|---|---|
| me | `GET /api/v1/me` |
| context | `GET /api/v1/orgs/:orgId/context` |
| members | `GET /api/v1/orgs/:orgId/members?page=1&pageSize=20` |
| task-create | `POST /api/v1/orgs/:orgId/m/project-management/projects/:id/tasks` (permission-gated mutation, members) |
| billing-subscription / -usage / -invoices | billing-service `GET /api/v1/orgs/:orgId/billing/{subscription,usage,invoices}` (owners) |
| module-projects | `GET /api/v1/orgs/:orgId/m/project-management/projects?page=1&pageSize=20` |
| admin-orgs | `GET /api/v1/admin/organizations?page=1&pageSize=20` (platform admin, TOTP-enrolled) |
| mixed | weighted blend of all of the above (20 % me, 15 % context, 15 % members, 20 % module list, 5 % task create, 19 % billing, 6 % admin), 60 s; autocannon drives one origin each, so core-api and billing-service traffic run as two parallel instances |
| mixed + RBAC churn | the mixed profile while one org's role assignment is added/removed every 500 ms (112 `authz_version` bumps) |

Every scenario runs twice after a warm-up pass: **target** (fixed 50 rps, 20 s, 10 connections) and **saturation** (unthrottled, 10 s, 20 connections).

## Results

### Fixed 50 rps (20 s, 10 connections)

| Scenario | RPS | p50 ms | p95 ms | p99 ms | errors | p95 < 300 ms |
|---|---|---|---|---|---|---|
| me | 50 | 6.3 | 11.3 | 13.9 | 0 % | yes |
| context | 50 | 25.7 | 36.3 | 53.9 | 0 % | yes |
| members | 50 | 22.6 | 29.1 | 32.7 | 0 % | yes |
| task-create (write) | 50 | 38.5 | 50.6 | 67.5 | 0 % | yes |
| billing-subscription | 50 | 10.6 | 18.6 | 32.1 | 0 % | yes |
| billing-usage | 50 | 20.6 | 31.6 | 36.6 | 0 % | yes |
| billing-invoices | 50 | 9.1 | 13.2 | 21.1 | 0 % | yes |
| module-projects | 50 | 28.2 | 41.1 | 48.5 | 0 % | yes |
| admin-orgs | 50 | 20.2 | 29.5 | 33.3 | 0 % | yes |
| mixed / core-api (41 rps share) | 41.2 | 17.8 | 41.0 | 78.0 | 0 % | yes |
| mixed / billing-service (10 rps share) | 10 | 8.8 | 27.9 | 48.7 | 0 % | yes |
| mixed + RBAC churn / core-api | 40.9 | 21.1 | 44.7 | 73.3 | 0 % | yes |
| mixed + RBAC churn / billing-service | 10 | 8.7 | 42.5 | 56.9 | 0 % | yes |

### Saturation (unthrottled, 20 connections, 10 s)

| Scenario | RPS | p50 ms | p95 ms | p99 ms | errors |
|---|---|---|---|---|---|
| me | 1991 | 9.7 | 13.3 | 18.4 | 0 % |
| context | 487 | 39.4 | 54.2 | 65.8 | 0 % |
| members | 586 | 32.8 | 46.6 | 63.8 | 0 % |
| task-create | 347 | 55.3 | 75.8 | 102.0 | 0 % |
| billing-subscription | 1502 | 12.9 | 18.5 | 25.6 | 0 % |
| billing-usage | 581 | 32.8 | 50.3 | 76.9 | 0 % |
| billing-invoices | 1540 | 12.4 | 17.7 | 25.1 | 0 % |
| module-projects | 517 | 37.2 | 51.1 | 60.6 | 0 % |
| admin-orgs | 441 | 37.2 | 91.8 | 151.3 | 0 % |
| mixed / core-api | 412 | 40.2 | 72.2 | 93.2 | 0 % |
| mixed / billing-service | 304 | 10.8 | 24.5 | 39.1 | 0 % |

**Verdict: the p95 target is met with a wide margin** (worst p95 at 50 rps is 50.6 ms, 6x under 300 ms; every endpoint still has p95 < 100 ms at 7-40x the target rate, no errors). No product change was needed for latency.

Why no fix: a single request to `/context`, `/members`, the module list and billing-subscription commits exactly one Postgres transaction (checked with `pg_stat_database.xact_commit`), so there is no N+1 and the RLS transaction adds one round trip, not one per query. The cost is application overhead (Nest guards, JSON, Redis lookups): about 2 ms CPU per request at saturation for the heavier routes. The Postgres access paths were not changed.

### Authorization cache

Metric: `PermissionSetCache` (core-api) now counts Redis lookups of the compiled permission set (`authz:v1:{org}:{membership}:{authzVersion}`) and of the org catalog (`authz:mods...`) as hit / miss / error since process start (a Redis error counts as a miss; the per-request memo is not counted). Read it on the internal listener with a service token: `GET :4100/internal/v1/stats/authz-cache` (what `pnpm load` does). There was no metrics endpoint in the repository, so this is deliberately a small internal route rather than a new exporter.

| Run | set hit ratio | hits / misses | catalog hit ratio |
|---|---|---|---|
| context, members, task-create, module-projects (each, 50 rps, 20 s) | 100 % | 1000 / 0 | 100 % |
| mixed, 60 s | 100 % | 1678 / 0 | 100 % |
| mixed + RBAC churn (112 version bumps on 1 of 5 orgs) | 82.3 % | 1525 / 327 | 87.8 % |
| whole `pnpm load` run | 98.7 % | 32674 / 432 | 99.2 % |

- Steady state is 100 % (target >= 95 %: met). Misses happen only (a) on the first request per member after an `authz_version` bump (by design: the version is part of the key; the churn run bumps one org twice per second, a deliberately pathological rate, and still keeps 82 %), and (b) cold start: without the warm-up pass the first run showed 65.5 % for `context` because 10 connections miss the same 55 keys simultaneously (no single-flight; harmless, but noted).
- Cached authorization cost: Redis GET of a ~0.6 kB set measures 0.45 ms average (`redis-cli --latency`, 1.97 ms max) plus JSON parse, so the "< 5 ms when cached" target is met with margin (indirect measurement; there is no per-check timer).
- billing-service has its own principal cache (AUTHORIZATION section 10); it is not instrumented. Its end-to-end latency (billing rows above) shows no sign of per-request calls to core-api. Instrumenting it is open work.

### Invalidation still works (live check at the end of every `pnpm load`)

Member without `roles.read`: `GET /roles` -> 403; owner assigns a custom role -> next request 200; owner removes it -> next request 403 (all PASS). Covered in depth by the integration suites: `rbac-flows.int.test.ts` (version bump on role/assignment/override changes), `rbac-security.int.test.ts`, `internal-authz.int.test.ts` (billing principal), `module-installations.int.test.ts` (module toggle bumps the version and changes the permission set), `tenant-isolation.int.test.ts`.

## Findings and fixes

1. No target missed; no performance fix required.
2. Added observability gap closed: authz cache hit/miss counters + internal stats route (tests: `permission-set-cache.test.ts`, `internal-authz.int.test.ts`).
3. Observation: seeding sign-ups call the breached-password service (HIBP, fail-open, 1-2 s timeout offline); irrelevant to request latency.
4. Heaviest routes: task-create (writes: transaction + audit + outbox, 347 rps max) and the members/context/module reads (~500 rps max per instance). Scaling beyond that means more core-api instances (stateless; sessions/authz cache are in Redis).

## Not covered / follow-ups

- Single run per configuration on a laptop; no soak (> 1 h), no multi-instance, no production-sized datasets (55 users, 100 projects, ~25 k tasks).
- Public routes (sign-in, webhooks) and the web app are not load tested; sign-in is CPU-bound on password hashing and rate limited by design.
- billing-service principal cache hit ratio is not instrumented.
