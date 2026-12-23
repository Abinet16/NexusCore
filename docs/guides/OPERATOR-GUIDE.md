# Operator guide

Audience: platform administrators and operators of a NexusCore installation (not organization owners).
Status: P12-3, written against the code of 2026-12-22. Companion documents: [DEPLOYMENT.md](../DEPLOYMENT.md) (secrets, topology, checklists),
[OPERATIONS.md](../OPERATIONS.md) (backups, restore, monitoring, alert runbook), [SECURITY.md](../SECURITY.md), [BILLING.md](../BILLING.md).

Two kinds of people use the platform and must not be confused:

| Role | Where | What they do |
|---|---|---|
| **Platform admin** (`PLATFORM_ADMIN`) | `/admin` UI, `/api/v1/admin/*` | everything in this guide |
| **Platform support** (`PLATFORM_SUPPORT`) | same screens, read-only | look up organizations, users, subscriptions, payments, invoices, audit; no write buttons, sensitive settings hidden |
| Organization owner/admin | `/o/<slug>/...` | their own workspace: members, roles, billing, modules |

Platform staff never see tenant business data (projects, notes, ...): the admin screens show organizations, users, subscriptions, payments, invoices, modules, settings and audit only.
Every admin action is audited with the actor type `PLATFORM_ADMIN`.

## 1. Day 1: first deployment

1. **Prerequisites and secrets.** Follow [DEPLOYMENT §3-§5](../DEPLOYMENT.md) (generate secrets, fill SMTP and provider keys, tick the must-have checklist). Compose reference:

   ```bash
   node scripts/generate-prod-secrets.mjs && $EDITOR infra/compose/secrets/worker.env
   cp infra/compose/prod.env.example infra/compose/prod.env && $EDITOR infra/compose/prod.env
   docker compose -f infra/compose/docker-compose.prod.yml --env-file infra/compose/prod.env up -d --build --wait
   ```

   `migrate-core` / `migrate-billing` run first (migrations as the migrator roles, then the idempotent seed). The seed creates the permission catalog, system roles and, for billing, the feature
   catalog, the plans **Free / Starter / Business** with monthly prices in USD and ETB, and the billing settings defaults. A failed migration keeps every application down on purpose.
2. **Check health** (public, through the edge): `https://<domain>/api/health/core/ready` and `https://<domain>/api/health/billing/ready` answer 200 (`/api/health/*/live` for liveness). The
   public status page is `https://<domain>/status`. Raw `/health/*` and `/internal/**` are not routed at the edge.
3. **Create the first platform admin** with the CLI; there is no public way to do it. The credentials are passed for this one command only (Compose form; for Kubernetes run the same
   `node dist/cli/seed-platform-admin.js` in a one-off pod of the core-api image):

   ```bash
   docker compose -f infra/compose/docker-compose.prod.yml --env-file infra/compose/prod.env run --rm \
     -e SEED_PLATFORM_ADMIN_EMAIL=admin@example.com -e SEED_PLATFORM_ADMIN_PASSWORD='<long random>' \
     --entrypoint node core-api dist/cli/seed-platform-admin.js
   ```

   Behaviour (`apps/core-api/src/cli/seed-platform-admin.ts`): password at least 10 characters; the e-mail is marked verified; an existing user with that e-mail is promoted to `PLATFORM_ADMIN`, verified and
   re-enabled but its existing password is **never overwritten**; the run is idempotent and audited (`platform.admin_seeded`). Running it with another e-mail is how you add **more platform admins**. There is
   no UI or API to create or change platform roles, and no CLI for `PLATFORM_SUPPORT`: set `users.platform_role = 'PLATFORM_SUPPORT'` in the `core` schema directly if you need support staff.
4. **Enroll two-factor authentication (mandatory).** Sign in at `https://<domain>/login` with the seeded credentials and open `/admin`. Until the account has verified TOTP, every `/api/v1/admin/*` call
   answers `403 TWO_FACTOR_REQUIRED` and the admin area shows the enrollment card instead of pages. Enter your password, scan the QR code (or copy the secret) with an authenticator app, enter the 6-digit code and
   **store the 10 backup codes** (shown once). There is no production bypass and no self-service recovery: if both factors are lost, a DB operator deletes the user's row in `two_factors` and sets
   `users.two_factor_enabled = false` (AUTHORIZATION §1.2). Never change `BETTER_AUTH_SECRET` casually: it encrypts the 2FA secrets (DEPLOYMENT §4.2).
5. **Configure billing** (section 2), then decide the platform settings (section 4) and which modules are offered (section 3).
6. **Set up backups and monitoring** before real users arrive (section 8).

## 2. Plans, prices and payment providers

