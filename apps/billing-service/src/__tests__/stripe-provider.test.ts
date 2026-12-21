import { createHmac } from 'node:crypto';

import { InvalidWebhookSignatureError } from '../modules/payments/domain/webhook-errors.js';
import { StripeClient } from '../modules/payments/infrastructure/providers/stripe-client.js';
import { StripePaymentProvider } from '../modules/payments/infrastructure/providers/stripe-payment.provider.js';
import { buildProviders } from '../modules/payments/payments.providers.js';

const SECRET = 'whsec_test';
const NOW = 1_800_000_000_000;
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

const make = (fetchImpl: typeof fetch, timeoutMs = 50) =>
  new StripePaymentProvider(new StripeClient({ secretKey: 'sk_test_x', fetchImpl, timeoutMs }), SECRET, () => NOW);

const sign = (body: string, t = NOW / 1000, secret = SECRET) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
const event = (type: string, obj: Record<string, unknown> = { id: 'cs_1' }) =>
  Buffer.from(JSON.stringify({ id: 'evt_1', type, created: NOW / 1000, data: { object: obj } }));

describe('StripePaymentProvider.verifyWebhook', () => {
  const p = make(jest.fn());
  const wh = (rawBody: Buffer, sig?: string) =>
    p.verifyWebhook({ rawBody, headers: sig ? { 'stripe-signature': sig } : {} });

  it('accepts a valid signature and maps checkout.session.completed', async () => {
    const body = event('checkout.session.completed');
    await expect(wh(body, sign(body.toString()))).resolves.toMatchObject({
      providerEventId: 'evt_1',
      type: 'payment.succeeded',
      providerReference: 'cs_1',
    });
  });
  it('maps payment_intent events and ignores other types as unknown', async () => {
    const ok = event('payment_intent.succeeded', { id: 'pi_1' });
    await expect(wh(ok, sign(ok.toString()))).resolves.toMatchObject({ type: 'payment.succeeded' });
    const failed = event('payment_intent.payment_failed', { id: 'pi_1' });
    await expect(wh(failed, sign(failed.toString()))).resolves.toMatchObject({ type: 'payment.failed' });
    const other = event('customer.created');
    await expect(wh(other, sign(other.toString()))).resolves.toMatchObject({ type: 'unknown' });
  });
  it('rejects missing, wrong-secret, tampered and expired signatures', async () => {
    const body = event('checkout.session.completed');
    await expect(wh(body)).rejects.toBeInstanceOf(InvalidWebhookSignatureError);
    await expect(wh(body, sign(body.toString(), NOW / 1000, 'other'))).rejects.toBeInstanceOf(
      InvalidWebhookSignatureError,
    );
    await expect(wh(Buffer.from(`${body.toString()} `), sign(body.toString()))).rejects.toBeInstanceOf(
      InvalidWebhookSignatureError,
    );
    await expect(wh(body, sign(body.toString(), NOW / 1000 - 301))).rejects.toBeInstanceOf(
      InvalidWebhookSignatureError,
    );
    await expect(wh(body, 'garbage')).rejects.toBeInstanceOf(InvalidWebhookSignatureError);
  });
});

