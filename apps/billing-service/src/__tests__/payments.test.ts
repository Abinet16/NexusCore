import { canTransitionPayment, type PaymentState } from '../modules/payments/domain/payment-state.js';
import { PaymentProviderRegistry } from '../modules/payments/domain/provider-registry.js';
import { buildProviders } from '../modules/payments/payments.providers.js';
import { requestHash } from '../modules/payments/controllers/idempotency.interceptor.js';
import { FakePaymentProvider } from '../modules/payments/infrastructure/providers/fake-payment.provider.js';

describe('payment state machine', () => {
  it('moves forward only', () => {
    expect(canTransitionPayment('PENDING', 'SUCCEEDED')).toBe(true);
    expect(canTransitionPayment('PENDING', 'REQUIRES_ACTION')).toBe(true);
    expect(canTransitionPayment('PROCESSING', 'PENDING')).toBe(false);
    expect(canTransitionPayment('FAILED', 'PENDING')).toBe(false);
  });
  it('allows late success after failure/expiry but never leaves success/refund states', () => {
    for (const s of ['FAILED', 'EXPIRED', 'CANCELLED'] as PaymentState[])
      expect(canTransitionPayment(s, 'SUCCEEDED')).toBe(true);
    for (const s of ['SUCCEEDED', 'REFUNDED', 'PARTIALLY_REFUNDED'] as PaymentState[]) {
      for (const t of ['PENDING', 'FAILED', 'SUCCEEDED', 'EXPIRED'] as PaymentState[])
        expect(canTransitionPayment(s, t)).toBe(false);
    }
  });
});

describe('PaymentProviderRegistry', () => {
  const stripe = new FakePaymentProvider('stripe', ['USD']);
  const chapa = new FakePaymentProvider('chapa', ['ETB']);
  const arif = new FakePaymentProvider('arifpay', ['ETB']);
  const reg = new PaymentProviderRegistry([arif, chapa, stripe]);

  it('routes currency to the preferred provider', () => {
    expect(reg.forCurrency('USD')?.key).toBe('stripe');
    expect(reg.forCurrency('ETB')?.key).toBe('chapa');
    expect(reg.forCurrency('EUR')).toBeUndefined();
  });
  it('falls back to arifpay when chapa is not registered', () => {
    expect(new PaymentProviderRegistry([arif, stripe]).forCurrency('ETB')?.key).toBe('arifpay');
  });
  it('looks up by key and checks currency support', () => {
    expect(reg.get('chapa')).toBe(chapa);
    expect(reg.supports('chapa', 'USD')).toBe(false);
    expect(reg.supports('stripe', 'usd')).toBe(true);
  });
  it('rejects duplicate keys', () => {
    expect(() => new PaymentProviderRegistry([stripe, stripe])).toThrow(/Duplicate/);
  });
  it('registers the fake provider only when explicitly enabled and not in production', () => {
    expect(buildProviders({ NODE_ENV: 'test' })).toEqual([]);
    expect(buildProviders({ NODE_ENV: 'development', FAKE_PAYMENT_PROVIDER_ENABLED: false })).toEqual([]);
    expect(buildProviders({ NODE_ENV: 'test', FAKE_PAYMENT_PROVIDER_ENABLED: true }).map((p) => p.key)).toEqual([
      'stripe',
      'chapa',
      'arifpay',
    ]);
    expect(buildProviders({ NODE_ENV: 'production', FAKE_PAYMENT_PROVIDER_ENABLED: true })).toEqual([]);
    expect(buildProviders({ NODE_ENV: 'production' })).toEqual([]);
  });
});

describe('idempotency request hash', () => {
  it('is stable across key order and sensitive to path/body', () => {
    const a = requestHash('POST', '/x', { a: 1, b: { c: 2, d: 3 } });
    expect(requestHash('POST', '/x', { b: { d: 3, c: 2 }, a: 1 })).toBe(a);
    expect(requestHash('POST', '/y', { a: 1, b: { c: 2, d: 3 } })).not.toBe(a);
    expect(requestHash('POST', '/x', { a: 2 })).not.toBe(a);
    expect(requestHash('POST', '/x', undefined)).toBe(requestHash('POST', '/x', {}));
  });
});
