/**
 * billing-service public / tenant / admin API contracts (docs/API-CONTRACTS.md §6.9, §6.12, §6.16 (B);
 * docs/BILLING.md §3, §6, §7). Phase 5: catalog, subscriptions without payment, entitlements, usage.
 * Request objects are strict (unknown keys → 400), so a client can never smuggle prices, amounts, plan
 * keys or entitlements into a request — everything is read from the billing database (SECURITY §4 #8).
 */
import { z } from 'zod';

import { CURSOR_LIMIT_DEFAULT, CURSOR_LIMIT_MAX, PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX } from '../api/pagination.js';
import type { FeatureType, MeterResetPeriod } from './features.js';
import type { CheckoutResponse, PaymentProviderKey } from './payment-provider.js';
import {
  type BillingInterval,
  type InvoiceItemType,
  type InvoiceStatus,
  type PaymentStatus,
  SUBSCRIPTION_STATUSES,
  SUBSCRIPTION_TRANSITION_REASONS,
  type SubscriptionStatus,
  type SubscriptionTransitionReason,
} from './subscription.js';

// ---- views ---------------------------------------------------------------------------------------------

export interface PlanPriceView {
  id: string;
  currency: string;
  amountMinor: number;
  interval: BillingInterval;
  intervalCount: number;
  isActive: boolean;
}

export interface PlanEntitlementView {
  featureKey: string;
  featureName: string;
  type: FeatureType;
  enabled: boolean;
  /** null with enabled = unlimited. */
  limit: number | null;
  /** Metered feature with a hard cap (plan metadata `hardMeters`). */
  hard?: boolean;
}

/** GET /api/v1/public/plans — public, active plans with their active prices. */
export interface PublicPlan {
  id: string;
  key: string;
  name: string;
  description: string | null;
  trialDays: number;
  sortOrder: number;
  prices: PlanPriceView[];
  entitlements: PlanEntitlementView[];
}

/** GET /api/v1/orgs/:orgId/billing/plans */
export interface PlanWithPrices extends PublicPlan {
  isCurrent: boolean;
}

