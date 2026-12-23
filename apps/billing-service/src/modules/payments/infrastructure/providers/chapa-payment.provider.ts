/**
 * Chapa adapter (BILLING §4): hosted checkout (ETB), tx_ref = payment id, HMAC-signed webhooks.
 * Webhooks are hints only: the processor always calls verifyPayment (GET /transaction/verify/:tx_ref).
 * TODO(P6): refunds (capability-flagged, where enabled on the Chapa account).
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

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
import type { ChapaClient } from './chapa-client.js';
import { fromMajorUnits, toMajorUnitString } from './money.js';

interface ChapaInitResponse {
  status?: string;
  data?: { checkout_url?: string };
}
interface ChapaVerifyResponse {
  status?: string;
  data?: {
    status?: string;
    amount?: string | number;
    currency?: string;
    tx_ref?: string;
    reference?: string | null;
    created_at?: string;
    updated_at?: string;
  };
}

const STATUS: Record<string, ProviderPaymentStatus> = {
  success: 'succeeded',
  failed: 'failed',
  'failed/cancelled': 'failed',
  cancelled: 'cancelled',
  pending: 'pending',
};
const WEBHOOK_TYPES: Record<string, NormalizedWebhookEventType> = {
  success: 'payment.succeeded',
  failed: 'payment.failed',
  'failed/cancelled': 'payment.failed',
  pending: 'payment.pending',
};

const headerValue = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

export class ChapaPaymentProvider implements PaymentProvider {
  readonly key = 'chapa' as const;
  readonly capabilities = { savedPaymentMethods: false, refunds: false, partialRefunds: false, currencies: ['ETB'] };

  constructor(
    private readonly client: ChapaClient,
    private readonly webhookSecret: string,
    private readonly now: () => number = Date.now,
  ) {}

  async createCheckoutSession(input: CheckoutInput): Promise<CheckoutResult> {
    const [first, ...rest] = (input.customer.name ?? '').trim().split(/\s+/).filter(Boolean);
    const res = await this.client.post<ChapaInitResponse>('/transaction/initialize', {
      amount: toMajorUnitString(input.amount),
      currency: input.amount.currency,
      email: input.customer.email,
      ...(first ? { first_name: first } : {}),
      ...(rest.length ? { last_name: rest.join(' ') } : {}),
      tx_ref: input.paymentId,
      callback_url: input.webhookUrl,
      return_url: input.successUrl,
      customization: { title: 'NexusCore', description: input.description.slice(0, 50) },
    });
    const url = res.data?.checkout_url;
    if (!url)
      throw new AppException('PAYMENT_PROVIDER_ERROR', 'The payment provider returned an invalid checkout session.');
    return {
      providerReference: input.paymentId,
      providerCheckoutId: input.paymentId,
      checkoutUrl: url,
      expiresAt: input.expiresAt,
    };
  }

  async verifyPayment(input: VerifyPaymentInput): Promise<PaymentResult> {
    const res = await this.client.get<ChapaVerifyResponse>(
      `/transaction/verify/${encodeURIComponent(input.providerReference)}`,
    );
    const d = res.data;
    if (!d?.status)
      throw new AppException(
        'PAYMENT_PROVIDER_ERROR',
        'The payment provider returned an invalid verification response.',
      );
    const status = STATUS[d.status.toLowerCase()] ?? 'pending';
    const currency = (d.currency ?? 'ETB').toUpperCase();
    const paidAt = d.updated_at ?? d.created_at;
    return {
      providerReference: input.providerReference,
      status,
      amount: { amountMinor: fromMajorUnits(d.amount, currency), currency },
      ...(status === 'succeeded' ? { paidAt: new Date(paidAt ? Date.parse(paidAt) : this.now()) } : {}),
      ...(status === 'failed' ? { failureCode: 'chapa_failed' } : {}),
      raw: {
        status: d.status,
        amount: d.amount,
        currency: d.currency,
        tx_ref: d.tx_ref,
        reference: d.reference ?? null,
      },
    };
  }

  refundPayment(): Promise<RefundResult> {
    // docs/BILLING.md defines no Chapa refund API (manual refunds only), so this is unsupported by design.
    return Promise.reject(
      new AppException(
        'PAYMENT_PROVIDER_ERROR',
        'Chapa refunds are not supported via API; refund manually with the provider.',
        { meta: { code: 'NOT_SUPPORTED' } },
      ),
    );
  }

  verifyWebhook(input: WebhookInput): Promise<NormalizedWebhookEvent> {
    try {
      return Promise.resolve(this.parseWebhook(input));
    } catch (err) {
      return Promise.reject(err instanceof InvalidWebhookSignatureError ? err : new InvalidWebhookSignatureError());
    }
  }

  private parseWebhook(input: WebhookInput): NormalizedWebhookEvent {
    const sigs = [
      headerValue(input.headers['x-chapa-signature']),
      headerValue(input.headers['chapa-signature']),
    ].filter((s): s is string => !!s);
    if (sigs.length === 0) throw new InvalidWebhookSignatureError();
    const expected = createHmac('sha256', this.webhookSecret).update(input.rawBody).digest();
    const ok = sigs.some((s) => {
      const given = Buffer.from(s.trim(), 'hex');
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
    if (!ok) throw new InvalidWebhookSignatureError();

    const body = JSON.parse(Buffer.from(input.rawBody).toString('utf8')) as {
      event?: unknown;
      status?: unknown;
      tx_ref?: unknown;
      reference?: unknown;
    };
    if (typeof body.tx_ref !== 'string' || !body.tx_ref)
      throw new InvalidWebhookSignatureError('Malformed webhook body.');
    const status = typeof body.status === 'string' ? body.status.toLowerCase() : 'unknown';
    const reference = typeof body.reference === 'string' ? body.reference : '';
    return {
      providerEventId: createHash('sha256').update(`chapa:${body.tx_ref}:${status}:${reference}`).digest('hex'),
      type: WEBHOOK_TYPES[status] ?? 'unknown',
      // Hint only: the processor must verifyPayment(tx_ref) before applying.
      providerReference: body.tx_ref,
      occurredAt: new Date(this.now()),
      payload: {
        event: typeof body.event === 'string' ? body.event : null,
        status,
        tx_ref: body.tx_ref,
        reference: reference || null,
      },
    };
  }
}
