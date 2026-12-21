# NexusCore — Billing, Subscriptions, Payments & Entitlements

Status: **Revision 2 — billing-service (2026-12-07)** · Owner: System Architect · Implementer: Billing & Subscription Engineer · Related: ADR-0006, ADR-0012–0015, [DATABASE §6](./DATABASE.md), [API-CONTRACTS §6.9–6.12, §8](./API-CONTRACTS.md)

Everything in this document is implemented in **billing-service** (`apps/billing-service`, Postgres schema `billing`) and its jobs in the **worker**. core-api never reads billing tables; it consumes entitlement snapshots through the internal API and events (§11).

---

## 1. Principles

1. **NexusCore owns the subscription lifecycle** for every provider (app-managed billing, ADR-0006). Providers only *collect money*. Stripe Billing subscriptions, Chapa/ArifPay recurring features are not used.
2. **Provider logic lives only in billing-service `PaymentsModule/infrastructure/providers/*`.** Subscriptions, invoices and entitlements never import a provider SDK; they talk to `PaymentsService`, which talks to `PaymentProvider` adapters.
3. **Money** = integer minor units + ISO-4217 currency. Conversion to provider formats (e.g. Chapa decimal strings) happens only in adapters via `toMajorUnitString(money)` using the currency exponent table in contracts.
4. **Never trust the browser**: redirect/return parameters only trigger a server-side verification. Payment state changes come from verified webhooks or server-to-server verification.
5. **Every money-moving operation is idempotent** (unique keys in DB) and **audited** (billing emits `audit.record_requested`; core persists it in `audit_logs`).
6. **Decided defaults (user, 2026-12-07):** Stripe in **USD**, Chapa and ArifPay in **ETB**; platform tax rate **0 %** (configurable `billing.tax_rate_bps`); grace **7 days** past_due → suspended; **30 days** suspended → expired; organization deletion is **blocked** while invoices are unpaid or a paid subscription is live.

## 2. Domain overview

```mermaid
flowchart LR
  subgraph Catalog[Catalog · BillingModule]
    PLAN[Plan] --> PRICE[PlanPrice]
    PLAN --> PENT[PlanEntitlement] --> FEAT[Feature]
  end
  subgraph Sub[SubscriptionsModule]
    SUB[Subscription<br/>state machine] --> SEV[SubscriptionEvent]
  end
  subgraph Inv[InvoicesModule]
    INV[Invoice] --> ITEM[InvoiceItem]
  end
  subgraph Pay[PaymentsModule]
    PAYM[Payment attempt] --> REF[Refund]
    WH[WebhookEvent]
    REG[PaymentProviderRegistry] --> STR[StripeAdapter]
    REG --> CHA[ChapaAdapter]
    REG --> ARI[ArifPayAdapter]
    REG --> MAN[ManualAdapter]
  end
  subgraph Ent[EntitlementsModule / UsageModule]
    ENTS[EntitlementsService] --> USE[UsageService]
  end
  CHK[CheckoutService<br/>BillingModule] --> SUB & INV & PAYM
  PRICE --> SUB
  SUB --> INV --> PAYM
  WH --> PAYM
  PAYM -- payment.succeeded event --> SUB
  SUB -- subscription.status_changed --> ENTS
```

## 3. Subscription state machine

States (contracts `SubscriptionStatus`): `trialing`, `active`, `past_due`, `suspended`, `cancelled`, `expired`. **Terminal:** `cancelled`, `expired` (never reopened; resubscribing creates a new subscription row). **Live:** the other four (max one live per org, DB partial unique).

```mermaid
stateDiagram-v2
  [*] --> trialing: start_trial (plan.trialDays > 0, first trial for org)
  [*] --> active: payment_succeeded (first invoice) / free_plan_selected
  trialing --> active: trial_converted (payment_succeeded or free plan)
  trialing --> past_due: trial_ended_payment_failed (renewal invoice unpaid at trial end, payment method on file)
  trialing --> expired: trial_ended_without_payment
  trialing --> cancelled: cancelled_by_customer / cancelled_by_admin
  active --> active: renewed (period advanced) / plan_changed
  active --> past_due: renewal_payment_failed / invoice_overdue
  active --> cancelled: cancelled_immediately / period_end_with_cancel_at_period_end
  past_due --> active: payment_succeeded
  past_due --> suspended: grace_period_elapsed (billing.grace_period_days, default 7)
  past_due --> cancelled: cancelled_by_customer / cancelled_by_admin
  suspended --> active: payment_succeeded (all overdue invoices paid)
  suspended --> expired: suspension_period_elapsed (billing.suspension_days, default 30)
  suspended --> cancelled: cancelled_by_customer / cancelled_by_admin
  cancelled --> [*]
  expired --> [*]
```

