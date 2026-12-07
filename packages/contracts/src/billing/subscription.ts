/**
 * Subscription lifecycle. Authoritative transition table: docs/BILLING.md §3.1.
 */

export const SUBSCRIPTION_STATUSES = [
  'trialing',
  'active',
  'past_due',
  'suspended',
  'cancelled',
  'expired',
] as const;

export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const LIVE_SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'suspended'] as const satisfies readonly SubscriptionStatus[];
export const TERMINAL_SUBSCRIPTION_STATUSES = ['cancelled', 'expired'] as const satisfies readonly SubscriptionStatus[];

/** Statuses a brand-new subscription may start in. */
export const INITIAL_SUBSCRIPTION_STATUSES = ['trialing', 'active'] as const satisfies readonly SubscriptionStatus[];

/**
 * Valid transitions: from → allowed targets. `active → active` covers renewal / plan change.
 * Any transition not listed is invalid (409 INVALID_STATE_TRANSITION).
 */
export const SUBSCRIPTION_TRANSITIONS = {
  trialing: ['active', 'past_due', 'cancelled', 'expired'],
  active: ['active', 'past_due', 'cancelled'],
  past_due: ['active', 'suspended', 'cancelled'],
  suspended: ['active', 'cancelled', 'expired'],
  cancelled: [],
  expired: [],
} as const satisfies Record<SubscriptionStatus, readonly SubscriptionStatus[]>;

export type AllowedNextStatus<S extends SubscriptionStatus> = (typeof SUBSCRIPTION_TRANSITIONS)[S][number];

/** Machine reason codes recorded in subscription_events.reason. */
export const SUBSCRIPTION_TRANSITION_REASONS = [
  'trial_started',
  'free_plan_selected',
  'payment_succeeded',
  'trial_converted',
  'trial_ended_payment_failed',
  'trial_ended_without_payment',
  'renewed',
  'plan_changed',
  'renewal_payment_failed',
  'invoice_overdue',
  'grace_period_elapsed',
  'suspension_period_elapsed',
  'cancelled_by_customer',
  'cancelled_by_admin',
  'cancelled_immediately',
  'period_end_with_cancel_at_period_end',
  'admin_manual_transition',
  'organization_deleted',
] as const;

export type SubscriptionTransitionReason = (typeof SUBSCRIPTION_TRANSITION_REASONS)[number];

export type BillingInterval = 'month' | 'year';
export type InvoiceStatus = 'draft' | 'open' | 'paid' | 'void' | 'uncollectible';
export type InvoiceItemType = 'subscription' | 'proration' | 'usage' | 'discount' | 'adjustment';
export type PaymentStatus =
  | 'pending'
  | 'requires_action'
  | 'processing'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'expired'
  | 'refunded'
  | 'partially_refunded';

/** Platform setting keys and defaults affecting the lifecycle (docs/BILLING.md §3, §7). */
export const BILLING_SETTING_DEFAULTS = {
  'billing.grace_period_days': 7,
  'billing.suspension_days': 30,
  'billing.payment_terms_days': 0,
  'billing.fallback_plan_key': 'free',
  /** Plan started for a new organization by the provisioning saga. */
  'billing.default_plan_key': 'free',
  'billing.tax_rate_bps': 0,
  'billing.trial_reminder_days': 3,
} as const;
