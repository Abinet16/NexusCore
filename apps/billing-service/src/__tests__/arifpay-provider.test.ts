import { createHmac } from 'node:crypto';

import { InvalidWebhookSignatureError } from '../modules/payments/domain/webhook-errors.js';
import { ArifPayClient } from '../modules/payments/infrastructure/providers/arifpay-client.js';
import { ArifPayPaymentProvider } from '../modules/payments/infrastructure/providers/arifpay-payment.provider.js';
import { buildProviders } from '../modules/payments/payments.providers.js';

const SECRET = 'arif_wh';
const NOW = 1_800_000_000_000;
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const make = (fetchImpl: typeof fetch, timeoutMs = 50, beneficiary?: { accountNumber: string; bank: string }) =>
  new ArifPayPaymentProvider(
    new ArifPayClient({ apiKey: 'ARIF_KEY', fetchImpl, timeoutMs }),
    SECRET,
    beneficiary,
    () => NOW,
  );
const token = (secret = SECRET) => createHmac('sha256', secret).update('arifpay-notify').digest('hex');
const hook = (o: Record<string, unknown> = {}) =>
  Buffer.from(
    JSON.stringify({
      sessionId: 'sess_1',
      nonce: 'pay_1',
      transactionStatus: 'SUCCESS',
      transaction: { transactionId: 'tx9' },
      ...o,
    }),
  );

describe('ArifPayPaymentProvider.verifyWebhook', () => {
  const p = make(jest.fn());
  const wh = (rawBody: Buffer, url?: string) =>
    p.verifyWebhook({ rawBody, headers: url ? { 'x-nexuscore-request-url': url } : {} });

  it('accepts a valid token and exposes sessionId as reference', async () => {
    const a = await wh(hook(), `/api/v1/webhooks/arifpay?token=${token()}`);
    expect(a).toMatchObject({ type: 'payment.succeeded', providerReference: 'sess_1' });
    expect(a.providerEventId).toMatch(/^[0-9a-f]{64}$/);
  });
  it('maps cancelled/failed to payment.failed with a different event id', async () => {
    const url = `/webhooks/arifpay?token=${token()}`;
    const ok = await wh(hook(), url);
    const bad = await wh(hook({ transactionStatus: 'CANCELLED' }), url);
    expect(bad.type).toBe('payment.failed');
    expect(bad.providerEventId).not.toBe(ok.providerEventId);
  });
  it('rejects missing, wrong, malformed tokens and malformed bodies', async () => {
    await expect(wh(hook())).rejects.toBeInstanceOf(InvalidWebhookSignatureError);
    await expect(wh(hook(), '/webhooks/arifpay')).rejects.toBeInstanceOf(InvalidWebhookSignatureError);
    await expect(wh(hook(), `/webhooks/arifpay?token=${token('other')}`)).rejects.toBeInstanceOf(
      InvalidWebhookSignatureError,
    );
    await expect(wh(hook(), '/webhooks/arifpay?token=zz')).rejects.toBeInstanceOf(InvalidWebhookSignatureError);
    await expect(wh(Buffer.from('{}'), `/webhooks/arifpay?token=${token()}`)).rejects.toBeInstanceOf(
      InvalidWebhookSignatureError,
    );
    await expect(wh(Buffer.from('nope'), `/webhooks/arifpay?token=${token()}`)).rejects.toBeInstanceOf(
      InvalidWebhookSignatureError,
    );
  });
});

