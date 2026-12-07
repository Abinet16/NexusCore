# NexusCore — Entity Relationship Diagrams

Status: **Revision 2 — schema per service (2026-12-07)** · Sources of truth: [`db-core/schema.prisma`](../packages/db-core/prisma/schema.prisma) (Postgres schema `core`) and [`db-billing/schema.prisma`](../packages/db-billing/prisma/schema.prisma) (Postgres schema `billing`) · Narrative: [DATABASE.md](./DATABASE.md)

Diagrams §2–§3 and §6–§7 are the **core** schema; §4–§5 are the **billing** schema. Relationships drawn are real foreign keys **within one schema only**. Cross-service references (no FK) are listed in §8 and drawn only in the overview with dotted labels. `*_by_id` soft references are omitted.

## 1. Overview (two schemas)

```mermaid
flowchart LR
  subgraph core["schema core (core-api)"]
    USERS --- MEMBERSHIPS --- ORGANIZATIONS
    ORGANIZATIONS --- ROLES
    MEMBERSHIPS --- MEMBERSHIP_ROLES
    ORGANIZATIONS --- MODULE_INSTALLATIONS --- MODULES
    ORGANIZATIONS --- AUDIT_LOGS
  end
  subgraph billing["schema billing (billing-service)"]
    BILLING_ACCOUNTS --- SUBSCRIPTIONS --- PLANS
    BILLING_ACCOUNTS --- INVOICES --- PAYMENTS
    PLANS --- PLAN_ENTITLEMENTS --- FEATURES
  end
  ORGANIZATIONS -. "organization_id (by id, no FK)" .- BILLING_ACCOUNTS
  MODULES -. "features.module_key (by key)" .- FEATURES
  USERS -. "actor_user_id / *_by_id (by id)" .- SUBSCRIPTIONS
```

## 2. Core schema — identity & tenancy

```mermaid
erDiagram
  USERS {
    uuid id PK
    string email UK
    boolean email_verified
    string name
    platform_role platform_role
    timestamp disabled_at
  }
  SESSIONS {
    uuid id PK
    string token UK
    uuid user_id FK
    timestamp expires_at
    string ip_address
  }
  ACCOUNTS {
    uuid id PK
    uuid user_id FK
    string provider_id
    string account_id
    string password "hash, credential provider only"
  }
  VERIFICATIONS {
    uuid id PK
    string identifier
    string value
    timestamp expires_at
  }
  ORGANIZATIONS {
    uuid id PK
    string slug UK
    string name
    organization_status status
    int authz_version
    int entitlements_version
    timestamp deleted_at
  }
  MEMBERSHIPS {
    uuid id PK
    uuid organization_id FK
    uuid user_id FK
    membership_status status
    timestamp joined_at
    timestamp removed_at
  }
  INVITATIONS {
    uuid id PK
    uuid organization_id FK
    string email
    string token_hash UK
    invitation_status status
    timestamp expires_at
  }
  INVITATION_ROLES {
    uuid invitation_id PK,FK
    uuid role_id PK,FK
  }
  USER_SETTINGS {
    uuid id PK
    uuid user_id FK
    string key
    jsonb value
  }

  USERS ||--o{ SESSIONS : has
  USERS ||--o{ ACCOUNTS : has
  USERS ||--o{ MEMBERSHIPS : "member of"
  USERS ||--o{ USER_SETTINGS : has
  ORGANIZATIONS ||--o{ MEMBERSHIPS : has
  ORGANIZATIONS ||--o{ INVITATIONS : issues
  INVITATIONS ||--o{ INVITATION_ROLES : "grants on accept"
  ROLES ||--o{ INVITATION_ROLES : referenced
```

Unique: `memberships(organization_id, user_id)`; partial unique pending `invitations(organization_id, email)`.

## 3. Core schema — authorization