### 3.1 Transition table (authoritative; mirrored in `@nexuscore/contracts` `SUBSCRIPTION_TRANSITIONS`)

| From \ To | trialing | active | past_due | suspended | cancelled | expired |
|---|---|---|---|---|---|---|
| *(new)* | ✓ | ✓ | – | – | – | – |
| trialing | – | ✓ | ✓ | – | ✓ | ✓ |
| active | – | ✓ (renew/plan change, same state) | ✓ | – | ✓ | – |
| past_due | – | ✓ | – | ✓ | ✓ | – |
| suspended | – | ✓ | – | – | ✓ | ✓ |
| cancelled | – | – | – | – | – | – |
| expired | – | – | – | – | – | – |

Anything else → `InvalidStateTransitionError` → 409 `INVALID_STATE_TRANSITION`.

### 3.2 Implementation rules

* `SubscriptionStateMachine` (pure, `domain/`) validates `(from, to, reason)`; `SubscriptionsService.transition()` applies it in a transaction: `UPDATE subscriptions SET status=…, version=version+1 WHERE id=? AND version=?` (0 rows → reload and re-evaluate; if already in target state treat as idempotent no-op), inserts `subscription_events`, bumps `organizations.entitlements_version`, writes audit + outbox `subscription.status_changed`.
* Timestamps set on entry: `past_due_at`, `suspended_at`, `cancelled_at`, `ended_at` (terminal), cleared when leaving `past_due`/`suspended` to `active`.
* `cancel_at_period_end=true` keeps status `active`/`trialing`; the lifecycle job transitions to `cancelled` at `current_period_end`. `resume` clears the flag before that.
* One trial per organization: enforced by checking `subscription_events` for any prior `to_status=TRIALING` for the org.

### 3.3 Access policy per state (consumed by EntitlementsService)

| Status | Entitlements source | Writes to module/business features | Billing endpoints |
|---|---|---|---|
| trialing, active | subscription plan (+ overrides) | allowed | allowed |
| past_due | subscription plan (+ overrides) — grace | allowed; UI banner | allowed |
| suspended | plan entitlements **read-only**: `EntitlementGuard` treats `@RequireFeature` on mutating routes as denied (`SUBSCRIPTION_INACTIVE`); limits frozen | blocked (403 `SUBSCRIPTION_INACTIVE`) | allowed (to pay) |
| cancelled, expired, none | **fallback plan** (`billing_settings` key `billing.fallback_plan_key`, default `free`) (+ overrides) | per fallback plan | allowed |

Core tenancy functions (sign-in, members read, billing, settings read, data export) are never blocked by subscription state.

## 4. Payment provider abstraction

### 4.1 Interface (in `@nexuscore/contracts/billing/payment-provider.ts`)

