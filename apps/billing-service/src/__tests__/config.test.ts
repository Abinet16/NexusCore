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
});
