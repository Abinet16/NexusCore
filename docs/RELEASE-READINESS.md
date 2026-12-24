# Release readiness report (P12-4)

Date: 2026-12-23 · Commit assessed: `main` (see §2 for the CI run) · Milestone: **M7 Release candidate**
([ROADMAP §3](./DEVELOPMENT-ROADMAP.md): SECURITY §4 all green, load targets met, deployment & backup docs, release report).

## 1. Verdict

**Ready as a release candidate for a staged (pilot) production deployment, not yet for general availability.**
Every M7 criterion is met. Before GA, the blockers in §5 must be closed; none of them is a code defect found in testing, they are
operational capabilities that have not been exercised against real infrastructure (real payment-provider sandboxes,
a Kubernetes cluster, alert delivery) and two security hardening items.

| M7 criterion | State | Evidence |
|---|---|---|
| SECURITY §4 test matrix all green | **Met** | 11/11 rows Covered — [SECURITY-TEST-MATRIX](./SECURITY-TEST-MATRIX.md); review with 7 fixes — [SECURITY-REVIEW-P11](./SECURITY-REVIEW-P11.md) |
| Load targets met | **Met** (lab) | p95 < 51 ms at 50 rps vs 300 ms target, 0 errors, authz cache 100 % steady — [PERFORMANCE](./PERFORMANCE.md) |
| Deployment & backup docs | **Met** (reference level) | [DEPLOYMENT](./DEPLOYMENT.md), [OPERATIONS](./OPERATIONS.md), restore drill executed (PROGRESS P12-2) |
| Developer / operator documentation | **Met** | [guides/](./guides/), generated OpenAPI in [api/](./api/) |
| CI green on `main` | **Met** | run 51329616841 on `1ba35d7`, all 11 jobs green (§2) |

## 2. Continuous integration

CI on GitHub had been red since 2026-12-21 although every check passed locally. Root causes found by reproducing the CI
environment (fresh database, env files from the committed examples only) and fixed on 2026-12-23:

| Job | Cause | Fix |
|---|---|---|
| Lint/unit | 96 files not Prettier-formatted | `style: apply prettier` |
| Integration | two billing suites needed a developer's `.env.local` service key | suites generate a throwaway key |
| Web E2E | turbo strict env mode dropped `SEED_PLATFORM_ADMIN_*`, so the admin was never seeded | `passThroughEnv` on `db:seed` |
| Secret scanning | gitleaks flagged 3 placeholders/test fixtures in history | `.gitleaksignore` (fingerprints) |
| Dependency scanning | osv-scanner: 9 advisories, all in dev/test tooling | time-boxed exceptions in `osv-scanner.toml` (review by 2027-03-31) |
| Docker/Trivy | `trivy-action@0.28.0` tag removed upstream; busybox HIGH CVE in the base image; `pnpm deploy --offline` failed when the layer cache restored the fetch step without the store cache mount | action pinned to a commit SHA; `apk upgrade` in runtime stages; `--prefer-offline` |

CI run result for this report: [run 51329616841](https://github.com/Abinet16/NexusCore/actions/runs/51329616841) on `1ba35d7` — **all 11 jobs green**
(lint/typecheck/unit/build, migrations + drift + integration + internal e2e, Playwright, secret & dependency scanning,
deployment reference validation, 6 image builds with Trivy). First fully green run of the project on GitHub.

## 3. What was verified (most recent runs)

* Unit: `pnpm lint` 26/26, `pnpm typecheck` 25/25, `pnpm test` 23/23 tasks.
* Integration on a fresh database: core-api 196, billing-service 115, worker 6, db-core 14, db-billing 11 — all passing.
* Browser: Playwright 8/8 (signup/verify/org, invite/RBAC, billing checkout via fake provider + webhook, module install, admin smoke incl. TOTP).
* Security: tenant isolation (API matrix + Postgres RLS on 23 tables), CSRF origin guard, security headers, 2FA for platform roles, HIBP check; gitleaks, `pnpm audit --prod`, osv-scanner and Trivy clean (with the documented exceptions).
* Operations: backup → restore drill on a copy of the dev database (57 tables, row counts and RLS policies identical); 15 alerts with `promtool` tests; production Compose and Kubernetes manifests validated statically.
* Docs: OpenAPI regenerated and linted in CI; `pnpm docs:check-refs` verifies every path/command/symbol in the guides.

## 4. Known gaps accepted for the release candidate

* Hybrid nullable-org tables (`audit_logs`, `notifications`, `roles`, `outbox_events`, `webhook_events`) are not under RLS (application-level scoping only).
* CSP still needs `'unsafe-inline'` (R-1); `list-sessions` exposes session tokens to JS (R-8); module table-prefix collisions possible (R-6); notification type prefix not bound to the caller (R-7).
* No self-service 2FA recovery beyond backup codes; `BETTER_AUTH_SECRET` rotation rehearsed only on paper.
* Admin UI lacks entitlement overrides, webhook retry, subscription transitions, platform-role management (API/DB only).
* Modules: no `purge` handlers, no transactions exposed to modules, project limit can briefly be exceeded under a race.
* OpenAPI: most operations lack summaries and response schemas.
* Load test is a single-host lab run; no soak test; billing principal cache not instrumented.

## 5. Blockers before general availability

| # | Item | Owner |
|---|---|---|
| B-1 | Run the checkout/renewal/webhook paths against the **real** Stripe test mode and Chapa/ArifPay sandboxes (only the fake provider is exercised end to end) | BILL + QA |
| ~~B-2~~ | ~~Rate limits on webhooks/public endpoints (R-3) and per-email sign-in throttle (R-4)~~ **Done 2026-12-24** (internal endpoints stay unlimited, internal listener only) | BE |
| B-3 | Alert delivery (Alertmanager or equivalent) and threshold tuning on real traffic | DevOps |
| B-4 | Deploy to a staging cluster from the reference manifests: apply Kubernetes, NetworkPolicies, TLS issuance, migration jobs, restore drill on staging-sized data | DevOps |
| B-5 | mTLS or an equivalent network control for internal listeners (plan in SECURITY §3.10a) | ARCH + DevOps |
| B-6 | Rehearse `BETTER_AUTH_SECRET` rotation and PITR in staging | DevOps |

## 6. Recommendation

Tag `v0.1.0-rc.1` (CI is green, §2), deploy to staging, and work through B-1…B-6. Re-assess for GA after B-1–B-4 at minimum;
B-5/B-6 can follow if the internal network is isolated as in the reference deployments.