```ts
export type PaymentProviderKey = 'stripe' | 'chapa' | 'arifpay' | 'manual';

export interface ProviderCapabilities {
  savedPaymentMethods: boolean;   // off-session charges for renewals
  refunds: boolean;
  partialRefunds: boolean;
  currencies: CurrencyCode[];     // allowed currencies (config-driven)
}

export interface PaymentProvider {
  readonly key: PaymentProviderKey;
  readonly capabilities: ProviderCapabilities;

  createCheckoutSession(input: CheckoutInput): Promise<CheckoutResult>;
  verifyPayment(input: VerifyPaymentInput): Promise<PaymentResult>;
  refundPayment(input: RefundInput): Promise<RefundResult>;
  verifyWebhook(input: WebhookInput): Promise<NormalizedWebhookEvent>;

  // optional, guarded by capabilities.savedPaymentMethods
  chargeSavedPaymentMethod?(input: ChargeInput): Promise<PaymentResult>;
  createPaymentMethodSetup?(input: SetupInput): Promise<SetupResult>;
  detachPaymentMethod?(input: { providerPaymentMethodId: string }): Promise<void>;
  ensureCustomer?(input: EnsureCustomerInput): Promise<{ providerCustomerId: string }>;
}

export interface CheckoutInput {
  paymentId: string;              // our payments.id — used as provider reference / tx_ref
  idempotencyKey: string;
  organizationId: string;
  invoiceId: string;
  amount: Money;
  description: string;
  customer: { email: string; name?: string; providerCustomerId?: string };
  successUrl: string;             // our return page (server verifies; params untrusted)
  cancelUrl: string;
  webhookUrl: string;
  savePaymentMethod: boolean;
  expiresAt: Date;
  metadata: Record<string, string>;   // { paymentId, invoiceId, organizationId } — informational only
}
export interface CheckoutResult {
  providerReference: string;      // PaymentIntent id / tx_ref / ArifPay sessionId
  providerCheckoutId?: string;
  checkoutUrl: string;
  expiresAt: Date;
}
export interface VerifyPaymentInput { paymentId: string; providerReference: string; }
export interface PaymentResult {
  providerReference: string;
  status: 'pending' | 'requires_action' | 'processing' | 'succeeded' | 'failed' | 'cancelled' | 'expired';
  amount: Money;                  // amount actually confirmed by provider — must equal expected
  paidAt?: Date;
  failureCode?: string;
  failureMessage?: string;
  paymentMethod?: { providerPaymentMethodId: string; type: string; brand?: string; last4?: string; expMonth?: number; expYear?: number };
  raw: Record<string, unknown>;   // sanitised provider response
}
export interface RefundInput { paymentId: string; providerReference: string; amount: Money; reason?: string; idempotencyKey: string; }
export interface RefundResult { providerRefundId: string; status: 'pending' | 'succeeded' | 'failed'; }
export interface WebhookInput { rawBody: Buffer; headers: Record<string, string | string[] | undefined>; }
export interface NormalizedWebhookEvent {
  providerEventId: string;        // dedupe key (provider id or deterministic hash)
  type: 'payment.succeeded' | 'payment.failed' | 'payment.pending' | 'checkout.expired'
      | 'refund.succeeded' | 'refund.failed' | 'payment_method.attached' | 'payment_method.detached' | 'unknown';
  providerReference?: string;
  providerRefundId?: string;
  occurredAt: Date;
  payload: Record<string, unknown>;
}
```

`verifyWebhook` throws `InvalidWebhookSignatureError` when signature/authenticity fails. A normalized event is a **hint**: processors always call `verifyPayment` before applying a payment success (mandatory for Chapa/ArifPay, defence in depth for Stripe).

### 4.2 Adapters

| | **Stripe** | **Chapa** | **ArifPay** | **Manual** |
|---|---|---|---|---|
| Checkout | Checkout Session `mode=payment`, `customer`, `payment_intent_data.setup_future_usage=off_session` when saving, `client_reference_id=paymentId`, idempotency key header | `POST /v1/transaction/initialize` with `tx_ref=paymentId`, amount as major-unit string, `callback_url`=webhook, `return_url` | `POST` checkout session with `nonce=paymentId`, items, `notifyUrl`, `successUrl`, `cancelUrl`, `errorUrl`, `expireDate` → `sessionId`, `paymentUrl` | n/a (admin records) |
| providerReference | PaymentIntent id (from session) | `tx_ref` (= paymentId) | `sessionId` | admin-entered reference |
| Verify | retrieve PaymentIntent | `GET /v1/transaction/verify/{tx_ref}` | `GET` checkout session status by id | n/a |
| Webhook auth | `Stripe-Signature` via `constructEvent(rawBody, sig, STRIPE_WEBHOOK_SECRET)` | HMAC-SHA256 signature header (`Chapa-Signature` / `x-chapa-signature`) with `CHAPA_WEBHOOK_SECRET`, **plus mandatory verify call** | No reliance on payload authenticity: **mandatory verify call**; optional shared-secret path token in notify URL | n/a |
| providerEventId | `event.id` | `sha256("chapa:" + tx_ref + ":" + status + ":" + (reference ?? ""))` | `sha256("arifpay:" + sessionId + ":" + status + ":" + (transactionId ?? ""))` | n/a |
| Saved methods / off-session renewals | ✓ (PaymentIntent `off_session=true, confirm=true`) | ✗ (payment link per invoice) | ✗ (payment link per invoice) | ✗ |
| Refunds | ✓ full/partial | ✓ via refund API where enabled on account (capability flag from config) | ✗ in MVP (manual) | ✓ (records only) |
| Currencies (default config) | USD (configurable) | ETB | ETB | any |

Exact endpoint paths/headers are verified against provider docs during Phase 6; the interface and the "verify before trust" rule are binding. Adapter HTTP calls: timeout 10 s, 2 retries on network errors only for idempotent calls (verify), never blind-retry creates without the idempotency key. Provider errors map to `PaymentProviderError` (→ 502) with sanitized messages.

## 5. Checkout, webhooks and idempotency

### 5.1 Checkout flow (new paid subscription)

