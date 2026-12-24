/**
 * SECURITY-REVIEW-P11 R-3: per-client-IP limits on the unauthenticated surfaces (`GET /public/plans`,
 * `POST /webhooks/:provider`). Behind a trusted proxy (`TRUSTED_PROXIES`) the client is taken from X-Forwarded-For,
 * so one client is limited without affecting the others.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { REDIS_KEYS } from '@nexuscore/contracts';
import { createLogger } from '@nexuscore/observability';
import {
  configureServiceApp,
  type Listeners,
  REDIS_CLIENT,
  type Redis,
  startServiceListeners,
} from '@nexuscore/service-kit';

import { AppModule } from '../app.module.js';
import { loadBillingServiceConfig } from '../config/billing-service.config.js';

const silent = createLogger({ service: 'billing-service', destination: new Writable({ write: (_c, _e, cb) => cb() }) });

describe('rate limits on public billing endpoints (R-3)', () => {
  let listeners: Listeners;
  let base: string;
  let redis: Redis;
  // a fresh address range per run: buckets live for a minute and other suites share Redis
  const prefix = `198.18.${randomBytes(1)[0]! % 250}`;
  const ip = (n: number) => `${prefix}.${n}`;

  beforeAll(async () => {
    const config = loadBillingServiceConfig({
      ...process.env,
      PORT: '0',
      INTERNAL_PORT: '0',
      HOST: '127.0.0.1',
      SERVICE_PRIVATE_KEY: generateKeyPairSync('ed25519')
        .privateKey.export({ type: 'pkcs8', format: 'pem' })
        .toString(),
      CORE_INTERNAL_URL: 'http://127.0.0.1:9',
      TRUSTED_PROXIES: '127.0.0.1/32,::1/128',
      PUBLIC_PLANS_RATE_LIMIT: '3',
      WEBHOOK_RATE_LIMIT: '3',
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config, silent)] }).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureServiceApp(app, {
      config: { NODE_ENV: 'test', SWAGGER_ENABLED: 'false' },
      logger: silent,
      trustedProxies: config.TRUSTED_PROXIES,
    });
    listeners = await startServiceListeners(app, { host: '127.0.0.1', port: 0, internalPort: 0 });
    base = `http://127.0.0.1:${listeners.publicPort}/api/v1`;
    redis = app.get<Redis>(REDIS_CLIENT);
  });

  afterAll(async () => {
    await listeners?.close();
  });

  const plans = (client: string) => fetch(`${base}/public/plans`, { headers: { 'x-forwarded-for': client } });
  const webhook = (client: string) =>
    fetch(`${base}/webhooks/not-a-provider`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': client },
      body: '{}',
    });

  it('limits GET /public/plans per client address with 429 RATE_LIMITED and Retry-After metadata', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await plans(ip(1))).status);
    expect(statuses).toEqual([200, 200, 200]);
    const limited = await plans(ip(1));
    expect(limited.status).toBe(429);
    const body = (await limited.json()) as { error: { code: string; meta?: { retryAfterSeconds?: number } } };
    expect(body.error.code).toBe('RATE_LIMITED');
    expect(body.error.meta?.retryAfterSeconds).toBeGreaterThan(0);
    expect((await plans(ip(2))).status).toBe(200);
  });

  it('limits POST /webhooks/:provider per client address before any provider/DB work', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await webhook(ip(3))).status);
    expect(statuses.slice(0, 3).every((s) => s !== 429)).toBe(true);
    expect(statuses[3]).toBe(429);
    expect((await webhook(ip(4))).status).not.toBe(429);
    expect(await redis.exists(REDIS_KEYS.rateLimit('webhooks', ip(3)))).toBe(1);
  });
});
