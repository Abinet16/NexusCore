import { ConfigValidationError } from '@nexuscore/service-kit';

import { loadCoreApiConfig } from '../config/core-api.config.js';

const valid = {
  APP_URL: 'http://localhost:3000',
  CORE_DATABASE_URL: 'postgresql://nexus_core:x@127.0.0.1:5435/nexuscore?schema=core',
  REDIS_URL: 'redis://127.0.0.1:6382',
  BILLING_INTERNAL_URL: 'http://127.0.0.1:4200',
  SERVICE_PRIVATE_KEY: 'pem',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
};

describe('core-api config', () => {
  it('applies defaults (ports 4000/4100, service name)', () => {
    const config = loadCoreApiConfig(valid);
    expect(config).toMatchObject({
      SERVICE_NAME: 'core-api',
      PORT: 4000,
      INTERNAL_PORT: 4100,
      INTERNAL_TLS_ENABLED: false,
    });
  });

  it('refuses to boot without required settings and never echoes values', () => {
    const attempt = () =>
      loadCoreApiConfig({ ...valid, SERVICE_PRIVATE_KEY: '', CORE_DATABASE_URL: 'mysql://secret-pass@x' });
    expect(attempt).toThrow(ConfigValidationError);
    try {
      attempt();
    } catch (error) {
      expect((error as Error).message).toMatch(/SERVICE_PRIVATE_KEY/);
      expect((error as Error).message).toMatch(/CORE_DATABASE_URL/);
      expect((error as Error).message).not.toContain('secret-pass');
    }
  });

  it('rejects a missing or weak BETTER_AUTH_SECRET and a foreign SERVICE_NAME', () => {
    expect(() => loadCoreApiConfig({ ...valid, BETTER_AUTH_SECRET: 'short' })).toThrow(/BETTER_AUTH_SECRET/);
    expect(() => loadCoreApiConfig({ ...valid, BETTER_AUTH_SECRET: undefined })).toThrow(/BETTER_AUTH_SECRET/);
    expect(() => loadCoreApiConfig({ ...valid, SERVICE_NAME: 'billing-service' })).toThrow(/SERVICE_NAME/);
  });

  it('derives auth settings: BETTER_AUTH_URL = APP_URL, secure cookies except plain-http dev, rate limit on', () => {
    expect(loadCoreApiConfig(valid)).toMatchObject({
      BETTER_AUTH_URL: 'http://localhost:3000',
      AUTH_SECURE_COOKIES: false,
      AUTH_RATE_LIMIT_ENABLED: true,
    });
    expect(loadCoreApiConfig({ ...valid, APP_URL: 'https://app.example.com' }).AUTH_SECURE_COOKIES).toBe(true);
    expect(
      loadCoreApiConfig({ ...valid, NODE_ENV: 'production', AUTH_SECURE_COOKIES: 'false' }).AUTH_SECURE_COOKIES,
    ).toBe(true);
    expect(loadCoreApiConfig({ ...valid, AUTH_RATE_LIMIT_ENABLED: 'false' }).AUTH_RATE_LIMIT_ENABLED).toBe(false);
  });
});