describe('StripePaymentProvider checkout / verify', () => {
  const input = {
    paymentId: 'pay_1',
    idempotencyKey: 'k',
    organizationId: 'org_1',
    invoiceId: 'inv_1',
    amount: { amountMinor: 1999, currency: 'USD' },
    description: 'Pro plan',
    customer: { email: 'a@b.co' },
    successUrl: 'https://app/ok',
    cancelUrl: 'https://app/no',
    webhookUrl: 'x',
    savePaymentMethod: false,
    expiresAt: new Date(NOW + 3_600_000),
    metadata: {},
  };

  it('sends a form-encoded session request with the idempotency header', async () => {
    const f = jest.fn().mockImplementation(() => json({ id: 'cs_9', url: 'https://checkout.stripe.com/c/cs_9' }));
    const r = await make(f as never).createCheckoutSession(input);
    expect(r).toMatchObject({ providerReference: 'cs_9', checkoutUrl: 'https://checkout.stripe.com/c/cs_9' });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('pay_1');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/x-www-form-urlencoded');
    const form = new URLSearchParams(init.body as string);
    expect(form.get('mode')).toBe('payment');
    expect(form.get('line_items[0][price_data][unit_amount]')).toBe('1999');
    expect(form.get('line_items[0][price_data][currency]')).toBe('usd');
    expect(form.get('metadata[paymentId]')).toBe('pay_1');
    expect(form.get('metadata[invoiceId]')).toBe('inv_1');
    expect(form.get('metadata[organizationId]')).toBe('org_1');
    expect(form.get('success_url')).toBe('https://app/ok');
  });

  it.each([
    [{ status: 'complete', payment_status: 'paid' }, 'succeeded'],
    [{ status: 'complete', payment_status: 'unpaid' }, 'processing'],
    [{ status: 'expired', payment_status: 'unpaid' }, 'expired'],
    [{ status: 'open', payment_status: 'unpaid' }, 'pending'],
    [
      {
        status: 'open',
        payment_status: 'unpaid',
        payment_intent: { id: 'pi', last_payment_error: { code: 'card_declined' } },
      },
      'failed',
    ],
  ])('maps %j to %s with amount and currency', async (s, expected) => {
    const f = jest.fn().mockImplementation(() => json({ id: 'cs_1', amount_total: 500, currency: 'usd', ...s }));
    await expect(make(f as never).verifyPayment({ paymentId: 'p', providerReference: 'cs_1' })).resolves.toMatchObject({
      status: expected,
      amount: { amountMinor: 500, currency: 'USD' },
    });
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
    await expect(make(e500 as never).verifyPayment({ paymentId: 'p', providerReference: 'cs' })).rejects.toMatchObject({
      code: 'PAYMENT_PROVIDER_ERROR',
    });
    const e400 = jest.fn().mockImplementation(() => json({ error: {} }, 400));
    await expect(make(e400 as never).createCheckoutSession(input)).rejects.toMatchObject({
      code: 'PAYMENT_PROVIDER_ERROR',
    });
  });
});

describe('buildProviders stripe registration', () => {
  it('registers real stripe only when both secrets are set', () => {
    const fake = buildProviders({ NODE_ENV: 'development', FAKE_PAYMENT_PROVIDER_ENABLED: true }).find(
      (p) => p.key === 'stripe',
    );
    expect(fake?.constructor.name).toBe('FakePaymentProvider');
    const real = buildProviders({ NODE_ENV: 'production', STRIPE_SECRET_KEY: 'sk', STRIPE_WEBHOOK_SECRET: 'wh' });
    expect(real.map((p) => p.constructor.name)).toEqual(['StripePaymentProvider']);
    expect(buildProviders({ NODE_ENV: 'production', STRIPE_SECRET_KEY: 'sk' })).toEqual([]);
  });
});

