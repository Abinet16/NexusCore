import { createHmac } from 'node:crypto';

import { InvalidWebhookSignatureError } from '../modules/payments/domain/webhook-errors.js';
import { ChapaClient } from '../modules/payments/infrastructure/providers/chapa-client.js';
import { ChapaPaymentProvider } from '../modules/payments/infrastructure/providers/chapa-payment.provider.js';
import { fromMajorUnits, toMajorUnitString } from '../modules/payments/infrastructure/providers/money.js';
import { buildProviders } from '../modules/payments/payments.providers.js';

const SECRET = 'chapa_wh';
const NOW = 1_800_000_000_000;
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const make = (fetchImpl: typeof fetch, timeoutMs = 50) =>
  new ChapaPaymentProvider(new ChapaClient({ secretKey: 'CHASECK_TEST-x', fetchImpl, timeoutMs }), SECRET, () => NOW);
const sign = (body: string, secret = SECRET) => createHmac('sha256', secret).update(body).digest('hex');
const hook = (o: Record<string, unknown> = {}) =>
  Buffer.from(JSON.stringify({ event: 'charge.success', status: 'success', tx_ref: 'pay_1', reference: 'APnQ', ...o }));

describe('money conversion', () => {
  it.each([
    [1999, '19.99'],
    [5, '0.05'],
    [100, '1.00'],
    [0, '0.00'],
  ])('toMajorUnitString %d -> %s', (m, s) => {
    expect(toMajorUnitString({ amountMinor: m, currency: 'ETB' })).toBe(s);
    expect(fromMajorUnits(s, 'ETB')).toBe(m);
  });
  it('handles short/float-ish provider values and rejects bad ones', () => {
    expect(fromMajorUnits(10, 'ETB')).toBe(1000);
    expect(fromMajorUnits('10.5', 'ETB')).toBe(1050);
    expect(() => fromMajorUnits('abc', 'ETB')).toThrow();
    expect(() => fromMajorUnits('1.005', 'ETB')).toThrow();
  });
});

describe('ChapaPaymentProvider.verifyWebhook', () => {
  const p = make(jest.fn());
  const wh = (rawBody: Buffer, headers: Record<string, string> = {}) => p.verifyWebhook({ rawBody, headers });

  it('accepts valid signature on either header and exposes tx_ref as reference', async () => {
    const body = hook();
    const a = await wh(body, { 'x-chapa-signature': sign(body.toString()) });
    expect(a).toMatchObject({ type: 'payment.succeeded', providerReference: 'pay_1' });
    const b = await wh(body, { 'chapa-signature': sign(body.toString()) });
    expect(b.providerEventId).toBe(a.providerEventId);
    expect(a.providerEventId).toMatch(/^[0-9a-f]{64}$/);
  });
  it('maps failed to payment.failed with a different event id', async () => {
    const ok = hook();
    const bad = hook({ status: 'failed' });
    const r = await wh(bad, { 'x-chapa-signature': sign(bad.toString()) });
    expect(r.type).toBe('payment.failed');
    expect(r.providerEventId).not.toBe((await wh(ok, { 'x-chapa-signature': sign(ok.toString()) })).providerEventId);
  });
  it('rejects missing, wrong-secret, tampered and malformed signatures', async () => {
    const body = hook();
    await expect(wh(body)).rejects.toBeInstanceOf(InvalidWebhookSignatureError);
    await expect(wh(body, { 'x-chapa-signature': sign(body.toString(), 'other') })).rejects.toBeInstanceOf(
      InvalidWebhookSignatureError,
    );
    await expect(
      wh(Buffer.from(`${body.toString()} `), { 'x-chapa-signature': sign(body.toString()) }),
    ).rejects.toBeInstanceOf(InvalidWebhookSignatureError);
    await expect(wh(body, { 'x-chapa-signature': 'zz' })).rejects.toBeInstanceOf(InvalidWebhookSignatureError);
  });
});

