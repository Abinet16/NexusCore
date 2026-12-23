/** In-memory provider for test/dev only (never registered in production). Results are scripted via `setResult`. */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import type {
  ChargeInput,
  EnsureCustomerInput,
  SetupInput,
  SetupResult,
  CheckoutInput,
  CheckoutResult,
  PaymentProvider,
  PaymentProviderKey,
  PaymentResult,
  RefundInput,
  RefundResult,
  VerifyPaymentInput,
  NormalizedWebhookEvent,
  NormalizedWebhookEventType,
  WebhookInput,
} from '@nexuscore/contracts';

import { InvalidWebhookSignatureError } from '../../domain/webhook-errors.js';

export class FakePaymentProvider implements PaymentProvider {
  readonly capabilities;
  readonly sessions = new Map<string, CheckoutInput>();
  failNextCheckout = false;
  /** Makes the next `verifyPayment` reject (simulates a provider outage while processing a webhook). */
  failNextVerify = false;
  /** Provider references whose `verifyPayment` keeps rejecting until removed (targeted outage). */
  readonly failVerifyFor = new Set<string>();
  private readonly results = new Map<string, Partial<PaymentResult>>();

  constructor(
    readonly key: PaymentProviderKey = 'stripe',
    currencies: string[] = ['USD'],
    private readonly webhookSecret = 'dev-fake-webhook-secret',
  ) {
    this.capabilities = { savedPaymentMethods: false, refunds: true, partialRefunds: true, currencies };
    // Like the real adapters, only the stripe key supports saved-method setup (chapa / arifpay → not supported).
    if (key !== 'stripe') {
      const self = this as Partial<PaymentProvider>;
      self.createPaymentMethodSetup = undefined;
      self.ensureCustomer = undefined;
      self.detachPaymentMethod = undefined;
    }
  }

  createCheckoutSession(input: CheckoutInput): Promise<CheckoutResult> {
    if (this.failNextCheckout) {
      this.failNextCheckout = false;
      return Promise.reject(new Error('fake provider outage'));
    }
    const providerReference = `fake_${randomUUID()}`;
    this.sessions.set(providerReference, input);
    return Promise.resolve({
      providerReference,
      checkoutUrl: `https://fake-pay.test/checkout/${providerReference}`,
      expiresAt: input.expiresAt,
    });
  }

  /** Overrides what `verifyPayment` reports for a reference (default: succeeded for the exact session amount). */
  setResult(providerReference: string, result: Partial<PaymentResult>): void {
    this.results.set(providerReference, result);
  }

  verifyPayment(input: VerifyPaymentInput): Promise<PaymentResult> {
    if (this.failNextVerify) {
      this.failNextVerify = false;
      return Promise.reject(new Error('fake provider verify outage'));
    }
    if (this.failVerifyFor.has(input.providerReference))
      return Promise.reject(new Error('fake provider verify outage'));
    const session = this.sessions.get(input.providerReference);
    return Promise.resolve({
      providerReference: input.providerReference,
      status: 'succeeded',
      amount: session?.amount ?? { amountMinor: 0, currency: 'USD' },
      paidAt: new Date(),
      raw: { fake: true },
      ...this.results.get(input.providerReference),
    });
  }

  /** Saved-method setup (always available on the fake so the API can be exercised without a real provider). */
  readonly setups: SetupInput[] = [];
  readonly detached: string[] = [];

  ensureCustomer(input: EnsureCustomerInput): Promise<{ providerCustomerId: string }> {
    return Promise.resolve({ providerCustomerId: input.existingProviderCustomerId ?? `fake_cus_${randomUUID()}` });
  }

  createPaymentMethodSetup(input: SetupInput): Promise<SetupResult> {
    this.setups.push(input);
    return Promise.resolve({ setupUrl: `https://fake-pay.test/setup/${input.providerCustomerId}` });
  }

  detachPaymentMethod(input: { providerPaymentMethodId: string }): Promise<void> {
    this.detached.push(input.providerPaymentMethodId);
    return Promise.resolve();
  }

  /** Off-session charges (renewals): enable with `enableSavedPaymentMethods()`; script the outcome with `nextChargeStatus`. */
  readonly charges: ChargeInput[] = [];
  nextChargeStatus: PaymentResult['status'] = 'succeeded';
  failNextCharge = false;

  enableSavedPaymentMethods(enabled = true): void {
    (this.capabilities as { savedPaymentMethods: boolean }).savedPaymentMethods = enabled;
  }

  chargeSavedPaymentMethod(input: ChargeInput): Promise<PaymentResult> {
    this.charges.push(input);
    if (this.failNextCharge) {
      this.failNextCharge = false;
      return Promise.reject(new Error('fake provider charge outage'));
    }
    const providerReference = `fake_pi_${randomUUID()}`;
    const failed = this.nextChargeStatus === 'failed';
    this.sessions.set(providerReference, { amount: input.amount } as CheckoutInput);
    return Promise.resolve({
      providerReference,
      status: this.nextChargeStatus,
      amount: input.amount,
      ...(this.nextChargeStatus === 'succeeded' ? { paidAt: new Date() } : {}),
      ...(failed ? { failureCode: 'card_declined', failureMessage: 'Declined.' } : {}),
      raw: { fake: true, offSession: true },
    });
  }

  /** Every refund call (for assertions); `failNextRefund` makes the next one reject, `nextRefundStatus` scripts its status. */
  readonly refunds: RefundInput[] = [];
  failNextRefund = false;
  nextRefundStatus: RefundResult['status'] = 'succeeded';

  refundPayment(input: RefundInput): Promise<RefundResult> {
    this.refunds.push(input);
    if (this.failNextRefund) {
      this.failNextRefund = false;
      return Promise.reject(new Error('fake provider refund outage'));
    }
    return Promise.resolve({ providerRefundId: `fake_re_${randomUUID()}`, status: this.nextRefundStatus });
  }

  /** Hex HMAC-SHA256 of the raw body, as sent in the `x-fake-signature` header. */
  sign(rawBody: Uint8Array | string): string {
    return createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex');
  }

  /** Body: `{ id, type, providerReference?, occurredAt? }`; signature header `x-fake-signature`. */
  verifyWebhook(input: WebhookInput): Promise<NormalizedWebhookEvent> {
    try {
      const header = input.headers['x-fake-signature'];
      const given = Buffer.from(typeof header === 'string' ? header : '', 'hex');
      const expected = Buffer.from(this.sign(input.rawBody), 'hex');
      if (given.length !== expected.length || !timingSafeEqual(given, expected))
        throw new InvalidWebhookSignatureError();
      const body = JSON.parse(Buffer.from(input.rawBody).toString('utf8')) as Record<string, unknown>;
      if (typeof body.id !== 'string' || typeof body.type !== 'string')
        throw new InvalidWebhookSignatureError('Malformed webhook body.');
      return Promise.resolve({
        providerEventId: body.id,
        type: body.type as NormalizedWebhookEventType,
        ...(typeof body.providerReference === 'string' ? { providerReference: body.providerReference } : {}),
        ...(typeof body.paymentId === 'string' && typeof body.organizationId === 'string'
          ? { paymentId: body.paymentId, organizationId: body.organizationId }
          : {}),
        occurredAt: typeof body.occurredAt === 'string' ? new Date(body.occurredAt) : new Date(),
        payload: body,
      });
    } catch (err) {
      return Promise.reject(err instanceof InvalidWebhookSignatureError ? err : new InvalidWebhookSignatureError());
    }
  }
}