describe('StripePaymentProvider PaymentIntent metadata mapping', () => {
  const p = make(jest.fn());
  const wh = (rawBody: Buffer) =>
    p.verifyWebhook({ rawBody, headers: { 'stripe-signature': sign(rawBody.toString()) } });
  const meta = { paymentId: 'pay_1', invoiceId: 'inv_1', organizationId: 'org_1' };

  it('maps payment_intent.* to our payment id + org via metadata (no providerReference)', async () => {
    const ev = await wh(event('payment_intent.succeeded', { id: 'pi_1', metadata: meta }));
    expect(ev).toMatchObject({ type: 'payment.succeeded', paymentId: 'pay_1', organizationId: 'org_1' });
    expect(ev.providerReference).toBeUndefined();
    await expect(wh(event('payment_intent.payment_failed', { id: 'pi_1', metadata: meta }))).resolves.toMatchObject({
      type: 'payment.failed',
      paymentId: 'pay_1',
    });
  });
  it('does not map when metadata is incomplete or on other objects', async () => {
    const noOrg = await wh(event('payment_intent.succeeded', { id: 'pi_1', metadata: { paymentId: 'pay_1' } }));
    expect(noOrg.paymentId).toBeUndefined();
    const session = await wh(event('checkout.session.completed', { id: 'cs_1', metadata: meta }));
    expect(session).toMatchObject({ providerReference: 'cs_1' });
    expect(session.paymentId).toBeUndefined();
  });
  it('also stamps metadata on the PaymentIntent at checkout', async () => {
    const f = jest.fn().mockImplementation(() => json({ id: 'cs_9', url: 'https://c/9' }));
    await make(f as never).createCheckoutSession({
      paymentId: 'pay_1',
      idempotencyKey: 'k',
      organizationId: 'org_1',
      invoiceId: 'inv_1',
      amount: { amountMinor: 100, currency: 'USD' },
      description: 'd',
      customer: { email: 'a@b.co' },
      successUrl: 's',
      cancelUrl: 'c',
      webhookUrl: 'x',
      savePaymentMethod: false,
      expiresAt: new Date(NOW + 3_600_000),
      metadata: {},
    });
    const form = new URLSearchParams((f.mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(form.get('payment_intent_data[metadata][paymentId]')).toBe('pay_1');
    expect(form.get('payment_intent_data[metadata][invoiceId]')).toBe('inv_1');
    expect(form.get('payment_intent_data[metadata][organizationId]')).toBe('org_1');
  });
});

describe('StripePaymentProvider.refundPayment', () => {
  const input = {
    paymentId: 'pay_1',
    providerReference: 'cs_1',
    amount: { amountMinor: 500, currency: 'USD' },
    reason: 'dup',
    idempotencyKey: 're_attempt_1',
  };

  it('resolves the intent from the session, posts /v1/refunds with the idempotency key', async () => {
    const f = jest
      .fn()
      .mockImplementationOnce(() => json({ id: 'cs_1', payment_intent: 'pi_7' }))
      .mockImplementationOnce(() => json({ id: 're_1', status: 'succeeded' }));
    await expect(make(f as never).refundPayment(input)).resolves.toEqual({
      providerRefundId: 're_1',
      status: 'succeeded',
    });
    const [url, init] = f.mock.calls[1] as [string, RequestInit];
    expect(url).toBe('https://api.stripe.com/v1/refunds');
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('re_attempt_1');
    const form = new URLSearchParams(init.body as string);
    expect(form.get('payment_intent')).toBe('pi_7');
    expect(form.get('amount')).toBe('500');
    expect(form.get('metadata[paymentId]')).toBe('pay_1');
  });
  it('uses a pi_ reference directly and maps pending / failed statuses', async () => {
    const f = jest
      .fn()
      .mockImplementationOnce(() => json({ id: 're_2', status: 'pending' }))
      .mockImplementationOnce(() => json({ id: 're_3', status: 'failed' }));
    const p = make(f as never);
    await expect(p.refundPayment({ ...input, providerReference: 'pi_9' })).resolves.toMatchObject({
      status: 'pending',
    });
    await expect(p.refundPayment({ ...input, providerReference: 'pi_9' })).resolves.toMatchObject({ status: 'failed' });
    expect(f).toHaveBeenCalledTimes(2);
  });
  it('maps Stripe errors to PAYMENT_PROVIDER_ERROR', async () => {
    const f = jest.fn().mockImplementation(() => json({ error: {} }, 400));
    await expect(make(f as never).refundPayment({ ...input, providerReference: 'pi_9' })).rejects.toMatchObject({
      code: 'PAYMENT_PROVIDER_ERROR',
    });
  });
});
