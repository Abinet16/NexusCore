/**
 * Stripe adapter (BILLING §4): hosted Checkout Session (mode=payment), server-side verify, Stripe-Signature webhooks.
 * TODO(P6): refunds, saved payment methods / off-session charges, payment_intent.* → payment reference mapping.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

import type {
  CheckoutInput,
  CheckoutResult,
  NormalizedWebhookEvent,
  NormalizedWebhookEventType,
  PaymentProvider,
  PaymentResult,
  ProviderPaymentStatus,
  RefundResult,
  VerifyPaymentInput,
  WebhookInput,
} from '@nexuscore/contracts';
import { AppException } from '@nexuscore/service-kit';

import { InvalidWebhookSignatureError } from '../../domain/webhook-errors.js';
import type { StripeClient } from './stripe-client.js';

export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;

interface StripeSession {
  id: string;
  url?: string | null;
  status?: 'open' | 'complete' | 'expired';
  payment_status?: 'paid' | 'unpaid' | 'no_payment_required';
  amount_total?: number | null;
  currency?: string | null;
  expires_at?: number;
  created?: number;
  payment_intent?: string | { id: string; last_payment_error?: { code?: string; message?: string } | null } | null;
}

const EVENT_TYPES: Record<string, NormalizedWebhookEventType> = {
  'checkout.session.completed': 'payment.succeeded',
  'payment_intent.succeeded': 'payment.succeeded',
  'payment_intent.payment_failed': 'payment.failed',
};

export class StripePaymentProvider implements PaymentProvider {
  readonly key = 'stripe' as const;
  readonly capabilities = { savedPaymentMethods: false, refunds: false, partialRefunds: false, currencies: ['USD'] };

  constructor(
    private readonly client: StripeClient,
    private readonly webhookSecret: string,
    private readonly now: () => number = Date.now,
  ) {}

  async createCheckoutSession(input: CheckoutInput): Promise<CheckoutResult> {
    const session = await this.client.post<StripeSession>(
      '/v1/checkout/sessions',
      {
        mode: 'payment',
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        client_reference_id: input.paymentId,
        customer_email: input.customer.email,
        expires_at: Math.floor(input.expiresAt.getTime() / 1000),
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: input.amount.currency.toLowerCase(),
              unit_amount: input.amount.amountMinor,
              product_data: { name: input.description },
            },
          },
        ],
        metadata: { paymentId: input.paymentId, invoiceId: input.invoiceId, orgId: input.organizationId },
        payment_intent_data: { metadata: { paymentId: input.paymentId, invoiceId: input.invoiceId, orgId: input.organizationId } },
      },
      input.paymentId,
    );
    if (!session.id || !session.url) throw new AppException('PAYMENT_PROVIDER_ERROR', 'The payment provider returned an invalid checkout session.');
    return {
      providerReference: session.id,
      providerCheckoutId: session.id,
      checkoutUrl: session.url,
      expiresAt: session.expires_at ? new Date(session.expires_at * 1000) : input.expiresAt,
    };
  }

  async verifyPayment(input: VerifyPaymentInput): Promise<PaymentResult> {
    const s = await this.client.get<StripeSession>(`/v1/checkout/sessions/${encodeURIComponent(input.providerReference)}`, {
      expand: ['payment_intent'],
    });
    const pi = typeof s.payment_intent === 'object' ? s.payment_intent : null;
    const status = mapSessionStatus(s);
    return {
      providerReference: s.id,
      status,
      amount: { amountMinor: s.amount_total ?? 0, currency: (s.currency ?? 'usd').toUpperCase() },
      ...(status === 'succeeded' ? { paidAt: new Date((s.created ?? this.now() / 1000) * 1000) } : {}),
      ...(pi?.last_payment_error?.code ? { failureCode: pi.last_payment_error.code } : {}),
      ...(pi?.last_payment_error?.message ? { failureMessage: pi.last_payment_error.message } : {}),
      raw: { id: s.id, status: s.status, payment_status: s.payment_status, amount_total: s.amount_total, currency: s.currency },
    };
  }

  refundPayment(): Promise<RefundResult> {
    // TODO(P6): POST /v1/refunds with Idempotency-Key.
    return Promise.reject(new AppException('PAYMENT_PROVIDER_ERROR', 'Stripe refunds are not implemented yet.'));
  }

  verifyWebhook(input: WebhookInput): Promise<NormalizedWebhookEvent> {
    try {
      return Promise.resolve(this.parseWebhook(input));
    } catch (err) {
      return Promise.reject(err instanceof InvalidWebhookSignatureError ? err : new InvalidWebhookSignatureError());
    }
  }

  private parseWebhook(input: WebhookInput): NormalizedWebhookEvent {
    const raw = input.headers['stripe-signature'];
    const header = Array.isArray(raw) ? raw[0] : raw;
    if (!header) throw new InvalidWebhookSignatureError();
    let t: string | undefined;
    const sigs: string[] = [];
    for (const part of header.split(',')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      const k = part.slice(0, i).trim();
      const v = part.slice(i + 1).trim();
      if (k === 't') t = v;
      else if (k === 'v1') sigs.push(v);
    }
    const ts = Number(t);
    if (!t || !Number.isInteger(ts) || sigs.length === 0) throw new InvalidWebhookSignatureError();
    const expected = createHmac('sha256', this.webhookSecret).update(`${t}.`).update(input.rawBody).digest();
    const ok = sigs.some((s) => {
      const given = Buffer.from(s, 'hex');
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
    if (!ok) throw new InvalidWebhookSignatureError();
    if (Math.abs(this.now() / 1000 - ts) > STRIPE_SIGNATURE_TOLERANCE_SECONDS) throw new InvalidWebhookSignatureError('Webhook timestamp outside tolerance.');

    const body = JSON.parse(Buffer.from(input.rawBody).toString('utf8')) as {
      id?: unknown;
      type?: unknown;
      created?: unknown;
      data?: { object?: { id?: string; object?: string } };
    };
    if (typeof body.id !== 'string' || typeof body.type !== 'string') throw new InvalidWebhookSignatureError('Malformed webhook body.');
    const type = EVENT_TYPES[body.type] ?? 'unknown';
    const obj = body.data?.object;
    // Only checkout sessions carry our stored reference; payment_intent.* is ignored downstream (TODO: map via metadata.paymentId).
    const providerReference = body.type === 'checkout.session.completed' && typeof obj?.id === 'string' ? obj.id : undefined;
    return {
      providerEventId: body.id,
      type,
      ...(providerReference ? { providerReference } : {}),
      occurredAt: typeof body.created === 'number' ? new Date(body.created * 1000) : new Date(this.now()),
      payload: { id: body.id, type: body.type, objectId: obj?.id ?? null },
    };
  }
}

const mapSessionStatus = (s: StripeSession): ProviderPaymentStatus => {
  if (s.status === 'expired') return 'expired';
  if (s.status === 'complete') return s.payment_status === 'paid' || s.payment_status === 'no_payment_required' ? 'succeeded' : 'processing';
  const pi = typeof s.payment_intent === 'object' ? s.payment_intent : null;
  if (pi?.last_payment_error) return 'failed';
  return 'pending';
};