/** Admin view (inactive prices and private plans included). */
export interface AdminPlan extends PublicPlan {
  isPublic: boolean;
  isActive: boolean;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface FeatureView {
  id: string;
  key: string;
  name: string;
  description: string | null;
  type: FeatureType;
  unit: string | null;
  resetPeriod: MeterResetPeriod | null;
  moduleKey: string | null;
}

export interface SubscriptionView {
  id: string;
  organizationId: string;
  status: SubscriptionStatus;
  plan: { id: string; key: string; name: string };
  price: PlanPriceView;
  currency: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  trialStartsAt: string | null;
  trialEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  cancelledAt: string | null;
  endedAt: string | null;
  scheduledChange: { planPriceId: string; planKey: string; effectiveAt: string } | null;
  version: number;
  createdAt: string;
}

export interface SubscriptionEventView {
  id: string;
  subscriptionId: string;
  fromStatus: SubscriptionStatus | null;
  toStatus: SubscriptionStatus;
  reason: SubscriptionTransitionReason | (string & {});
  actorType: 'user' | 'platform_admin' | 'system' | 'webhook';
  actorUserId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

/**
 * POST …/billing/subscription/change-plan. Free / scheduled changes need no payment (`invoice`, `checkout` null).
 * Paid changes (new paid plan, upgrade) answer with the open invoice and a hosted checkout; the plan switches
 * only after the payment succeeds (`subscription` is still the current one).
 */
export interface ChangePlanResponse {
  subscription: SubscriptionView;
  effective: 'immediate' | 'period_end';
  /** Proration / first invoice when a payment is needed. */
  invoice: InvoiceSummaryView | null;
  checkoutUrl: string | null;
  checkout: CheckoutResponse | null;
}

/** POST …/billing/subscription/checkout — a free plan answers with the subscription, a paid plan with a checkout. */
export type CheckoutSubscriptionResponse = CheckoutResponse | { subscription: SubscriptionView };

export interface InvoiceSummaryView {
  id: string;
  number: string | null;
  status: InvoiceStatus;
  currency: string;
  totalMinor: number;
  amountPaidMinor: number;
  amountDueMinor: number;
  periodStart: string | null;
  periodEnd: string | null;
  issuedAt: string | null;
  dueAt: string | null;
  paidAt: string | null;
  createdAt: string;
}

export interface InvoiceItemView {
  id: string;
  type: InvoiceItemType;
  description: string;
  quantity: number;
  unitAmountMinor: number;
  amountMinor: number;
  planPriceId: string | null;
  periodStart: string | null;
  periodEnd: string | null;
}

/** GET …/billing/invoices/:invoiceId (payments arrive with P6 PaymentsModule). */
export interface InvoiceView extends InvoiceSummaryView {
  subscriptionId: string | null;
  subtotalMinor: number;
  discountMinor: number;
  taxRateBps: number;
  taxMinor: number;
  voidedAt: string | null;
  billingDetails: Record<string, unknown> | null;
  notes: string | null;
  items: InvoiceItemView[];
}

/** GET/PUT …/billing/profile. `taxExempt` is platform-managed (read-only for tenants). */
export interface BillingProfileView {
  legalName: string | null;
  email: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  country: string | null;
  taxId: string | null;
  taxExempt: boolean;
}

/** GET …/billing/payments[/:paymentId] */
export interface PaymentView {
  id: string;
  invoiceId: string | null;
  subscriptionId: string | null;
  paymentMethodId: string | null;
  provider: PaymentProviderKey;
  status: PaymentStatus;
  amountMinor: number;
  amountRefundedMinor: number;
  currency: string;
  failureCode: string | null;
  failureMessage: string | null;
  expiresAt: string | null;
  paidAt: string | null;
  createdAt: string;
}

/** Tokenised saved method — brand / last4 / expiry only, never a PAN. */
export interface PaymentMethodView {
  id: string;
  provider: PaymentProviderKey;
  type: 'card' | 'bank_account' | 'mobile_wallet' | 'other';
  brand: string | null;
  last4: string | null;
  expMonth: number | null;
  expYear: number | null;
  isDefault: boolean;
  status: 'active' | 'expired' | 'detached';
  createdAt: string;
}

/** POST …/billing/payment-methods/setup — hosted setup page (`setupUrl`) or `clientSecret` for Elements. */
export interface PaymentMethodSetupResponse {
  setupUrl?: string;
  clientSecret?: string;
}

export interface UsageSummary {
  featureKey: string;
  type: FeatureType;
  enabled: boolean;
  limit: number | null;
  /** null when the gauge could not be measured (e.g. core-api unreachable). */
  used: number | null;
  /** Metered features only. */
  periodStart: string | null;
  periodEnd: string | null;
}

export interface UsageRecordView {
  id: string;
  featureKey: string;
  quantity: number;
  periodStart: string;
  occurredAt: string;
  source: string | null;
}

export interface EntitlementOverrideView {
  featureKey: string;
  enabled: boolean;
  limit: number | null;
  reason: string;
  expiresAt: string | null;
  createdById: string | null;
  updatedAt: string;
}

export interface AdminSubscriptionView extends SubscriptionView {
  organizationName: string;
}

/** GET /admin/billing/payments[/:paymentId] — cross-tenant payment with its owning organization. */
export interface AdminPaymentView extends PaymentView {
  organizationId: string;
}

/** GET /admin/billing/invoices — cross-tenant invoice summary with its owning organization. */
export interface AdminInvoiceSummaryView extends InvoiceSummaryView {
  organizationId: string;
}

/** GET /admin/billing/invoices/:invoiceId */
export interface AdminInvoiceView extends InvoiceView {
  organizationId: string;
}

/** `meta.rule` values of billing 409/422 answers. */
export const BILLING_RULES = {
  /** The requested change needs a payment that cannot be started here (e.g. past-due: pay the open invoice). */
  PAYMENT_REQUIRED: 'payment_required',
  /** Checkout does not apply to the current subscription (use change-plan / pay the open invoice). */
  CHECKOUT_NOT_APPLICABLE: 'checkout_not_applicable',
  /** Proration would not result in an amount to charge (credit ≥ charge, or the period has elapsed). */
  PRORATION_NOT_POSITIVE: 'proration_not_positive',
  TRIAL_ALREADY_USED: 'trial_already_used',
  TRIAL_NOT_AVAILABLE: 'trial_not_available',
  /** A trial can only replace a free (or no) subscription. */
  PAID_SUBSCRIPTION_LIVE: 'paid_subscription_live',
  NO_LIVE_SUBSCRIPTION: 'no_live_subscription',
  SAME_PLAN: 'same_plan',
  PRICE_NOT_AVAILABLE: 'price_not_available',
  /** Downgrade rejected: current usage exceeds the target plan's limits (`meta.feature`, `meta.limit`, `meta.current`). */
  OVER_LIMIT: 'over_limit',
  NOT_CANCELLABLE_AT_PERIOD_END: 'not_cancellable_at_period_end',
  NOTHING_TO_RESUME: 'nothing_to_resume',
  PRICE_IMMUTABLE: 'price_immutable',
  UNKNOWN_FEATURE: 'unknown_feature',
  FEATURE_TYPE_MISMATCH: 'feature_type_mismatch',
  PLAN_IN_USE: 'plan_in_use',
  /** The chosen payment provider cannot do this (e.g. saved payment methods on Chapa / ArifPay). */
  PROVIDER_NOT_SUPPORTED: 'provider_not_supported',
} as const;
export type BillingRule = (typeof BILLING_RULES)[keyof typeof BILLING_RULES];

// ---- request schemas --------------------------------------------------------------------------------------

const currencySchema = z.string().regex(/^[A-Z]{3}$/, 'must be an ISO-4217 code (upper-case)');
const pageQuery = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(PAGE_SIZE_DEFAULT),
};
const featureKeySchema = z
  .string()
  .max(128)
  .regex(/^(flag|limit|meter|module)\.[a-z0-9][a-z0-9._-]*$/, 'is not a feature key');
const planKeySchema = z
  .string()
  .min(2)
  .max(48)
  .regex(/^[a-z0-9][a-z0-9_-]*[a-z0-9]$/, 'must be lower-case letters, digits, "_" or "-"');
const safeLimit = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** GET /public/plans and GET /orgs/:orgId/billing/plans */
export const listPlansQuerySchema = z.strictObject({ currency: currencySchema.optional() });
export type ListPlansQuery = z.infer<typeof listPlansQuerySchema>;

/** POST /orgs/:orgId/billing/subscription/trial */
export const startTrialRequestSchema = z.strictObject({ planPriceId: z.uuid() });
export type StartTrialRequest = z.infer<typeof startTrialRequestSchema>;

/** POST /orgs/:orgId/billing/subscription/change-plan [Idem] (`provider` / urls used when a payment is needed). */
export const changePlanRequestSchema = z.strictObject({
  planPriceId: z.uuid(),
  provider: z.enum(['stripe', 'chapa', 'arifpay']).optional(),
  successUrl: z.url().optional(),
  cancelUrl: z.url().optional(),
});
export type ChangePlanRequest = z.infer<typeof changePlanRequestSchema>;

/** POST /orgs/:orgId/billing/subscription/checkout [Idem] */
export const checkoutRequestSchema = z.strictObject({
  planPriceId: z.uuid(),
  provider: z.enum(['stripe', 'chapa', 'arifpay']),
  successUrl: z.url().optional(),
  cancelUrl: z.url().optional(),
});

/** POST /orgs/:orgId/billing/subscription/cancel */
export const cancelSubscriptionRequestSchema = z.strictObject({
  atPeriodEnd: z.boolean(),
  reason: z.string().trim().min(1).max(500).optional(),
});
export type CancelSubscriptionRequest = z.infer<typeof cancelSubscriptionRequestSchema>;

/** GET /orgs/:orgId/billing/subscription/history [page] */
export const subscriptionHistoryQuerySchema = z.strictObject({ ...pageQuery });
export type SubscriptionHistoryQuery = z.infer<typeof subscriptionHistoryQuerySchema>;

/** PUT /orgs/:orgId/billing/profile — provided fields are updated, `null` clears; `taxExempt` is not accepted. */
const profileText = (max: number) => z.string().trim().min(1).max(max).nullable().optional();
export const billingProfileInputSchema = z.strictObject({
  legalName: profileText(200),
  email: z.email().max(254).nullable().optional(),
  addressLine1: profileText(200),
  addressLine2: profileText(200),
  city: profileText(100),
  region: profileText(100),
  postalCode: profileText(20),
  country: z
    .string()
    .regex(/^[A-Z]{2}$/, 'must be an ISO-3166 alpha-2 code (upper-case)')
    .nullable()
    .optional(),
  taxId: profileText(64),
});
export type BillingProfileInput = z.infer<typeof billingProfileInputSchema>;

/** GET /orgs/:orgId/billing/payments [page] */
export const listPaymentsQuerySchema = z.strictObject({
  ...pageQuery,
  status: z
    .enum([
      'pending',
      'requires_action',
      'processing',
      'succeeded',
      'failed',
      'cancelled',
      'expired',
      'refunded',
      'partially_refunded',
    ])
    .optional(),
  invoiceId: z.uuid().optional(),
});
export type ListPaymentsQuery = z.infer<typeof listPaymentsQuerySchema>;

/** POST /orgs/:orgId/billing/payment-methods/setup [Idem] */
export const setupPaymentMethodRequestSchema = z.strictObject({
  provider: z.enum(['stripe', 'chapa', 'arifpay']).default('stripe'),
});
export type SetupPaymentMethodRequest = z.infer<typeof setupPaymentMethodRequestSchema>;

/** GET /orgs/:orgId/billing/invoices [page] */
export const listInvoicesQuerySchema = z.strictObject({
  ...pageQuery,
  status: z.enum(['draft', 'open', 'paid', 'void', 'uncollectible']).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});
export type ListInvoicesQuery = z.infer<typeof listInvoicesQuerySchema>;

/** POST /orgs/:orgId/billing/invoices/:invoiceId/pay [Idem] — amount/currency always come from the invoice. */
export const payInvoiceRequestSchema = z.strictObject({
  /** Omitted → routed by invoice currency (USD → stripe, ETB → chapa). */
  provider: z.enum(['stripe', 'chapa', 'arifpay']).optional(),
  successUrl: z.url().optional(),
  cancelUrl: z.url().optional(),
});
export type PayInvoiceRequest = z.infer<typeof payInvoiceRequestSchema>;

/** GET /orgs/:orgId/billing/usage */
export const usageQuerySchema = z.strictObject({
  featureKey: featureKeySchema.optional(),
  periodStart: z.iso.datetime().optional(),
});
export type UsageQuery = z.infer<typeof usageQuerySchema>;

/** GET /orgs/:orgId/billing/usage/records [cursor] */
export const usageRecordsQuerySchema = z.strictObject({
  featureKey: featureKeySchema.optional(),
  limit: z.coerce.number().int().min(1).max(CURSOR_LIMIT_MAX).default(CURSOR_LIMIT_DEFAULT),
  cursor: z.string().max(512).optional(),
});
export type UsageRecordsQuery = z.infer<typeof usageRecordsQuerySchema>;

// ---- platform admin (/admin/billing/*) ---------------------------------------------------------------------

/** GET /admin/billing/plans */
export const adminListPlansQuerySchema = z.strictObject({ includeInactive: z.enum(['true', 'false']).optional() });
export type AdminListPlansQuery = z.infer<typeof adminListPlansQuerySchema>;

const planMetadataSchema = z
  .strictObject({
    /** Metered feature keys whose limit is a hard cap (over-limit → LIMIT_EXCEEDED). */
    hardMeters: z.array(featureKeySchema).max(50).optional(),
  })
  .nullable();

/** POST /admin/billing/plans */
export const createPlanRequestSchema = z.strictObject({
  key: planKeySchema,
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).nullable().optional(),
  isPublic: z.boolean().default(true),
  trialDays: z.number().int().min(0).max(365).default(0),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  metadata: planMetadataSchema.optional(),
});
export type CreatePlanRequest = z.infer<typeof createPlanRequestSchema>;

