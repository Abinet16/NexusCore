/**
 * ArifPay adapter (BILLING §4): hosted checkout (ETB), nonce = payment id, providerReference = sessionId.
 * ArifPay notify callbacks carry no signature, so authenticity is NOT trusted from the payload: the notify URL
 * embeds a token derived from ARIFPAY_WEBHOOK_SECRET (checked here, timing-safe) and the processor ALWAYS calls
 * verifyPayment (GET /checkout/session/:sessionId) before applying anything.
 * TODO(P6): refunds (manual in MVP).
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
import type { ArifPayClient } from './arifpay-client.js';
import { fromMajorUnits, toMajorUnitString } from './money.js';

interface ArifPayCreateResponse {
  data?: { sessionId?: string; paymentUrl?: string };
}
interface ArifPaySessionResponse {
  data?: {
    status?: string;
    totalAmount?: string | number;
    transaction?: { transactionStatus?: string; transactionId?: string };
  };
}

const STATUS: Record<string, ProviderPaymentStatus> = {
  success: 'succeeded',
  failed: 'failed',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  expired: 'failed',
  pending: 'pending',
};
const WEBHOOK_TYPES: Record<string, NormalizedWebhookEventType> = {
  success: 'payment.succeeded',
  failed: 'payment.failed',
  cancelled: 'payment.failed',
  canceled: 'payment.failed',
  expired: 'payment.failed',
  pending: 'payment.pending',
};

const DEFAULT_PAYMENT_METHODS = ['TELEBIRR', 'CBE', 'AWASH', 'AMOLE', 'BOA', 'MPESA'];

const headerValue = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

export interface ArifPayBeneficiary {
  accountNumber: string;
  bank: string;
}

export class ArifPayPaymentProvider implements PaymentProvider {
  readonly key = 'arifpay' as const;
  readonly capabilities = { savedPaymentMethods: false, refunds: false, partialRefunds: false, currencies: ['ETB'] };

  constructor(
    private readonly client: ArifPayClient,
    private readonly webhookSecret: string,
    private readonly beneficiary?: ArifPayBeneficiary,
    private readonly now: () => number = Date.now,
  ) {}

  /** Opaque, deterministic token placed on the notify URL (does not reveal the secret itself). */
  private notifyToken(): string {
    return createHmac('sha256', this.webhookSecret).update('arifpay-notify').digest('hex');
  }

  async createCheckoutSession(input: CheckoutInput): Promise<CheckoutResult> {
    const price = toMajorUnitString(input.amount);
    const notify = new URL(input.webhookUrl);
    notify.searchParams.set('token', this.notifyToken());
    const res = await this.client.post<ArifPayCreateResponse>('/checkout/session', {
      cancelUrl: input.cancelUrl,
      successUrl: input.successUrl,
      errorUrl: input.cancelUrl,
      notifyUrl: notify.toString(),
      ...(input.customer.email ? { email: input.customer.email } : {}),
      nonce: input.paymentId,
      paymentMethods: DEFAULT_PAYMENT_METHODS,
      expireDate: input.expiresAt.toISOString().replace(/\.\d{3}Z$/, ''),
      items: [
        { name: input.description.slice(0, 50), quantity: 1, price: Number(price), description: input.description },
      ],
      ...(this.beneficiary ? { beneficiaries: [{ ...this.beneficiary, amount: Number(price) }] } : {}),
      lang: 'EN',
    });
    const sessionId = res.data?.sessionId;
    const url = res.data?.paymentUrl;
    if (!sessionId || !url)
      throw new AppException('PAYMENT_PROVIDER_ERROR', 'The payment provider returned an invalid checkout session.');
    return {
      providerReference: sessionId,
      providerCheckoutId: sessionId,
      checkoutUrl: url,
      expiresAt: input.expiresAt,
    };
  }

  async verifyPayment(input: VerifyPaymentInput): Promise<PaymentResult> {
    const res = await this.client.get<ArifPaySessionResponse>(
      `/checkout/session/${encodeURIComponent(input.providerReference)}`,
    );
    const d = res.data;
    if (!d?.status)
      throw new AppException(
        'PAYMENT_PROVIDER_ERROR',
        'The payment provider returned an invalid verification response.',
      );
    const status = STATUS[d.status.toLowerCase()] ?? 'pending';
    return {
      providerReference: input.providerReference,
      status,
      amount: { amountMinor: fromMajorUnits(d.totalAmount, 'ETB'), currency: 'ETB' },
      ...(status === 'succeeded' ? { paidAt: new Date(this.now()) } : {}),
      ...(status === 'failed' ? { failureCode: 'arifpay_failed' } : {}),
      raw: { status: d.status, totalAmount: d.totalAmount, transactionId: d.transaction?.transactionId ?? null },
    };
  }

  refundPayment(): Promise<RefundResult> {
    // docs/BILLING.md defines no ArifPay refund API (manual refunds only), so this is unsupported by design.
    return Promise.reject(
      new AppException(
        'PAYMENT_PROVIDER_ERROR',
        'ArifPay refunds are not supported via API; refund manually with the provider.',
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
    // The controller exposes the request URL (path + query) in `x-nexuscore-request-url`.
    const rawUrl = headerValue(input.headers['x-nexuscore-request-url']);
    const token = rawUrl ? new URL(rawUrl, 'http://localhost').searchParams.get('token') : null;
    if (!token) throw new InvalidWebhookSignatureError();
    const given = Buffer.from(token, 'hex');
    const expected = Buffer.from(this.notifyToken(), 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new InvalidWebhookSignatureError();

    const body = JSON.parse(Buffer.from(input.rawBody).toString('utf8')) as {
      sessionId?: unknown;
      transactionStatus?: unknown;
      transaction?: { transactionId?: unknown; transactionStatus?: unknown };
    };
    if (typeof body.sessionId !== 'string' || !body.sessionId)
      throw new InvalidWebhookSignatureError('Malformed webhook body.');
    const rawStatus = body.transactionStatus ?? body.transaction?.transactionStatus;
    const status = typeof rawStatus === 'string' ? rawStatus.toLowerCase() : 'unknown';
    const txId = typeof body.transaction?.transactionId === 'string' ? body.transaction.transactionId : '';
    return {
      providerEventId: createHash('sha256').update(`arifpay:${body.sessionId}:${status}:${txId}`).digest('hex'),
      type: WEBHOOK_TYPES[status] ?? 'unknown',
      // Hint only: the processor must verifyPayment(sessionId) before applying.
      providerReference: body.sessionId,
      occurredAt: new Date(this.now()),
      payload: { status, sessionId: body.sessionId, transactionId: txId || null },
    };
  }
}
