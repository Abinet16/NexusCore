/**
 * P2-8 / P2-13 integration: the real billing-service AppModule against Compose Postgres (schema billing) and
 * Redis, on ephemeral public + internal ports, with ephemeral Ed25519 keys.
 *   * /health/live, /health/ready (db + redis up)
 *   * core-api → billing-service signed ping via InternalHttpClient (the client core uses) → 200
 *   * worker → billing-service signed ping → 200
 *   * unsigned / forged / expired / wrong audience / replayed → 401 SERVICE_UNAUTHORIZED
 *   * internal route not reachable on the public listener; Swagger excludes internal routes
 */
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { createLogger } from '@nexuscore/observability';
import {
  configureServiceApp,
  InternalCallError,
  InternalHttpClient,
  keyIdFor,
  type Listeners,
  ServiceTokenSigner,
  signClaims,
  startServiceListeners,
} from '@nexuscore/service-kit';
import request from 'supertest';

import { AppModule } from '../app.module.js';
import { loadBillingServiceConfig } from '../config/billing-service.config.js';

function makeKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKey,
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    kid: keyIdFor(privateKey),
  };
}

const silent = createLogger({ service: 'billing-service', destination: new Writable({ write: (_c, _e, cb) => cb() }) });
const billingKey = makeKey();
const coreKey = makeKey();
const workerKey = makeKey();
const now = () => Math.floor(Date.now() / 1000);

describe('billing-service skeleton (integration)', () => {
  let listeners: Listeners;
  let pub: string;
  let internal: string;

  beforeAll(async () => {
    const config = loadBillingServiceConfig({
      ...process.env,
      PORT: '0',
      INTERNAL_PORT: '0',
      HOST: '127.0.0.1',
      SERVICE_PRIVATE_KEY: billingKey.privatePem,
      SERVICE_TRUSTED_KEYS: JSON.stringify({
        'core-api': { [coreKey.kid]: coreKey.publicPem },
        worker: { [workerKey.kid]: workerKey.publicPem },
      }),
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config, silent)] }).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureServiceApp(app, {
      config: { NODE_ENV: 'test', SWAGGER_ENABLED: 'true' },
      logger: silent,
      swagger: { title: 'billing-service', description: 'test', version: '0' },
    });
    listeners = await startServiceListeners(app, { host: '127.0.0.1', port: 0, internalPort: 0 });
    pub = `http://127.0.0.1:${listeners.publicPort}`;
    internal = `http://127.0.0.1:${listeners.internalPort}`;
  });

  afterAll(async () => {
    await listeners?.close();
  });

  const pingAs = (signer: ServiceTokenSigner) =>
    new InternalHttpClient({ signer, target: 'billing-service', baseUrl: internal, timeoutMs: 2000 }).get<{
      service: string;
      caller: string;
    }>('/ping');

  it('GET /health/live → 200 { status: ok } (no envelope)', async () => {
    await request(pub).get('/health/live').expect(200, { status: 'ok' });
  });

  it('GET /health/ready → 200 with own schema + Redis up (core-api peer is non-critical)', async () => {
    const res = await request(pub).get('/health/ready').expect(200);
    expect(res.body).toMatchObject({ checks: { db: { status: 'up' }, redis: { status: 'up' } } });
    expect(['ok', 'degraded']).toContain(res.body.status);
    expect(res.body.checks['core-api']).toBeDefined();
  });

  it('core-api → billing-service signed ping succeeds', async () => {
    const result = await pingAs(new ServiceTokenSigner('core-api', coreKey.privateKey));
    expect(result).toMatchObject({ service: 'billing-service', caller: 'core-api' });
  });

  it('worker → billing-service signed ping succeeds', async () => {
    const result = await pingAs(new ServiceTokenSigner('worker', workerKey.privateKey));
    expect(result).toMatchObject({ service: 'billing-service', caller: 'worker' });
  });

  it('unsigned → 401 SERVICE_UNAUTHORIZED', async () => {
    const res = await request(internal).get('/internal/v1/ping').expect(401);
    expect(res.body.error).toMatchObject({ code: 'SERVICE_UNAUTHORIZED' });
    expect(res.body.error.requestId).toBeTruthy();
  });

  it('forged (attacker key with the core-api kid) → 401', async () => {
    const attacker = makeKey();
    const token = signClaims(
      { iss: 'core-api', aud: 'billing-service', iat: now(), exp: now() + 30, jti: randomUUID(), scope: [] },
      attacker.privateKey,
      coreKey.kid,
    );
    const res = await request(internal).get('/internal/v1/ping').set('authorization', `Service ${token}`).expect(401);
    expect(res.body.error.code).toBe('SERVICE_UNAUTHORIZED');
    // and via the client: surfaces as InternalCallError 401
    const err = await pingAs(new ServiceTokenSigner('core-api', attacker.privateKey)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InternalCallError);
    expect(err).toMatchObject({ status: 401, code: 'SERVICE_UNAUTHORIZED' });
  });

  it('expired → 401', async () => {
    const iat = now() - 300;
    const token = signClaims(
      { iss: 'core-api', aud: 'billing-service', iat, exp: iat + 60, jti: randomUUID(), scope: [] },
      coreKey.privateKey,
      coreKey.kid,
    );
    const res = await request(internal).get('/internal/v1/ping').set('authorization', `Service ${token}`).expect(401);
    expect(res.body.error.code).toBe('SERVICE_UNAUTHORIZED');
  });

  it('token for another audience → 401', async () => {
    const token = new ServiceTokenSigner('worker', workerKey.privateKey).sign({ aud: 'core-api' });
    await request(internal).get('/internal/v1/ping').set('authorization', `Service ${token}`).expect(401);
  });

  it('replayed token → 401 (jti cache in Redis)', async () => {
    const token = new ServiceTokenSigner('core-api', coreKey.privateKey).sign({ aud: 'billing-service' });
    await request(internal).get('/internal/v1/ping').set('authorization', `Service ${token}`).expect(200);
    const res = await request(internal).get('/internal/v1/ping').set('authorization', `Service ${token}`).expect(401);
    expect(res.body.error.code).toBe('SERVICE_UNAUTHORIZED');
  });

  it('internal ping is not served on the public listener', async () => {
    const token = new ServiceTokenSigner('core-api', coreKey.privateKey).sign({ aud: 'billing-service' });
    await request(pub).get('/internal/v1/ping').set('authorization', `Service ${token}`).expect(404);
  });

  it('public API lives under /api/v1 with the error envelope; Swagger excludes internal routes', async () => {
    const res = await request(pub).get('/api/v1/does-not-exist').expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    const doc = await request(pub).get('/api/docs/openapi.json').expect(200);
    const paths = Object.keys(doc.body.paths as Record<string, unknown>);
    expect(paths).toEqual(expect.arrayContaining(['/health/live', '/health/ready']));
    expect(paths.some((p) => p.startsWith('/internal'))).toBe(false);
  });
});