```mermaid
sequenceDiagram
  autonumber
  participant U as Browser
  participant A as billing-service (CheckoutService)
  participant DB as Postgres
  participant P as Provider
  participant W as Worker
  U->>A: POST /orgs/{o}/billing/subscription/checkout (Idempotency-Key) [billing-service; principal via core internal API]
  A->>DB: tx: create Invoice(OPEN, items, intent=new_subscription) + Payment(PENDING, idempotency_key)
  A->>P: createCheckoutSession(paymentId, amount, urls)
  P-->>A: providerReference, checkoutUrl
  A->>DB: update payment(provider_reference, checkout_url, expires_at)
  A-->>U: { checkoutUrl }
  U->>P: pays on hosted page
  P->>A: POST /webhooks/{provider}
  A->>A: verifyWebhook(rawBody, headers)
  A->>DB: INSERT webhook_events ON CONFLICT DO NOTHING
  A->>W: enqueue webhook.process(jobId = webhookEventId)
  A-->>P: 200
  W->>P: verifyPayment(providerReference)
  W->>DB: tx: payment SUCCEEDED (conditional) · invoice PAID · create/transition subscription → active · events · billing_accounts.entitlements_version++ · outbox(entitlements.changed, audit.record_requested, notification.requested)
  W->>W: post-commit SET ent:ver:{o} (core sees new entitlements immediately)
  U->>A: return page → POST /orgs/{o}/billing/payments/{id}/verify (server-to-server verify, same apply path)
```

The pending subscription is **not** created before payment: the invoice carries `metadata.intent = { kind: 'new_subscription', planPriceId }`, and the subscription is created when the payment succeeds. (Trials and free plans create the subscription directly.)

### 5.2 Webhook processing (exactly-once effect)

1. `POST /api/v1/webhooks/:provider` — public, raw body, rate-limited, body ≤ 1 MB.
2. `adapter.verifyWebhook()` → invalid → 400, log + metric, **no row stored** (avoid storage abuse).
3. `INSERT INTO webhook_events (...) ON CONFLICT (provider, provider_event_id) DO NOTHING RETURNING id`. Conflict → duplicate → 200 immediately.
4. Enqueue `billing.webhooks/webhook.process` with `jobId = webhookEventId` (BullMQ dedupes), respond 200.
5. Processor: claim with `UPDATE webhook_events SET status='PROCESSING', attempts=attempts+1 WHERE id=? AND status IN ('RECEIVED','FAILED')`; 0 rows → already handled.
6. Resolve our `payments` row by `(provider, provider_reference)`; unknown → `IGNORED` (logged).
7. `verifyPayment` → apply via `PaymentsService.applyResult()` — the **single** code path used by webhooks, return-page verification and reconciliation:
   * conditional update `UPDATE payments SET status=… WHERE id=? AND status NOT IN ('SUCCEEDED','REFUNDED','PARTIALLY_REFUNDED')`;
   * amount and currency must equal the expected payment amount — mismatch → payment `FAILED` with `failure_code='amount_mismatch'` + security alert;
   * on success: invoice `amount_paid`, status `PAID`, emit `payment.succeeded` → SubscriptionsService (create or transition) in the same transaction.
8. Mark `PROCESSED` (or `FAILED` with `last_error`; BullMQ retries with backoff; after max attempts alert, admin retry endpoint).

Out-of-order events are safe because state only moves forward through conditional updates and the provider's verified status is the input.

### 5.3 HTTP idempotency

`checkout`, `change-plan`, `invoices/:id/pay`, `payment-methods/setup`, admin refunds/manual payments require `Idempotency-Key` (API-CONTRACTS §5). Internally, `payments.idempotency_key` = client key scoped (`<org>:<key>`) or `invoice:<invoiceId>:attempt:<n>` for worker renewals; refunds likewise. Provider calls pass the same key where supported (Stripe `Idempotency-Key`).

### 5.4 Reconciliation

* `payment.reconcile-scan` every 15 min: payments in `PENDING|PROCESSING|REQUIRES_ACTION` older than 10 min and not verified in the last 10 min → `payment.reconcile` job → `verifyPayment` → `applyResult`.
* Checkout sessions past `expires_at` with provider status not paid → `EXPIRED`.
* Provider timeout during create: payment stays `PENDING` with no reference; reconcile (where provider supports lookup by our reference: Chapa `tx_ref`, Stripe search by metadata) or mark `FAILED` after 1 h.
* Daily report job: compare `SUCCEEDED` payments per provider/day with provider listings (Stripe balance transactions) → discrepancies alert (Phase 11).

## 6. Entitlements & usage