/** PATCH /admin/billing/plans/:planId */
export const updatePlanRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    isPublic: z.boolean().optional(),
    isActive: z.boolean().optional(),
    trialDays: z.number().int().min(0).max(365).optional(),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
    metadata: planMetadataSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'at least one field is required');
export type UpdatePlanRequest = z.infer<typeof updatePlanRequestSchema>;

/** PUT /admin/billing/plans/:planId/entitlements — full replacement. */
export const setPlanEntitlementsRequestSchema = z.strictObject({
  entitlements: z
    .array(
      z.strictObject({
        featureKey: featureKeySchema,
        enabled: z.boolean(),
        limitValue: safeLimit.nullable().optional(),
      }),
    )
    .max(500)
    .refine((list) => new Set(list.map((e) => e.featureKey)).size === list.length, 'duplicate featureKey'),
});
export type SetPlanEntitlementsRequest = z.infer<typeof setPlanEntitlementsRequestSchema>;

/** POST /admin/billing/plans/:planId/prices — new immutable row; replaces the active price of the same kind. */
export const addPlanPriceRequestSchema = z.strictObject({
  currency: currencySchema,
  amountMinor: safeLimit,
  interval: z.enum(['month', 'year']),
  intervalCount: z.number().int().min(1).max(36).default(1),
});
export type AddPlanPriceRequest = z.infer<typeof addPlanPriceRequestSchema>;

