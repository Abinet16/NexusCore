/**
 * Provider-independent payment interface (ADR-0006). See docs/BILLING.md §4.
 * Implementations live only in billing-service PaymentsModule adapters (apps/billing-service).
 */
import type { CurrencyCode, Money } from './money.js';

export const PAYMENT_PROVIDERS = ['stripe', 'chapa', 'arifpay', 'manual'] as const;
export type PaymentProviderKey = (typeof PAYMENT_PROVIDERS)[number];

export interface ProviderCapabilities {
  /** Off-session charges with saved payment methods (renewals). */
  savedPaymentMethods: boolean;
  refunds: boolean;
  partialRefunds: boolean;
  /** Allowed currencies (config-driven). */
  currencies: CurrencyCode[];
}

export interface CheckoutInput {
  /** Our payments.id — used as provider reference / tx_ref / nonce. */
  paymentId: string;
  idempotencyKey: string;
  organizationId: string;
  invoiceId: string;
  amount: Money;
  description: string;
  customer: { email: string; name?: string; providerCustomerId?: string };
  /** Our return page; the server verifies payment — redirect params are untrusted. */
  successUrl: string;
  cancelUrl: string;
  webhookUrl: string;
  savePaymentMethod: boolean;
  expiresAt: Date;
  /** Informational only; never trusted on the way back. */
  metadata: Record<string, string>;
}

export interface CheckoutResult {
  providerReference: string;
  providerCheckoutId?: string;
  checkoutUrl: string;
  expiresAt: Date;
}

export interface VerifyPaymentInput {
  paymentId: string;
  providerReference: string;
}

export type ProviderPaymentStatus =
  'pending' | 'requires_action' | 'processing' | 'succeeded' | 'failed' | 'cancelled' | 'expired';

export interface ProviderPaymentMethodInfo {
  providerPaymentMethodId: string;
  type: 'card' | 'bank_account' | 'mobile_wallet' | 'other';
  brand?: string;
  last4?: string;
  expMonth?: number;
  expYear?: number;
}

export interface PaymentResult {
  providerReference: string;
  status: ProviderPaymentStatus;
  /** Amount actually confirmed by the provider — must equal the expected amount. */
  amount: Money;
  paidAt?: Date;
  failureCode?: string;
  failureMessage?: string;
  paymentMethod?: ProviderPaymentMethodInfo;
  /** Sanitised provider response (allow-listed fields only). */
  raw: Record<string, unknown>;
}

export interface RefundInput {
  paymentId: string;
  providerReference: string;
  amount: Money;
  reason?: string;
  idempotencyKey: string;
}

export interface RefundResult {
  providerRefundId: string;
  status: 'pending' | 'succeeded' | 'failed';
}

export interface WebhookInput {
  rawBody: Uint8Array;
  headers: Record<string, string | string[] | undefined>;
}

export type NormalizedWebhookEventType =
  | 'payment.succeeded'
  | 'payment.failed'
  | 'payment.pending'
  | 'checkout.expired'
  | 'refund.succeeded'
  | 'refund.failed'
  | 'payment_method.attached'
  | 'payment_method.detached'
  | 'unknown';

export interface NormalizedWebhookEvent {
  /** Dedupe key: provider event id or deterministic hash (docs/BILLING.md §4.2). */
  providerEventId: string;
  type: NormalizedWebhookEventType;
  providerReference?: string;
  /**
   * Our payment id + owning organization, for events whose provider object carries no stored reference
   * (e.g. Stripe `payment_intent.*`, mapped via metadata). Consumers MUST check the payment's org matches.
   */
  paymentId?: string;
  organizationId?: string;
  providerRefundId?: string;
  occurredAt: Date;
  payload: Record<string, unknown>;
}

export interface ChargeInput {
  paymentId: string;
  idempotencyKey: string;
  amount: Money;
  description: string;
  providerCustomerId: string;
  providerPaymentMethodId: string;
  metadata: Record<string, string>;
}

export interface SetupInput {
  organizationId: string;
  providerCustomerId: string;
  successUrl: string;
  cancelUrl: string;
  idempotencyKey: string;
}

export interface SetupResult {
  setupUrl?: string;
  clientSecret?: string;
}

export interface EnsureCustomerInput {
  organizationId: string;
  email: string;
  name?: string;
  existingProviderCustomerId?: string;
}

export interface PaymentProvider {
  readonly key: PaymentProviderKey;
  readonly capabilities: ProviderCapabilities;

  createCheckoutSession(input: CheckoutInput): Promise<CheckoutResult>;
  verifyPayment(input: VerifyPaymentInput): Promise<PaymentResult>;
  refundPayment(input: RefundInput): Promise<RefundResult>;
  /** Throws InvalidWebhookSignatureError when authenticity cannot be established. */
  verifyWebhook(input: WebhookInput): Promise<NormalizedWebhookEvent>;

  // Optional — guarded by capabilities.savedPaymentMethods
  chargeSavedPaymentMethod?(input: ChargeInput): Promise<PaymentResult>;
  createPaymentMethodSetup?(input: SetupInput): Promise<SetupResult>;
  detachPaymentMethod?(input: { providerPaymentMethodId: string }): Promise<void>;
  ensureCustomer?(input: EnsureCustomerInput): Promise<{ providerCustomerId: string }>;
}

/** Public API request/response for checkout (docs/API-CONTRACTS.md §6.9). */
export interface CheckoutRequest {
  planPriceId: string;
  provider: Exclude<PaymentProviderKey, 'manual'>;
  successUrl?: string;
  cancelUrl?: string;
}

export interface CheckoutResponse {
  paymentId: string;
  invoiceId: string;
  checkoutUrl: string;
  expiresAt: string;
}
