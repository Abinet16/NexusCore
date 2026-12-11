/** In-memory provider for test/dev only (never registered in production). Results are scripted via `setResult`. */
import { randomUUID } from 'node:crypto';

import type {
  CheckoutInput,
  CheckoutResult,
  PaymentProvider,
  PaymentProviderKey,
  PaymentResult,
  RefundResult,
  VerifyPaymentInput,
  NormalizedWebhookEvent,
} from '@nexuscore/contracts';

export class FakePaymentProvider implements PaymentProvider {
  readonly capabilities;
  readonly sessions = new Map<string, CheckoutInput>();
  failNextCheckout = false;
  private readonly results = new Map<string, Partial<PaymentResult>>();

  constructor(
    readonly key: PaymentProviderKey = 'stripe',
    currencies: string[] = ['USD'],
  ) {
    this.capabilities = { savedPaymentMethods: false, refunds: true, partialRefunds: true, currencies };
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

  refundPayment(): Promise<RefundResult> {
    return Promise.resolve({ providerRefundId: `fake_re_${randomUUID()}`, status: 'succeeded' });
  }

  verifyWebhook(): Promise<NormalizedWebhookEvent> {
    return Promise.reject(new Error('FakePaymentProvider has no webhooks.'));
  }
}