/** PUT /admin/billing/organizations/:orgId/entitlement-overrides */
export const upsertEntitlementOverrideRequestSchema = z.strictObject({
  featureKey: featureKeySchema,
  enabled: z.boolean(),
  limitValue: safeLimit.nullable().optional(),
  reason: z.string().trim().min(1).max(500),
  expiresAt: z.iso.datetime().nullable().optional(),
});
export type UpsertEntitlementOverrideRequest = z.infer<typeof upsertEntitlementOverrideRequestSchema>;

/** GET /admin/billing/subscriptions [page] */
export const adminListSubscriptionsQuerySchema = z.strictObject({
  ...pageQuery,
  status: z.enum(SUBSCRIPTION_STATUSES).optional(),
  planKey: planKeySchema.optional(),
  organizationId: z.uuid().optional(),
});
export type AdminListSubscriptionsQuery = z.infer<typeof adminListSubscriptionsQuerySchema>;

/** GET /admin/billing/payments [page] */
export const adminListPaymentsQuerySchema = z.strictObject({
  ...pageQuery,
  status: listPaymentsQuerySchema.shape.status,
  organizationId: z.uuid().optional(),
  invoiceId: z.uuid().optional(),
  provider: z.enum(['stripe', 'chapa', 'arifpay', 'manual']).optional(),
});
export type AdminListPaymentsQuery = z.infer<typeof adminListPaymentsQuerySchema>;