Admin pages: **Plans**, **Subscriptions**, **Payments**, **Invoices** (`/admin/plans`, `/admin/subscriptions`, `/admin/payments`, `/admin/invoices`).

### Plans and prices (UI)

* **Create plan / Edit plan**: key (immutable identifier), name, description, trial days (0-365), sort order, public (shown on the pricing page and in checkout).
* **Add price**: currency, amount (minor units), interval (month/year) and count. A price row is immutable; adding one **replaces the active price of the same currency and interval**, existing
  subscriptions keep the price they signed up with. Deactivating a price is API-only (`POST /api/v1/admin/billing/plan-prices/:priceId/deactivate`).
* **Archive / Restore plan**: archived plans disappear from checkout; existing subscribers are unaffected.
* The **Features** column only counts enabled entitlements. **Editing a plan's entitlements has no UI**: use
  `PUT /api/v1/admin/billing/plans/:planId/entitlements` with `{ "entitlements": [{ "featureKey": "limit.members", "enabled": true, "limitValue": 25 }, ...] }`. It is a **full replacement**: any feature you omit is
  removed from the plan. Read the plan first (`GET /api/v1/admin/billing/plans`), edit the list, send it all back. `GET /api/v1/admin/billing/features` lists the catalog (core features and those contributed by modules).
  The change is audited (`plan.entitlements_set`) and affects the organizations on the plan immediately.
* Per-organization exceptions (a custom limit, a trial of a flag) are entitlement overrides with a mandatory reason and optional expiry:
  `PUT /api/v1/admin/billing/organizations/:organizationId/entitlement-overrides`, `DELETE .../entitlement-overrides/:featureKey` (API only).
* **Billing settings** (grace period 7 days before `past_due` becomes `suspended`, suspension 30 days, fallback/default plan `free`, tax rate 0 bps, trial reminder 3 days, seller details on invoices)
  are seeded with defaults (`packages/db-billing/prisma/seed.ts`) and stored in `billing.billing_settings`. **No admin UI or API edits them yet**; changing them is a database operation.
* **Subscriptions** page: read-only list/filter. Forced status changes exist as an API (`POST /api/v1/admin/billing/subscriptions/:subscriptionId/transition`, audited), not in the UI.
* **Payments** page: list and refund. **Invoices** page: list, detail and **void**.

### Providers (environment, not UI)

Provider credentials are secrets in the environment of **billing-service and the worker, with identical values** (DEPLOYMENT §2.3-§2.4). A provider is registered only when **both** its key and its webhook secret are set;
without any provider no paid checkout is possible.

| Provider | Variables | Currency | Webhook URL to register at the provider |
|---|---|---|---|
| Stripe | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | USD | `https://<domain>/api/v1/webhooks/stripe` |
| Chapa | `CHAPA_SECRET_KEY`, `CHAPA_WEBHOOK_SECRET` | ETB | `https://<domain>/api/v1/webhooks/chapa` |
| ArifPay | `ARIFPAY_API_KEY`, `ARIFPAY_WEBHOOK_SECRET`, `ARIFPAY_BENEFICIARY_ACCOUNT`, `ARIFPAY_BENEFICIARY_BANK` | ETB | `https://<domain>/api/v1/webhooks/arifpay` (the webhook secret must be 32+ random characters: it derives the notify token of each checkout) |

Rules:

* Without an explicit choice the registry picks Stripe for USD, then Chapa, then ArifPay for ETB; organizations can pick a provider at checkout.
* Webhooks go through the edge straight to billing-service (`/api/v1/webhooks/**`); signatures are verified over the raw body, replays and duplicates are ignored. Rotate provider secrets with the overlap procedure in DEPLOYMENT §4.4.
* `FAKE_PAYMENT_PROVIDER_ENABLED` must stay unset in production (the service refuses to boot with it and `NODE_ENV=production`).
* Changing keys requires restarting billing-service and the worker (environment is read at boot).
* Failed or unprocessed webhook deliveries: `GET /api/v1/admin/billing/webhook-events?status=failed` and `POST /api/v1/admin/billing/webhook-events/:id/retry` (API only). Stuck payments are also settled
  by the worker's `payment.reconcile-scan` (every 15 min by default).
* Renewals, dunning, trial expiry and suspension run as worker jobs: **if the worker is down, billing does not progress** (OPERATIONS alert `ServiceNotReporting`).

## 3. Modules platform-wide

Admin page **Modules** (`/admin/modules`): one row per registered module (version, installations, status). Modules are bundled into the build: this page cannot add one, it switches availability.