describe('ChapaPaymentProvider checkout / verify', () => {
  const input = {
    paymentId: 'pay_1',
    idempotencyKey: 'k',
    organizationId: 'org_1',
    invoiceId: 'inv_1',
    amount: { amountMinor: 150050, currency: 'ETB' },
    description: 'Pro plan',
    customer: { email: 'a@b.co', name: 'Abel Tesfaye Kebede' },
    successUrl: 'https://app/ok',
    cancelUrl: 'https://app/no',
    webhookUrl: 'https://api/webhooks/chapa',
    savePaymentMethod: false,
    expiresAt: new Date(NOW + 3_600_000),
    metadata: {},
  };

  it('posts the initialize payload as JSON with bearer auth', async () => {
    const f = jest
      .fn()
      .mockImplementation(() => json({ status: 'success', data: { checkout_url: 'https://checkout.chapa.co/x' } }));
    const r = await make(f as never).createCheckoutSession(input);
    expect(r).toMatchObject({ providerReference: 'pay_1', checkoutUrl: 'https://checkout.chapa.co/x' });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.chapa.co/v1/transaction/initialize');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer CHASECK_TEST-x');
    expect(JSON.parse(init.body as string)).toMatchObject({
      amount: '1500.50',
      currency: 'ETB',
      email: 'a@b.co',
      first_name: 'Abel',
      last_name: 'Tesfaye Kebede',
      tx_ref: 'pay_1',
      callback_url: 'https://api/webhooks/chapa',
      return_url: 'https://app/ok',
    });
  });

  it('rejects a response without checkout_url', async () => {
    const f = jest.fn().mockImplementation(() => json({ status: 'success', data: {} }));
    await expect(make(f as never).createCheckoutSession(input)).rejects.toMatchObject({
      code: 'PAYMENT_PROVIDER_ERROR',
    });
  });

  it.each([
    ['success', 'succeeded'],
    ['failed', 'failed'],
    ['pending', 'pending'],
  ])('maps verify %s to %s with minor-unit amount', async (s, expected) => {
    const f = jest
      .fn()
      .mockImplementation(() =>
        json({ status: 'success', data: { status: s, amount: '1500.50', currency: 'ETB', tx_ref: 'pay_1' } }),
      );
    await expect(make(f as never).verifyPayment({ paymentId: 'p', providerReference: 'pay_1' })).resolves.toMatchObject(
      {
        providerReference: 'pay_1',
        status: expected,
        amount: { amountMinor: 150050, currency: 'ETB' },
      },
    );
    expect((f.mock.calls[0] as [string])[0]).toBe('https://api.chapa.co/v1/transaction/verify/pay_1');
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

describe('buildProviders chapa registration', () => {
  it('registers real chapa only when both secrets are set', () => {
    expect(
      buildProviders({ NODE_ENV: 'development', FAKE_PAYMENT_PROVIDER_ENABLED: true }).find((p) => p.key === 'chapa')
        ?.constructor.name,
    ).toBe('FakePaymentProvider');
    expect(
      buildProviders({ NODE_ENV: 'development', FAKE_PAYMENT_PROVIDER_ENABLED: true, CHAPA_SECRET_KEY: 'k' }).find(
        (p) => p.key === 'chapa',
      )?.constructor.name,
    ).toBe('FakePaymentProvider');
    expect(
      buildProviders({ NODE_ENV: 'production', CHAPA_SECRET_KEY: 'k', CHAPA_WEBHOOK_SECRET: 'w' }).map(
        (p) => p.constructor.name,
      ),
    ).toEqual(['ChapaPaymentProvider']);
    expect(buildProviders({ NODE_ENV: 'production', CHAPA_SECRET_KEY: 'k' })).toEqual([]);
    expect(
      buildProviders({
        NODE_ENV: 'development',
        FAKE_PAYMENT_PROVIDER_ENABLED: true,
        CHAPA_SECRET_KEY: 'k',
        CHAPA_WEBHOOK_SECRET: 'w',
      }).find((p) => p.key === 'chapa')?.constructor.name,
    ).toBe('ChapaPaymentProvider');
  });
});

describe('ChapaPaymentProvider.refundPayment', () => {
  it('is unsupported (no refund API in docs/BILLING.md) and flagged NOT_SUPPORTED', async () => {
    const p = make(jest.fn());
    expect(p.capabilities.refunds).toBe(false);
    await expect(p.refundPayment()).rejects.toMatchObject({
      code: 'PAYMENT_PROVIDER_ERROR',
      meta: { code: 'NOT_SUPPORTED' },
    });
  });
});
