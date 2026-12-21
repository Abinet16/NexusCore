import { ConfigValidationError } from '@nexuscore/service-kit';

import { loadBillingServiceConfig } from '../config/billing-service.config.js';

const valid = {
  APP_URL: 'http://localhost:3000',
  BILLING_DATABASE_URL: 'postgresql://nexus_billing:x@127.0.0.1:5435/nexuscore?schema=billing',
  REDIS_URL: 'redis://127.0.0.1:6382',
  CORE_INTERNAL_URL: 'http://127.0.0.1:4100',
  SERVICE_PRIVATE_KEY: 'pem',
};

describe('billing-service config', () => {
  it('applies defaults (ports 4300/4200, service name)', () => {
    expect(loadBillingServiceConfig(valid)).toMatchObject({
      SERVICE_NAME: 'billing-service',
      PORT: 4300,
      INTERNAL_PORT: 4200,
    });
  });

  it('refuses to boot without its database URL or key, without echoing values', () => {
    const attempt = () =>
      loadBillingServiceConfig({ ...valid, BILLING_DATABASE_URL: undefined, SERVICE_PRIVATE_KEY: '' });
    expect(attempt).toThrow(ConfigValidationError);
    expect(attempt).toThrow(/BILLING_DATABASE_URL/);
    expect(() => loadBillingServiceConfig({ ...valid, SERVICE_NAME: 'core-api' })).toThrow(/SERVICE_NAME/);
  });

  describe('fake payment provider opt-in (SECURITY-REVIEW-P11 R-5)', () => {
    it('is off by default and the secret has no default', () => {
      const config = loadBillingServiceConfig({ ...valid, NODE_ENV: 'development' });
      expect(config.FAKE_PAYMENT_PROVIDER_ENABLED).toBe(false);
      expect(config.FAKE_PROVIDER_WEBHOOK_SECRET).toBeUndefined();
    });

    it('outside tests, enabling it requires a configured secret (>= 8 chars)', () => {
      const dev = { ...valid, NODE_ENV: 'development', FAKE_PAYMENT_PROVIDER_ENABLED: 'true' };
      expect(() => loadBillingServiceConfig(dev)).toThrow(/FAKE_PROVIDER_WEBHOOK_SECRET/);
      expect(() => loadBillingServiceConfig({ ...dev, FAKE_PROVIDER_WEBHOOK_SECRET: 'short' })).toThrow(
        /FAKE_PROVIDER_WEBHOOK_SECRET/,
      );
      expect(loadBillingServiceConfig({ ...dev, FAKE_PROVIDER_WEBHOOK_SECRET: 'a-long-enough-secret' })).toMatchObject({
        FAKE_PAYMENT_PROVIDER_ENABLED: true,
        FAKE_PROVIDER_WEBHOOK_SECRET: 'a-long-enough-secret',
      });
    });

    it('NODE_ENV=test may default the secret', () => {
      expect(
        loadBillingServiceConfig({ ...valid, NODE_ENV: 'test', FAKE_PAYMENT_PROVIDER_ENABLED: 'true' }),
      ).toMatchObject({ FAKE_PAYMENT_PROVIDER_ENABLED: true, FAKE_PROVIDER_WEBHOOK_SECRET: 'dev-fake-webhook-secret' });
    });

    it('refuses to boot with the flag set in production', () => {
      const attempt = () =>
        loadBillingServiceConfig({
          ...valid,
          NODE_ENV: 'production',
          FAKE_PAYMENT_PROVIDER_ENABLED: 'true',
          FAKE_PROVIDER_WEBHOOK_SECRET: 'a-long-enough-secret',
        });
      expect(attempt).toThrow(ConfigValidationError);
      expect(attempt).toThrow(/FAKE_PAYMENT_PROVIDER_ENABLED/);
    });
  });
});