describe('ArifPayPaymentProvider checkout / verify', () => {
  const input = {
    paymentId: 'pay_1',
    idempotencyKey: 'k',
    organizationId: 'org_1',
    invoiceId: 'inv_1',
    amount: { amountMinor: 150050, currency: 'ETB' },
    description: 'Pro plan',
    customer: { email: 'a@b.co', name: 'Abel' },
    successUrl: 'https://app/ok',
    cancelUrl: 'https://app/no',
    webhookUrl: 'https://api/webhooks/arifpay',
    savePaymentMethod: false,
    expiresAt: new Date(NOW + 3_600_000),
    metadata: {},
  };

  it('posts the session payload with x-arifpay-key and token-bearing notifyUrl', async () => {
    const f = jest
      .fn()
      .mockImplementation(() => json({ data: { sessionId: 'sess_1', paymentUrl: 'https://checkout.arifpay.net/x' } }));
    const r = await make(f as never, 50, { accountNumber: '123', bank: 'CBE' }).createCheckoutSession(input);
    expect(r).toMatchObject({ providerReference: 'sess_1', checkoutUrl: 'https://checkout.arifpay.net/x' });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://gateway.arifpay.net/api/checkout/session');
    expect((init.headers as Record<string, string>)['x-arifpay-key']).toBe('ARIF_KEY');
    expect(JSON.parse(init.body as string)).toMatchObject({
      nonce: 'pay_1',
      successUrl: 'https://app/ok',
      cancelUrl: 'https://app/no',
      notifyUrl: `https://api/webhooks/arifpay?token=${token()}`,
      items: [{ quantity: 1, price: 1500.5 }],
      beneficiaries: [{ accountNumber: '123', bank: 'CBE', amount: 1500.5 }],
      lang: 'EN',
    });
  });

  it('rejects a response without sessionId/paymentUrl', async () => {
    const f = jest.fn().mockImplementation(() => json({ data: {} }));
    await expect(make(f as never).createCheckoutSession(input)).rejects.toMatchObject({
      code: 'PAYMENT_PROVIDER_ERROR',
    });
  });

  it.each([
    ['SUCCESS', 'succeeded'],
    ['FAILED', 'failed'],
    ['PENDING', 'pending'],
    ['CANCELLED', 'cancelled'],
    ['EXPIRED', 'failed'],
  ])('maps verify %s to %s with minor-unit amount', async (s, expected) => {
    const f = jest.fn().mockImplementation(() => json({ data: { status: s, totalAmount: 1500.5 } }));
    await expect(
      make(f as never).verifyPayment({ paymentId: 'p', providerReference: 'sess_1' }),
    ).resolves.toMatchObject({
      providerReference: 'sess_1',
      status: expected,
      amount: { amountMinor: 150050, currency: 'ETB' },
    });
    expect((f.mock.calls[0] as [string])[0]).toBe('https://gateway.arifpay.net/api/checkout/session/sess_1');
  });

  it('maps timeouts, 5xx and 4xx to PAYMENT_PROVIDER_ERROR', async () => {
    const hang = jest
      .fn()
      .mockImplementation(
        (_u: string, init: RequestInit) =>
          new Promise((_, rej) => init.signal?.addEventListener('abort', () => rej(init.signal?.reason))),
      );
    await expect(make(hang as never, 10).createCheckoutSession(input)).rejects.toMatchObject({
      code: 'PAYMENT_PROVIDER_ERROR',
    });
    const e500 = jest.fn().mockImplementation(() => json({}, 503));
    await expect(make(e500 as never).verifyPayment({ paymentId: 'p', providerReference: 'x' })).rejects.toMatchObject({
      code: 'PAYMENT_PROVIDER_ERROR',
    });
    const e400 = jest.fn().mockImplementation(() => json({ message: 'bad' }, 400));
    await expect(make(e400 as never).createCheckoutSession(input)).rejects.toMatchObject({
      code: 'PAYMENT_PROVIDER_ERROR',
    });
  });
});

describe('buildProviders arifpay registration', () => {
  it('registers real arifpay only when key and webhook secret are set', () => {
    expect(
      buildProviders({ NODE_ENV: 'development', FAKE_PAYMENT_PROVIDER_ENABLED: true }).find((p) => p.key === 'arifpay')
        ?.constructor.name,
    ).toBe('FakePaymentProvider');
    expect(
      buildProviders({ NODE_ENV: 'development', FAKE_PAYMENT_PROVIDER_ENABLED: true, ARIFPAY_API_KEY: 'k' }).find(
        (p) => p.key === 'arifpay',
      )?.constructor.name,
    ).toBe('FakePaymentProvider');
    expect(
      buildProviders({ NODE_ENV: 'production', ARIFPAY_API_KEY: 'k', ARIFPAY_WEBHOOK_SECRET: 'w' }).map(
        (p) => p.constructor.name,
      ),
    ).toEqual(['ArifPayPaymentProvider']);
    expect(buildProviders({ NODE_ENV: 'production', ARIFPAY_API_KEY: 'k' })).toEqual([]);
  });
});

describe('ArifPayPaymentProvider.refundPayment', () => {
  it('is unsupported (no refund API in docs/BILLING.md) and flagged NOT_SUPPORTED', async () => {
    const p = make(jest.fn());
    expect(p.capabilities.refunds).toBe(false);
    await expect(p.refundPayment()).rejects.toMatchObject({
      code: 'PAYMENT_PROVIDER_ERROR',
      meta: { code: 'NOT_SUPPORTED' },
    });
  });
});
