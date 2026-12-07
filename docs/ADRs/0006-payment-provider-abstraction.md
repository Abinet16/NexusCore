# ADR-0006: Provider-independent payments; app-managed subscriptions

- Status: Accepted (user approval 2026-12-07) · Date: 2026-12-05

## Context
Stripe supports native recurring billing; Chapa and ArifPay are primarily one-off hosted checkouts (ETB). Using Stripe Billing for some orgs and a home-grown scheduler for others would create two subscription models.

## Decision
NexusCore owns the subscription lifecycle, renewal schedule, invoicing and entitlements for all providers. Providers only collect payments via a `PaymentProvider` interface (createCheckoutSession, verifyPayment, refundPayment, verifyWebhook, optional saved-method charges). Stripe renewals use saved payment methods off-session; Chapa/ArifPay renewals send a hosted payment link per invoice. Webhooks are deduplicated by `(provider, provider_event_id)` and payments are always verified server-to-server before being applied. Provider code lives only in PaymentsModule adapters.

## Consequences
+ One subscription state machine and one invoice model regardless of provider; adding a provider = one adapter.
+ Consistent entitlement behaviour.
− We implement dunning/renewal logic ourselves (worker jobs) instead of using Stripe Billing features.
− Chapa/ArifPay renewals require customer action each period.