| Status | Effect (as implemented) |
|---|---|
| `active` | offered in every organization's marketplace and installable (subject to the plan's `module.<id>` entitlement and `limit.installed_modules`) |
| `deprecated` / `disabled` | leaves organization catalogs and **cannot be newly installed**; **existing installations keep running** (this is stricter in older documents, which said installations become inactive; the code and the UI text above are the truth) |

Changes are audited (`platform.module_status_changed`). A module that disappears from a new build is marked `disabled` automatically by the boot-time registry sync (and re-enabled when it returns); a status you set by hand is
never overridden by the sync. `POST /api/v1/admin/modules/sync` re-runs the sync. To stop an organization's use of a module, the organization (or you, by suspending it) has to deactivate it; there is no platform "force deactivate".
A module stuck in `INSTALLING`/`FAILED` for an organization: the lifecycle runner re-runs stuck jobs at core-api boot; the owner can retry the install or uninstall it.

## 4. Platform settings

Admin page **Platform settings** (`/admin/settings`, platform admin edits, support reads). The registry (`packages/contracts/src/settings/registry.ts`) currently contains exactly one platform setting:

| Key | Default | Effect |
|---|---|---|
| `platform.signup_enabled` | `true` | `false` rejects `POST /api/auth/sign-up/email` with `403 SIGNUP_DISABLED`, **except** for an e-mail that holds a pending, unexpired invitation. Existing users sign in normally |

API: `GET|PATCH /api/v1/admin/settings` (`null` resets a key to its default). Per-organization settings (`general.locale`, `general.timezone`, `security.require_2fa`) are managed by the organization owners.

## 5. Organizations and users

* **Organizations** (`/admin/organizations`): search by name/slug, filter by status, open a drawer with status, member count and installed modules. **Suspend organization** requires a reason; from then on every tenant
  route of both services answers `403 ORGANIZATION_SUSPENDED` (enforced per request, no restart, no data touched). **Reactivate** reverses it. Both are audited (`platform.organization_suspended|reactivated`).
* **Users** (`/admin/users`): search, filter by status/platform role, drawer with memberships. **Disable user** blocks sign-in (`403 ACCOUNT_DISABLED`) and **revokes all sessions immediately**; **Enable user** reverses it.
  You cannot disable your own account. Disabled users stay members of their organizations (owners can still remove them).
* Password resets, e-mail verification and invitations are done by the users themselves; the mails are sent by the worker (section 7).
* Support requests like "the owner left the company": a platform admin cannot add members or change roles in a tenant; the remaining owners or an existing owner must. (Ownership transfer and role rules: AUTHORIZATION.)

## 6. Audit, export and retention

* **Platform-wide audit**: admin page **Activity** (`/admin/activity`), `GET /api/v1/admin/audit-logs` with cursor pagination and filters (action prefix, organization, actor, resource type, outcome, time range). Platform actions are
  entries without an organization (`platform.*`, `user.two_factor_*`, ...).
* **Export** is a per-organization feature: owners/admins with `audit.read` on a plan with `flag.audit_export` (Business by default) request a CSV at
  `POST /api/v1/orgs/:orgId/audit-logs/export`; the worker renders it into `AUDIT_EXPORT_DIR` and it is downloaded through `.../exports/:exportId/download`. There is **no platform-wide export**: for forensic dumps query the `core` schema
  (`audit_logs`) as a database operator. Make sure `AUDIT_EXPORT_DIR` (and `INVOICE_PDF_DIR`) are persistent, shared between core-api and the worker, and part of your backups.
* **Retention**: the worker purges audit rows older than `AUDIT_RETENTION_DAYS` (default 400, **minimum 365**, maximum 3650) in batches (`AUDIT_RETENTION_BATCH_SIZE`, scan every `AUDIT_RETENTION_SCAN_INTERVAL_MS`, default hourly).
  `audit_logs` is append-only (a trigger); only this purge may delete rows, and only rows older than 365 days. Set the variable on the worker.
* Audit entries are written for logins, role/permission changes, module and billing actions, platform admin actions and module actions (`module.<id>.<verb>`); never for secrets.

## 7. Notifications and e-mail

* In-app notifications and every e-mail (verification, password reset, invitations, billing notices) are produced from outbox events and **delivered by the worker**, not by core-api. core-api's `SMTP_URL` is not used.
* Worker variables: `SMTP_URL` (required; `smtps://user:pass@host:465` or `smtp://user:pass@host:587`; locally Mailpit `smtp://127.0.0.1:1025`), `MAIL_FROM` (default `NexusCore <no-reply@nexuscore.local>`: **change it**
  and set SPF/DKIM/DMARC for the sending domain) and `APP_URL` (the public origin used in links). Without working SMTP nobody can verify their e-mail or reset a password.