```mermaid
erDiagram
  ROLES {
    uuid id PK
    uuid organization_id FK "NULL = system role"
    string key "UK per org"
    string name
    boolean is_system
  }
  PERMISSIONS {
    uuid id PK
    string key UK
    uuid module_id FK "NULL = core"
    text_array scopable_resource_types
    boolean is_deprecated
  }
  ROLE_PERMISSIONS {
    uuid role_id PK,FK
    uuid permission_id PK,FK
  }
  MEMBERSHIP_ROLES {
    uuid id PK
    uuid organization_id FK
    uuid membership_id FK
    uuid role_id FK
    string scope_type "organization | resource type"
    string scope_id "org id | resource id"
  }
  MEMBERSHIP_PERMISSION_OVERRIDES {
    uuid id PK
    uuid organization_id FK
    uuid membership_id FK
    uuid permission_id FK
    permission_effect effect "ALLOW | DENY"
    string scope_type
    string scope_id
    timestamp expires_at
  }
  MODULES {
    uuid id PK
    string key UK
  }

  ORGANIZATIONS ||--o{ ROLES : "custom roles"
  ROLES ||--o{ ROLE_PERMISSIONS : grants
  PERMISSIONS ||--o{ ROLE_PERMISSIONS : "included in"
  MEMBERSHIPS ||--o{ MEMBERSHIP_ROLES : has
  ROLES ||--o{ MEMBERSHIP_ROLES : "assigned via"
  ORGANIZATIONS ||--o{ MEMBERSHIP_ROLES : scopes
  MEMBERSHIPS ||--o{ MEMBERSHIP_PERMISSION_OVERRIDES : has
  PERMISSIONS ||--o{ MEMBERSHIP_PERMISSION_OVERRIDES : targets
  ORGANIZATIONS ||--o{ MEMBERSHIP_PERMISSION_OVERRIDES : scopes
  MODULES |o--o{ PERMISSIONS : contributes
```

Unique: `membership_roles(membership_id, role_id, scope_type, scope_id)`, `membership_permission_overrides(membership_id, permission_id, scope_type, scope_id)`.

## 4. Billing schema — accounts, plans, entitlements, subscriptions, usage

```mermaid
erDiagram
  BILLING_ACCOUNTS {
    uuid id PK
    uuid organization_id UK "= core.organizations.id (no FK)"
    string organization_name "mirror"
    organization_status_mirror organization_status "mirror"
    int entitlements_version "authoritative"
    string billing_email
    char2 country
    boolean tax_exempt
    timestamp trial_used_at
  }
  PLANS {
    uuid id PK
    string key UK
    int trial_days
    boolean is_public
    boolean is_active
  }
  PLAN_PRICES {
    uuid id PK
    uuid plan_id FK
    char3 currency
    bigint amount_minor
    billing_interval interval
    int interval_count
    boolean is_active
  }
  FEATURES {
    uuid id PK
    string key UK "flag. limit. meter. module."
    feature_type type
    meter_reset_period reset_period
    string module_key "= core.modules.key (no FK)"
  }
  PLAN_ENTITLEMENTS {
    uuid id PK
    uuid plan_id FK
    uuid feature_id FK
    boolean enabled
    bigint limit_value "NULL = unlimited"
  }
  ORGANIZATION_ENTITLEMENT_OVERRIDES {
    uuid id PK
    uuid organization_id FK
    uuid feature_id FK
    boolean enabled
    bigint limit_value
    timestamp expires_at
  }
  SUBSCRIPTIONS {
    uuid id PK
    uuid organization_id FK
    uuid plan_id FK
    uuid plan_price_id FK
    uuid scheduled_plan_price_id FK
    uuid default_payment_method_id FK
    subscription_status status
    timestamp current_period_start
    timestamp current_period_end
    timestamp trial_ends_at
    boolean cancel_at_period_end
    int version
  }
  SUBSCRIPTION_EVENTS {
    uuid id PK
    uuid subscription_id FK
    uuid organization_id FK
    subscription_status from_status
    subscription_status to_status
    string reason
    actor_type actor_type
  }
  USAGE_RECORDS {
    uuid id PK
    uuid organization_id FK
    uuid feature_id FK
    bigint quantity
    timestamp period_start
    string idempotency_key UK
  }
  USAGE_COUNTERS {
    uuid id PK
    uuid organization_id FK
    uuid feature_id FK
    timestamp period_start
    bigint used
  }

  PLANS ||--o{ PLAN_PRICES : "priced as"
  PLANS ||--o{ PLAN_ENTITLEMENTS : grants
  FEATURES ||--o{ PLAN_ENTITLEMENTS : "granted by"
  FEATURES ||--o{ ORGANIZATION_ENTITLEMENT_OVERRIDES : "overridden by"
  BILLING_ACCOUNTS ||--o{ ORGANIZATION_ENTITLEMENT_OVERRIDES : has
  BILLING_ACCOUNTS ||--o{ SUBSCRIPTIONS : has
  PLANS ||--o{ SUBSCRIPTIONS : "current plan"
  PLAN_PRICES ||--o{ SUBSCRIPTIONS : "current price"
  PLAN_PRICES |o--o{ SUBSCRIPTIONS : "scheduled price"
  SUBSCRIPTIONS ||--o{ SUBSCRIPTION_EVENTS : "history"
  BILLING_ACCOUNTS ||--o{ USAGE_RECORDS : records
  FEATURES ||--o{ USAGE_RECORDS : measures
  BILLING_ACCOUNTS ||--o{ USAGE_COUNTERS : aggregates
  BILLING_ACCOUNTS ||--o{ SUBSCRIPTION_EVENTS : logs
  FEATURES ||--o{ USAGE_COUNTERS : measures
```

