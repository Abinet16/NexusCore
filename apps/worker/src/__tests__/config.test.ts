import { ConfigValidationError } from '@nexuscore/service-kit';

import { loadWorkerConfig } from '../config/worker.config.js';

const valid = {
  CORE_DATABASE_URL: 'postgresql://nexus_core:x@127.0.0.1:5435/nexuscore?schema=core',
  BILLING_DATABASE_URL: 'postgresql://nexus_billing:x@127.0.0.1:5435/nexuscore?schema=billing',
  REDIS_URL: 'redis://127.0.0.1:6382',
  SMTP_URL: 'smtp://127.0.0.1:1025',
};

describe('worker config', () => {
  it('applies defaults (health :4400, relay every 1 s, batch 100)', () => {
    expect(loadWorkerConfig(valid)).toMatchObject({
      SERVICE_NAME: 'worker',
      HEALTH_PORT: 4400,
      QUEUE_PREFIX: 'bull',
      OUTBOX_RELAY_INTERVAL_MS: 1000,
      OUTBOX_RELAY_BATCH_SIZE: 100,
      OUTBOX_MAX_ATTEMPTS: 10,
    });
  });

  it('requires both database URLs and never echoes values', () => {
    const attempt = () => loadWorkerConfig({ ...valid, BILLING_DATABASE_URL: 'mysql://secret-pass@x' });
    expect(attempt).toThrow(ConfigValidationError);
    try {
      attempt();
    } catch (error) {
      expect((error as Error).message).toContain('BILLING_DATABASE_URL');
      expect((error as Error).message).not.toContain('secret-pass');
    }
    expect(() => loadWorkerConfig({ ...valid, CORE_DATABASE_URL: undefined })).toThrow(/CORE_DATABASE_URL/);
  });

  it('rejects unsafe queue prefixes', () => {
    expect(() => loadWorkerConfig({ ...valid, QUEUE_PREFIX: 'a:b' })).toThrow(/QUEUE_PREFIX/);
  });

  it('requires an SMTP URL for email delivery and defaults the sender', () => {
    expect(loadWorkerConfig(valid)).toMatchObject({
      MAIL_FROM: 'NexusCore <no-reply@nexuscore.local>',
      NOTIFICATION_CONSUMER_CONCURRENCY: 5,
    });
    expect(() => loadWorkerConfig({ ...valid, SMTP_URL: 'http://mail' })).toThrow(/SMTP_URL/);
  });

  it('fake payment provider is opt-in, never in production, and needs a secret outside tests (R-5)', () => {
    expect(loadWorkerConfig(valid)).toMatchObject({ FAKE_PAYMENT_PROVIDER_ENABLED: false });
    const dev = { ...valid, NODE_ENV: 'development', FAKE_PAYMENT_PROVIDER_ENABLED: 'true' };
    expect(() => loadWorkerConfig(dev)).toThrow(/FAKE_PROVIDER_WEBHOOK_SECRET/);
    expect(loadWorkerConfig({ ...dev, FAKE_PROVIDER_WEBHOOK_SECRET: 'a-long-enough-secret' })).toMatchObject({
      FAKE_PAYMENT_PROVIDER_ENABLED: true,
    });
    expect(
      loadWorkerConfig({ ...valid, NODE_ENV: 'test', FAKE_PAYMENT_PROVIDER_ENABLED: 'true' })
        .FAKE_PROVIDER_WEBHOOK_SECRET,
    ).toBe('dev-fake-webhook-secret');
    expect(() =>
      loadWorkerConfig({ ...dev, NODE_ENV: 'production', FAKE_PROVIDER_WEBHOOK_SECRET: 'a-long-enough-secret' }),
    ).toThrow(/FAKE_PAYMENT_PROVIDER_ENABLED/);
  });
});
