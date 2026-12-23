import { FakePaymentProvider } from '../modules/payments/infrastructure/providers/fake-payment.provider.js';
import { InvalidWebhookSignatureError } from '../modules/payments/domain/webhook-errors.js';

describe('FakePaymentProvider.verifyWebhook', () => {
  const fake = new FakePaymentProvider('stripe', ['USD'], 'unit-secret-1');
  const body = Buffer.from(JSON.stringify({ id: 'evt_1', type: 'payment.succeeded', providerReference: 'fake_x' }));

  it('accepts a correct HMAC-SHA256 signature and normalizes the event', async () => {
    const ev = await fake.verifyWebhook({ rawBody: body, headers: { 'x-fake-signature': fake.sign(body) } });
    expect(ev).toMatchObject({ providerEventId: 'evt_1', type: 'payment.succeeded', providerReference: 'fake_x' });
  });

  it('rejects missing, wrong, tampered and wrong-secret signatures', async () => {
    const other = new FakePaymentProvider('stripe', ['USD'], 'another-secret');
    await expect(fake.verifyWebhook({ rawBody: body, headers: {} })).rejects.toBeInstanceOf(
      InvalidWebhookSignatureError,
    );
    await expect(fake.verifyWebhook({ rawBody: body, headers: { 'x-fake-signature': 'zz' } })).rejects.toBeInstanceOf(
      InvalidWebhookSignatureError,
    );
    await expect(
      fake.verifyWebhook({ rawBody: body, headers: { 'x-fake-signature': other.sign(body) } }),
    ).rejects.toBeInstanceOf(InvalidWebhookSignatureError);
    const tampered = Buffer.from(body.toString().replace('evt_1', 'evt_2'));
    await expect(
      fake.verifyWebhook({ rawBody: tampered, headers: { 'x-fake-signature': fake.sign(body) } }),
    ).rejects.toBeInstanceOf(InvalidWebhookSignatureError);
  });
});