### 6.1 Feature types and catalog

| Key | Type | Measured by | Notes |
|---|---|---|---|
| `limit.members` | LIMIT | `count(memberships ACTIVE) + count(invitations PENDING)` | checked on invite, accept, reactivate |
| `limit.projects` | LIMIT | project-management module count | module calls `entitlements.assertWithinLimit` |
| `limit.storage_mb` | LIMIT | stored object bytes (usage counter) | |
| `limit.installed_modules` | LIMIT | `count(module_installations status IN (INSTALLING, ACTIVE, INACTIVE))` | |
| `meter.api_requests` | METERED, reset `BILLING_PERIOD` | authenticated API calls (interceptor → Redis INCR) | soft limit in MVP: over-limit → 429 `LIMIT_EXCEEDED` only if plan sets `hard` metadata |
| `flag.custom_roles` | BOOLEAN | — | |
| `flag.advanced_reporting` | BOOLEAN | — | reporting module premium widgets |
| `flag.audit_export` | BOOLEAN | — | |
| `module.project-management` | BOOLEAN | — | module install gate |
| `module.reporting-analytics` | BOOLEAN | — | module install gate |

Default plans (seed; amounts illustrative, admin-editable):

| Feature | free | starter | business |
|---|---|---|---|
| price | 0 | USD 1900 / ETB 99900 per month | USD 7900 / ETB 399900 per month |
| trialDays | 0 | 14 | 14 |
| limit.members | 3 | 10 | 50 |
| limit.projects | 2 | 20 | unlimited |
| limit.storage_mb | 100 | 5 000 | 50 000 |
| limit.installed_modules | 1 | 3 | unlimited |
| meter.api_requests | 10 000 | 100 000 | 1 000 000 |
| flag.custom_roles | ✗ | ✓ | ✓ |
| flag.advanced_reporting | ✗ | ✗ | ✓ |
| flag.audit_export | ✗ | ✗ | ✓ |
| module.project-management | ✓ | ✓ | ✓ |
| module.reporting-analytics | ✗ | ✓ | ✓ |

### 6.2 Resolution

```
effective(org) =
  base   = plan of live subscription if status ∈ {trialing, active, past_due, suspended}
           else fallback plan
  for each feature f: value = override(org, f) if present and not expired else base.entitlement(f) else { enabled: false }
  flags: suspended ⇒ mark snapshot.readOnly = true
```
`billing_accounts.entitlements_version` (authoritative) bumps in the same transaction as: subscription transition or plan change, override change/expiry, plan entitlement change (bumps all accounts on that plan). After commit billing-service writes Redis `ent:ver:{orgId}` and emits `entitlements.changed {version, lostFeatures, gainedFeatures}`. billing-service caches its computed snapshot internally; **core-api** caches the snapshot it fetched at `ent:v1:{orgId}:{version}` (10 min) plus last-known-good `ent:lkg:{orgId}` (24 h). Unknown organizations (provisioning not finished) get the fallback plan snapshot (`source: fallback_plan`).

### 6.3 Enforcement API

In **billing-service**: `EntitlementsService` (source of truth). In **core-api**: `EntitlementsClient` implementing the same `EntitlementsPort` against the cached snapshot (also exposed to plugins via the SDK). Gauges for `limit.*` that are measured in core (members, installed modules, module gauges) are counted in core.

```ts
hasFeature(orgId, key): Promise<boolean>
assertFeature(orgId, key): Promise<void>                          // 403 ENTITLEMENT_REQUIRED
assertWithinLimit(tx, orgId, key, { adding: number }): Promise<void>  // 403 LIMIT_EXCEEDED; caller holds advisory lock
consume(orgId, meterKey, quantity, idempotencyKey?): Promise<{ used, limit }>   // UsageService
getSnapshot(orgId): Promise<EntitlementSnapshot>
```
Limit checks run inside the creating transaction (in the service that owns the counted rows) after `pg_advisory_xact_lock(hashtext('limit:'||orgId||':'||key))`. **Fail-closed rule:** in core, limit and feature checks for *mutations* require a snapshot at the current `ent:ver` (fetched from billing on miss); if billing is unreachable they may use a cached current-version snapshot, otherwise they fail with 503 `DEPENDENCY_UNAVAILABLE`. Reads are never entitlement-gated (module routes check installation status in core). Downgrades are rejected (422) if current usage exceeds the target plan's limits: billing fetches gauges from core `GET /internal/v1/organizations/:orgId/usage-gauges` (core unreachable → 503).

### 6.4 Usage