/** GET /admin/billing/invoices [page] */
export const adminListInvoicesQuerySchema = z.strictObject({
  ...pageQuery,
  status: listInvoicesQuerySchema.shape.status,
  organizationId: z.uuid().optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});
export type AdminListInvoicesQuery = z.infer<typeof adminListInvoicesQuerySchema>;

/** POST /admin/billing/subscriptions/:id/transition — state machine enforced. */
export const adminTransitionRequestSchema = z.strictObject({
  to: z.enum(SUBSCRIPTION_STATUSES),
  reason: z.enum(SUBSCRIPTION_TRANSITION_REASONS).default('admin_manual_transition'),
  note: z.string().trim().max(500).optional(),
});
export type AdminTransitionRequest = z.infer<typeof adminTransitionRequestSchema>;

/** POST /admin/billing/invoices/:invoiceId/void — OPEN, unpaid invoices only. */
export const adminVoidInvoiceRequestSchema = z.strictObject({
  reason: z.string().trim().min(1).max(500).optional(),
});
export type AdminVoidInvoiceRequest = z.infer<typeof adminVoidInvoiceRequestSchema>;

/** POST /admin/billing/payments/:paymentId/refund [Idem] — omit `amountMinor` to refund the remaining amount. */
export const adminRefundPaymentRequestSchema = z.strictObject({
  amountMinor: z.number().int().positive().optional(),
  reason: z.string().trim().min(1).max(500),
});
export type AdminRefundPaymentRequest = z.infer<typeof adminRefundPaymentRequestSchema>;

export interface RefundView {
  id: string;
  paymentId: string;
  organizationId: string;
  provider: PaymentProviderKey;
  amountMinor: number;
  currency: string;
  status: 'pending' | 'succeeded' | 'failed';
  providerRefundId: string | null;
  reason: string | null;
  createdAt: string;
}

/** POST /admin/billing/accounts/:orgId/ensure */
export const adminEnsureAccountRequestSchema = z.strictObject({
  organizationName: z.string().trim().min(1).max(200),
});
export type AdminEnsureAccountRequest = z.infer<typeof adminEnsureAccountRequestSchema>;

/** POST /internal/v1/accounts/:orgId/ensure */
export const ensureBillingAccountRequestSchema = z.strictObject({
  organizationName: z.string().trim().min(1).max(200),
});