* Test the chain after configuring: register a user, watch worker logs for the mail job and check the inbox. Pending/failed mails are visible as outbox backlog alerts (`OutboxBacklogAge`, `OutboxEventsFailed`) in
  [OPERATIONS §7](../OPERATIONS.md).
* Users manage their own notification preferences (`/api/v1/me/notification-preferences`); there is no platform broadcast feature.

## 8. Backups, monitoring and day-2 routine

Everything is in [OPERATIONS.md](../OPERATIONS.md): what to back up (both schemas, files volumes, optionally Redis), `scripts/backup/{backup,restore,verify,prune}.sh`, the optional `backup` Compose profile,
the executed restore drill, Prometheus/Grafana (`monitoring` profile, dashboards, 15 alerts) and the alert runbook. Operator minimums:

| Cadence | Task |
|---|---|
| daily | backup job result; `/api/health/*/ready`; alerts (`High5xxRate`, `OutboxBacklogAge`, `WebhookFailureSpike`, `RenewalJobFailing`) |
| weekly | failed webhook events, `uncollectible`/open invoices, suspended organizations, disabled users, queue/outbox trends |
| each release | `docker compose ... up -d --build --wait` (migrations run first); read the release notes for new env vars; keep application rollback compatible with the previous schema ([DEPLOYMENT §7](../DEPLOYMENT.md)) |
| quarterly | restore drill ([OPERATIONS §5](../OPERATIONS.md)); rotate service keys and provider secrets (DEPLOYMENT §4); review `pnpm audit` / Trivy results |

## 9. Common incidents

| Symptom | Likely cause | What to do |
|---|---|---|
| Admin area shows "Two-factor authentication required" / `403 TWO_FACTOR_REQUIRED` | account has no verified TOTP (platform roles require it) | enroll via the card on `/admin` (section 1); lost factors: DB reset of `two_factors` row and `users.two_factor_enabled` |
| Users cannot sign up | `platform.signup_enabled = false` | Platform settings; invitees can always register |
| Nobody receives verification/reset/invite mails | worker down or SMTP misconfigured (`SMTP_URL`, `MAIL_FROM`) | worker logs, outbox backlog alert, section 7 |
| `403 ORGANIZATION_SUSPENDED` for a customer | an admin suspended the organization (or support did on a billing reason) | check `/admin/activity`, reactivate if appropriate |
| Customer paid but stays on the old plan | webhook not delivered/verified, or worker down | `/admin/payments`, `GET .../webhook-events?status=failed` and retry; reconcile-scan settles stuck payments; check the provider's webhook URL and secret |
| Checkout says the provider is unavailable | no provider registered for the currency (key + webhook secret both required) or provider outage (`502 PAYMENT_PROVIDER_ERROR`) | provider variables in billing-service **and** worker, restart both |
| Subscriptions never renew / trials never expire | worker not running | restart the worker; it re-scans and is safe to restart (`SKIP LOCKED`, idempotent consumers) |
| Billing pages 503, rest of the app works | billing-service down: core degrades, webhooks/renewals queue | restart billing-service; readiness of core shows `degraded`, not `down` |
| Whole app 503/slow after a deploy | failed migration or bad image | `docker compose ps`, migrate job logs; roll the application back (not the database); OPERATIONS `ReadinessFailing` |
| Sessions suddenly invalid / 2FA codes rejected | `BETTER_AUTH_SECRET` changed or lost | restore the previous secret (DEPLOYMENT §4.2); do not rotate without the documented procedure |
| Module stuck "installing" / failed for one organization | lifecycle hook failed or the process crashed mid-install | core-api restarts re-run stuck jobs; the owner can retry the install or uninstall; reason is in the installation's failure reason and audit log |
| A module disappeared from the marketplace | status `deprecated`/`disabled` (admin) or manifest left the build (sync) | `/admin/modules`; ship the build that contains it |
| Rate limited (`429`) sign-ins from one address | many users behind one proxy/NAT, or `AUTH_TRUSTED_PROXIES` wrong | set `AUTH_TRUSTED_PROXIES` to the edge CIDRs (DEPLOYMENT §5) |

## 10. Known limits (be aware before promising anything)

* No UI for plan entitlements, entitlement overrides, billing settings, webhook retry, subscription transitions or price deactivation (API or database only, sections 2).
* One platform setting exists (`platform.signup_enabled`); no maintenance-mode switch, no platform-wide broadcast or audit export, no UI to manage platform roles.
* Reference deployments (Compose/Kubernetes) were validated as described in [DEPLOYMENT §9](../DEPLOYMENT.md) and [OPERATIONS §8](../OPERATIONS.md); no Alertmanager routing, no PITR, mTLS for internal traffic is not implemented.