Any service records metered usage through `UsageMeter` (`@nexuscore/service-kit`) → Redis `INCRBY usage:{orgId}:{featureKey}:{periodStart}` (period from the snapshot's `meterPeriods`); billing's `UsageService.consume()` additionally writes optional `usage_records` row when an idempotency key or audit-worthy source is given; `usage.flush-counters` upserts `usage_counters` every minute. Period start = subscription `current_period_start` for `BILLING_PERIOD` meters, calendar month otherwise.

## 7. Renewals, plan changes, cancellation (worker jobs)

| Job | Selection | Action |
|---|---|---|
| `subscription.renewal-scan` (5 min) | live `active` subs with `current_period_end <= now + 1h`, no renewal invoice for next period, `cancel_at_period_end=false` | create + finalise renewal invoice (period = next), apply scheduled downgrade first if `scheduled_change_at <= period end` |
| `invoice.collect` | new renewal invoice | Stripe with default method → off-session charge (Payment attempt). Else create checkout (payment link) and notify billing contacts; `due_at = period_end + billing.payment_terms_days (default 0)` |
| period roll | payment success on renewal invoice | advance `current_period_start/end`; status stays/returns `active` |
| `subscription.grace-scan` (15 min) | renewal invoice unpaid past `due_at` while `active` → `past_due`; `past_due` longer than grace → `suspended` | transition + notify |
| `subscription.suspension-scan` | `suspended` longer than `billing.suspension_days` → `expired`; open invoices → `UNCOLLECTIBLE` | |
| `subscription.trial-expiry-scan` | `trialing` with `trial_ends_at <= now` | free plan → `active`; Stripe method on file → renewal invoice + charge (fail → `past_due`); else → `expired` (notify 3 days before) |
| cancel at period end | `active` with `cancel_at_period_end` and `current_period_end <= now` | → `cancelled` |

Plan change: **upgrade** (higher price-per-day) immediately: proration invoice = unused credit of current price (negative `PRORATION` line) + remaining-period charge of new price (positive line), computed by day with integer rounding half-up; on payment success switch `plan_price_id`. Interval or currency change = treated as upgrade with new period starting now. **Downgrade**: set `scheduled_plan_price_id` / `scheduled_change_at = current_period_end`. Free→paid = checkout. Implemented in `CheckoutService` (P6-7): net = charge − credit must be > 0 (else 422 `proration_not_positive`); `remainingDays = ceil((period_end − now)/1d)` (a started day counts as unused), credit/charge = `round_half_up(price × remainingDays / totalDays)`; interval change restarts the period (full new price, credit for the unused old time); a currency change bills the new price in full with no credit (credits never cross currencies). The invoice carries `metadata.intent` (`new_subscription` | `upgrade`) applied in the payment's transaction by `PaidInvoiceIntentService`; paying an invoice of a `past_due`/`suspended` subscription reactivates it.

Cancellation: `atPeriodEnd=true` → flag; `false` → immediate `cancelled`, no automatic refund (admin can refund).

## 8. Invoicing

* Lifecycle: `DRAFT → OPEN → PAID`; `OPEN → VOID` (admin, no payments); `OPEN → UNCOLLECTIBLE` (suspension expiry or admin). PAID/VOID/UNCOLLECTIBLE terminal (corrections via credit/adjustment invoice later).
* Finalisation (DRAFT→OPEN) in one transaction: lock `invoice_number_sequences` row `INV-<YYYY>`, increment, format `INV-2026-000123`; compute `subtotal = Σ non-discount items`, `discount = −Σ DISCOUNT items`, `tax = round_half_up((subtotal − discount) × tax_rate_bps / 10000)` (0 if `tax_exempt`), `total`, `amount_due`; snapshot `billing_details` (billing profile + platform seller details); set `issued_at`, `due_at`.
* Currency of an invoice = subscription currency; all items same currency.
* Partial payments: `amount_paid` accumulates; invoice PAID when `amount_due = 0`.
* PDF: `invoice.render-pdf` job renders HTML template → PDF stored at `orgs/{orgId}/invoices/{invoiceId}.pdf`; served via signed URL.

## 9. Security & audit

* Webhook secrets per provider in env; signature failures alert after threshold.
* No PAN/CVV ever touches NexusCore (hosted checkout only); `provider_metadata` sanitised by allow-list per adapter.
* Audited actions (emitted as `audit.record_requested` events, persisted by core): `billing.checkout_started`, `billing.plan_changed`, `billing.subscription_cancelled|resumed`, `subscription.status_changed`, `payment.succeeded|failed|refunded`, `invoice.finalized|voided|marked_uncollectible`, `payment_method.added|removed|default_changed`, `entitlement_override.set|removed`, admin manual payments.
* Admin refunds require `platform.billing.manage` and idempotency.

## 10. Required tests (Billing agent + QA)

Successful checkout per provider (sandbox/mocked HTTP), failed payment, duplicate webhook (same event twice, concurrently), out-of-order webhooks, amount mismatch, return-page spoofing (params ignored), renewal success/failure → past_due → suspended → expired, trial expiry (with/without method), cancellation now/at period end, resume, upgrade proration math, downgrade limits rejection, entitlement changes reflected immediately (version bump), provider timeout + reconciliation, invoice numbering under concurrency (no gaps/duplicates).

## 11. Cross-service integration (billing-service ↔ core-api)

| Concern | Mechanism |
|---|---|
| End-user auth on billing routes | core `POST /internal/v1/authz/resolve`, cached by versions (AUTHORIZATION §10) |
| Billing account provisioning | `organization.created` → consumer `billing.org-provisioning`: ensure `billing_accounts`, start `billing.default_plan_key` (default `free`, `active`), `entitlements_version = 1`; repair via `ensure` + hourly `billing.provisioning-scan` |
| Org name/status | mirrored from `organization.updated` / `organization.status_changed` |
| Org deletion | core asks `GET /internal/v1/accounts/:orgId/deletion-eligibility` first (blocked if open invoices / live paid subscription / pending payments); after `organization.deleted` billing cancels the live (free) subscription with reason `organization_deleted` and sets `closed_at` |
| Entitlements to core | Redis `ent:ver` + internal `GET /internal/v1/entitlements/:orgId` + `entitlements.changed` (core mirror + module re-evaluation) |
| Downgrade validation | core `usage-gauges` internal API |
| Notifications & audit | `notification.requested` (recipients `billing_contacts` resolved by core) and `audit.record_requested` |
| Billing contacts for invoices | `billing_accounts.billing_email` if set, else core `billing-contacts` (users holding `billing.manage`) |

**Failure modes**: core down → billing UI/API returns 503 (no principal), but webhooks, renewals, dunning and reconciliation continue; events to core queue until it recovers. Billing down → core keeps working with cached/last-known-good entitlements for reads; limit/feature-gated mutations without a current snapshot fail closed (503); billing pages show an outage banner.

---

## As implemented (Phase 5 chunk A, 2026-12-08)

See PROGRESS.md “Phase 5 — chunk A status”. Phase 5 never creates a paid subscription without payment: free → paid answers 422 `meta.rule = payment_required` (`trialAvailable` hint); trials are the only route to a paid plan until Phase 6. Trial expiry without a payment method → `expired` → fallback plan. Not yet: admin plan/price write CRUD, FeatureCatalogSync, UsageModule, checkout.

---

## As implemented (Phase 6, 2026-12-18)

Phase 6 (P6-1 … P6-10) is complete in code. What was built, and where it differs from the design above:

* **Invoices and numbering (P6-1).** Drafts, finalise, void, org list/detail and an admin void endpoint. Numbers are `INV-<YYYY>-<6 digits>`, taken from a row-locked `invoice_number_sequences` row in the finalise transaction, so they are gap-free and unique under concurrency. Tax defaults to 0%. Proration credits are negative `PRORATION` items (migration `20261216090000_invoice_items_allow_negative_proration` relaxes `invoice_items_amount_ck`).
* **Payments core (P6-2).** `PaymentProviderRegistry` (USD to stripe, ETB to chapa, then arifpay), payment attempts for OPEN invoices (amount and currency always read from the invoice), and `PaymentsService.applyResult` as the single place a payment changes state (conditional updates, so repeats are no-ops). Success pays the invoice, applies the invoice intent and emits `payment.succeeded`, `invoice.paid` and audit events once. An amount or currency mismatch fails the attempt and leaves the invoice open. `POST /orgs/:orgId/billing/invoices/:id/pay` requires an `Idempotency-Key` (replay returns the stored response with `Idempotent-Replayed: true`; a different body on the same key is 409 `IDEMPOTENCY_KEY_REUSED`).
* **Providers (P6-4 to P6-6).** `StripePaymentProvider`, `ChapaPaymentProvider`, `ArifPayPaymentProvider` use plain `fetch` clients with a 10 s timeout; timeouts, 5xx and 4xx map to `PAYMENT_PROVIDER_ERROR` (502). An adapter is registered only when both its key and webhook secret are configured. The `FakePaymentProvider` is **opt-in** (SECURITY-REVIEW-P11 R-5): it is registered only when `FAKE_PAYMENT_PROVIDER_ENABLED=true` and `NODE_ENV` is not `production`, for any key a real adapter does not occupy; the flag set in production refuses to boot (billing-service and worker config), and outside `NODE_ENV=test` `FAKE_PROVIDER_WEBHOOK_SECRET` (>= 8 chars) must be configured — there is no default. ArifPay authenticates its notify call with a token in the notify URL (`?token=` is HMAC-SHA256 of `arifpay-notify` keyed with `ARIFPAY_WEBHOOK_SECRET`); the token is not bound to the body, so `verifyPayment` is the real guard.
* **Webhook pipeline (P6-3).** `POST /webhooks/:provider` (public, raw body): verify the signature (invalid is 400 and nothing is stored), insert with unique `(provider, provider_event_id)` (duplicate is 200, not reprocessed), then claim and process inline: resolve the payment by `(provider, reference)` (or by payment id plus matching organisation), call `verifyPayment`, then `applyResult`. Failures are recorded on the event (`FAILED`, `attempts`, `last_error`) and the provider still gets 200. Platform admins list failed events and replay them (`GET /admin/billing/webhook-events`, `POST .../:id/retry`, audited). Unknown references are stored as `IGNORED`.
* **Refunds (P6-3).** `POST /admin/billing/payments/:id/refund` (platform admin, `Idempotency-Key` required): partial or remaining amount, bounded by the unrefunded balance (422), provider called outside any transaction with the refund id as its idempotency key; payment becomes `PARTIALLY_REFUNDED` or `REFUNDED`; emits `payment.refunded` and audit.
* **Checkout and proration (P6-7).** `POST .../subscription/checkout` and `.../change-plan`: free to paid creates an OPEN invoice plus a payment, and the plan switches only after payment succeeds (invoice intent). Mid-period upgrades add a negative `PRORATION` credit for the unused time plus a charge for the remaining time of the new plan. Downgrades are scheduled for period end. A provider failure at checkout start answers 502, marks the attempt `FAILED` and voids the invoice created for that checkout (a plain `/pay` on an existing invoice leaves it OPEN). The return page is informational only; the UI polls the subscription with bounded polling and ignores return parameters.
* **Renewals, collection, reconciliation (P6-8).** Worker scans (defaults): `renewal-scan` every 5 min (renewal invoice `BILLING_RENEWAL_LEAD_HOURS` = 1 h before period end, one per period), `collect-scan` every 5 min (saved-method off-session charge, attempts at issue, +1, +3, +5 days, max 4, idempotency key `invoice:<id>:attempt:<n>`; no method means a payment link plus notification), and `reconcile-scan` every 15 min (PENDING payments older than `BILLING_RECONCILE_MIN_AGE_MINUTES` = 10 are re-verified with the provider; a provider error hands the claim back so the next scan retries). Lifecycle scans from Phase 5 move unpaid subscriptions to `past_due`, `suspended`, `expired`.
* **Payment methods (P6-9 backend).** Saved-method setup, list, set default and detach for providers with the `savedPaymentMethods` capability (Stripe); `payment_method.attached|detached` webhooks keep the local mirror in sync.
* **Web (P6-9).** Billing page tabs (overview, invoices, payment methods, profile), redirect to hosted checkout, invoice detail and the checkout return page.
* **PDF storage.** `invoice.finalized` triggers the worker `invoice.render-pdf` job; PDFs are written to the local directory `INVOICE_PDF_DIR` (same value for billing-service and worker; MinIO/S3 is a stub). The invoice PDF endpoint streams the file from billing-service directly.
* **Tests (P6-10).** `payments-security.int.test.ts` covers security test #7 end to end for the fake, Stripe, Chapa and ArifPay signature schemes (sequential and concurrent duplicates, replay, tampered body, cross-tenant metadata) and provider timeouts (checkout start, verify inside webhook processing). Reconciliation retry is covered in `renewals.int.test.ts`.

### Known gaps

* No real-provider sandbox tests: adapters are tested against mocked HTTP only.
* ArifPay request and response field shapes are unverified against the live API.
* Stripe off-session charging of saved methods is a TODO (`savedPaymentMethods` is off until the charge path is verified), so renewals fall back to a payment link.
* Refund webhooks (provider-initiated or asynchronous refund results) are not processed; refunds are applied from the synchronous provider response.
* `POST /payments/:id/verify` (manual verify of one payment) is not implemented; reconciliation covers it.
* Invoice PDFs are served directly by billing-service, not via a signed URL as designed in section 8.