Partial unique: one live subscription per org (status in TRIALING/ACTIVE/PAST_DUE/SUSPENDED).

## 5. Billing schema — customers, invoices, payments, webhooks

```mermaid
erDiagram
  BILLING_ACCOUNTS {
    uuid organization_id UK
  }
  BILLING_SETTINGS {
    string key PK
    jsonb value
  }
  BILLING_CUSTOMERS {
    uuid id PK
    uuid organization_id FK
    payment_provider_key provider
    string provider_customer_id
  }
  PAYMENT_METHODS {
    uuid id PK
    uuid organization_id FK
    payment_provider_key provider
    string provider_payment_method_id
    payment_method_type type
    string last4
    boolean is_default
    payment_method_status status
  }
  INVOICES {
    uuid id PK
    uuid organization_id FK
    uuid subscription_id FK
    string number UK
    invoice_status status
    char3 currency
    bigint subtotal_minor
    bigint discount_minor
    int tax_rate_bps
    bigint tax_minor
    bigint total_minor
    bigint amount_paid_minor
    bigint amount_due_minor
    timestamp due_at
  }
  INVOICE_ITEMS {
    uuid id PK
    uuid invoice_id FK
    uuid organization_id FK
    invoice_item_type type
    int quantity
    bigint unit_amount_minor
    bigint amount_minor
    uuid plan_price_id FK
    uuid feature_id FK
  }
  INVOICE_NUMBER_SEQUENCES {
    string id PK "INV-2026"
    int last_value
  }
  PAYMENTS {
    uuid id PK
    uuid organization_id FK
    uuid invoice_id FK
    uuid subscription_id FK
    uuid payment_method_id FK
    payment_provider_key provider
    string provider_reference "UK with provider"
    payment_status status
    bigint amount_minor
    bigint amount_refunded_minor
    char3 currency
    string idempotency_key UK
  }
  REFUNDS {
    uuid id PK
    uuid payment_id FK
    uuid organization_id FK
    string provider_refund_id
    bigint amount_minor
    refund_status status
    string idempotency_key UK
  }
  WEBHOOK_EVENTS {
    uuid id PK
    payment_provider_key provider
    string provider_event_id "UK with provider"
    string event_type
    webhook_event_status status
    boolean signature_valid
    jsonb payload
    uuid payment_id FK
  }
  IDEMPOTENCY_KEYS {
    uuid id PK
    string scope
    string key "UK with scope"
    string request_hash
    int response_status
  }

  BILLING_ACCOUNTS ||--o{ BILLING_CUSTOMERS : has
  BILLING_ACCOUNTS ||--o{ PAYMENT_METHODS : has
  BILLING_ACCOUNTS ||--o{ INVOICES : billed
  SUBSCRIPTIONS |o--o{ INVOICES : generates
  INVOICES ||--o{ INVOICE_ITEMS : contains
  PLAN_PRICES |o--o{ INVOICE_ITEMS : "priced by"
  FEATURES |o--o{ INVOICE_ITEMS : "usage of"
  INVOICES |o--o{ PAYMENTS : "attempts"
  SUBSCRIPTIONS |o--o{ PAYMENTS : "for"
  PAYMENT_METHODS |o--o{ PAYMENTS : "charged"
  PAYMENT_METHODS |o--o{ SUBSCRIPTIONS : "default for"
  BILLING_ACCOUNTS ||--o{ PAYMENTS : "paid by"
  BILLING_ACCOUNTS ||--o{ REFUNDS : refunds
  PAYMENTS ||--o{ REFUNDS : refunded
  PAYMENTS |o--o{ WEBHOOK_EVENTS : "reported by"
```

## 6. Core schema — audit, settings, notifications, infra

