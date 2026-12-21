# End-to-end tests

Two suites run against real processes (no mocks of our own services):

| Suite | Command | What |
|---|---|---|
| Internal | `pnpm test:e2e:internal` | signed service-to-service ping between core-api and billing-service (`e2e/internal-ping.e2e.test.mjs`) |
| Web (Playwright) | `pnpm e2e` | browser flows through the web UI against core-api, billing-service, worker, Postgres, Redis and Mailpit (`apps/web/e2e/*.spec.ts`) |

## Running the Playwright suite

One-time setup (see the root README quickstart for the env files):

```bash
pnpm install
pnpm --filter @nexuscore/web exec playwright install chromium
pnpm infra:up                         # postgres, redis, mailpit (Mailpit API on :8025, override with MAILPIT_URL)
pnpm build && pnpm db:migrate:core && pnpm db:migrate:billing && pnpm db:seed && pnpm keys:generate
```

Then:

```bash
pnpm e2e                                   # builds web + 3 services, then runs every spec (= pnpm test:e2e:web)
pnpm --filter @nexuscore/web test:e2e                          # without the rebuild (stale dist = stale tests)
pnpm --filter @nexuscore/web exec playwright test p9-billing   # one spec
```

Playwright starts core-api (:4000), billing-service (:4300), worker (:4400) from their `dist/` and `next start` on
`E2E_WEB_PORT` (default 3100); stop any dev servers on those ports first or set `E2E_REUSE_SERVERS=1` (the running
servers must use `APP_URL=http://localhost:<E2E_WEB_PORT>`). Config: `apps/web/playwright.config.ts`. Failures keep a
trace and screenshot in `apps/web/test-results/` (`pnpm exec playwright show-trace <trace.zip>`); CI also uploads the
HTML report.

## Specs

Every spec creates its own users and organizations (random suffix, `@example.test` addresses) and only relies on the
seeded plans; specs can run in any order.

| Spec | Flow |
|---|---|
| `m1-identity-tenancy` | register → verify (Mailpit) → login → create org → logout |
| `m2-team-rbac` | invite → accept → custom role → permission-gated UI/API → remove member |
| `p9-signup-org-invite` | signup → verify → create org → invite → second user signs in and accepts → sees the org |
| `p9-billing-checkout` | owner picks a paid plan → pending invoice + provider checkout → signed webhook → paid / plan active |
| `p9-module-install` | marketplace + installed modules + nav; install → active flow (skipped while the registry is empty) |
| `p9-admin-smoke` | platform admin lists, suspends, reactivates an org; ordinary user gets the 403 page on `/admin` |

Shared helpers: `apps/web/e2e/support/` (`mailpit.ts`, `flows.ts`, `admin-credentials.ts`).

### Limits

* **Billing / payment provider.** No real Stripe/Chapa/ArifPay sandbox keys. billing-service registers its built-in
  `FakePaymentProvider` only when `FAKE_PAYMENT_PROVIDER_ENABLED=true` (opt-in, never with `NODE_ENV=production`;
  `apps/web/playwright.config.ts` sets it, and the secret, for billing-service and the worker; keys empty). The spec exercises the real checkout
  (invoice, payment, provider session, return page polling) but the hosted page host `fake-pay.test` does not exist, so
  the test fulfils that one request with a stub, and posts the provider's "payment succeeded" webhook itself, signed with
  the fake provider's secret (`FAKE_PROVIDER_WEBHOOK_SECRET`; e2e value `E2E_FAKE_PROVIDER_WEBHOOK_SECRET`, default `e2e-fake-webhook-secret`; the fake has no default secret outside `NODE_ENV=test`). Real provider redirect
  pages, 3-D Secure and real webhook payloads are not covered (adapter unit/integration tests cover the signatures).
* **Modules.** The registry is empty until the first plugin exists (Phase 10), so no module can be installed in the stack.
  The install-and-activate test is skipped with that reason; the catalog/empty-state/nav and "unknown module → 404"
  checks run. The install test is written but has never run against a real module.
* **Platform admin.** Credentials are never committed. The admin spec reads `E2E_ADMIN_EMAIL`/`E2E_ADMIN_PASSWORD` or
  `SEED_PLATFORM_ADMIN_EMAIL`/`SEED_PLATFORM_ADMIN_PASSWORD` (environment, or the git-ignored `apps/core-api/.env.local`
  used by `pnpm db:seed`) and is skipped when none is set. The 403 test always runs. In CI the `e2e-web` job generates a
  random throwaway admin password before `pnpm db:seed`.
* Better Auth rate limiting is off for the E2E core-api (`E2E_AUTH_RATE_LIMIT=true` re-enables it).

## CI

The `e2e-web` job in `.github/workflows/ci.yml` already provides Postgres, Redis and Mailpit service containers, builds,
migrates, seeds and runs `pnpm --filter @nexuscore/web test:e2e`, so the P9 specs run there unchanged. Needs: a
non-production billing-service for the fake provider; the Playwright config enables it, so the job needs no extra env.
With `E2E_REUSE_SERVERS=1` you must start billing-service and the worker yourself with
`FAKE_PAYMENT_PROVIDER_ENABLED=true` and `FAKE_PROVIDER_WEBHOOK_SECRET=e2e-fake-webhook-secret`.