```mermaid
erDiagram
  AUDIT_LOGS {
    uuid id PK
    uuid organization_id FK "NULL = platform"
    actor_type actor_type
    uuid actor_user_id
    string action
    audit_outcome outcome
    string resource_type
    string resource_id
    jsonb metadata
    string request_id
    timestamp created_at
  }
  ORGANIZATION_SETTINGS {
    uuid id PK
    uuid organization_id FK
    string key
    jsonb value
  }
  PLATFORM_SETTINGS {
    string key PK
    jsonb value
  }
  NOTIFICATIONS {
    uuid id PK
    uuid organization_id FK
    uuid user_id FK
    string type
    string title
    timestamp read_at
  }
  NOTIFICATION_PREFERENCES {
    uuid id PK
    uuid user_id FK
    string type
    notification_channel channel
    boolean enabled
  }
  NOTIFICATION_DELIVERIES {
    uuid id PK
    uuid notification_id FK
    notification_channel channel
    delivery_status status
    int attempts
  }
  OUTBOX_EVENTS {
    uuid id PK
    string type
    string aggregate_type
    string aggregate_id
    uuid organization_id
    string traceparent
    outbox_status status
    timestamp available_at
  }
  INBOX_EVENTS {
    uuid event_id PK
    string consumer PK
    string event_type
    timestamp processed_at
  }

  ORGANIZATIONS |o--o{ AUDIT_LOGS : records
  ORGANIZATIONS ||--o{ ORGANIZATION_SETTINGS : configures
  USERS ||--o{ NOTIFICATIONS : receives
  ORGANIZATIONS |o--o{ NOTIFICATIONS : "context of"
  USERS ||--o{ NOTIFICATION_PREFERENCES : sets
  NOTIFICATIONS ||--o{ NOTIFICATION_DELIVERIES : "delivered via"
```

## 7. Core schema — modules

```mermaid
erDiagram
  MODULES {
    uuid id PK
    string key UK
    string name
    boolean is_first_party
    module_status status
  }
  MODULE_VERSIONS {
    uuid id PK
    uuid module_id FK
    string version "UK with module"
    jsonb manifest
    string manifest_checksum
    boolean is_published
  }
  MODULE_DEPENDENCIES {
    uuid id PK
    uuid module_version_id FK
    uuid depends_on_module_id FK
    string version_range
  }
  MODULE_INSTALLATIONS {
    uuid id PK
    uuid organization_id FK
    uuid module_id FK "UK with org"
    uuid module_version_id FK
    module_installation_status status
    timestamp activated_at
  }
  MODULE_CONFIGURATIONS {
    uuid id PK
    uuid installation_id FK,UK
    uuid organization_id FK
    jsonb values
    string schema_version
  }

  MODULES ||--o{ MODULE_VERSIONS : versions
  MODULE_VERSIONS ||--o{ MODULE_DEPENDENCIES : declares
  MODULES ||--o{ MODULE_DEPENDENCIES : "depended on"
  ORGANIZATIONS ||--o{ MODULE_INSTALLATIONS : installs
  MODULES ||--o{ MODULE_INSTALLATIONS : "installed as"
  MODULE_VERSIONS ||--o{ MODULE_INSTALLATIONS : "pinned version"
  MODULE_INSTALLATIONS ||--o| MODULE_CONFIGURATIONS : configured
  ORGANIZATIONS ||--o{ MODULE_CONFIGURATIONS : owns
  MODULES |o--o{ PERMISSIONS : contributes
```

Both schemas also contain `OUTBOX_EVENTS`, `INBOX_EVENTS` and `IDEMPOTENCY_KEYS` (same shape).

## 8. Cross-service references (no foreign keys)

| Column(s) | Refers to | Integrity mechanism |
|---|---|---|
| `billing.billing_accounts.organization_id` and every billing `organization_id` | `core.organizations.id` | provisioning saga (`organization.created`), `ensure` repair, `organization.deleted` closes account |
| `billing.billing_accounts.organization_name/organization_status` | `core.organizations.name/status` | mirrored by `organization.updated` / `organization.status_changed` |
| `core.organizations.entitlements_version` | `billing.billing_accounts.entitlements_version` | mirrored by `entitlements.changed`; live value in Redis `ent:ver:{orgId}` |
| `billing.features.module_key` | `core.modules.key` | both derive from the same bundled module manifests |
| `billing.*.actor_user_id`, `*_by_id` | `core.users.id` | attribution only |
| `core.audit_logs` rows with `metadata.source="billing-service"` | billing entities (`resource_type/resource_id`) | written from `audit.record_requested` events |
