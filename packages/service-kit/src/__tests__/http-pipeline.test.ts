/**
 * End-to-end through a real Nest app on two listeners: envelope, BigInt, error envelope mapping,
 * validation, listener gating, ServiceTokenGuard.
 */
import { Writable } from 'node:stream';

import { Body, Controller, Get, HttpException, Post, UseGuards } from '@nestjs/common';
import { type NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { createLogger } from '@nexuscore/observability';
import { createZodDto } from 'nestjs-zod';
import request from 'supertest';
import { z } from 'zod';

import { configureServiceApp, type Listeners, startServiceListeners } from '../bootstrap/bootstrap.js';
import { ServiceKitCoreModule } from '../core/service-kit-core.module.js';
import { AppException } from '../http/app-exception.js';
import { paginated } from '../http/envelope.interceptor.js';
import { MemoryReplayStore } from '../service-auth/replay-store.js';
import { RequireServiceScopes, ServiceAuthModule, ServiceTokenGuard } from '../service-auth/service-auth.module.js';
import { ServiceTokenSigner } from '../service-auth/service-token.js';
import { makeKey, trustedKeysJson } from './helpers.js';

class CreateThingDto extends createZodDto(z.strictObject({ name: z.string().min(2), count: z.number().int() })) {}

@Controller('things')
class ThingsController {
  @Get()
  list() {
    return paginated([{ id: 'a', amountMinor: 1999n }], {
      type: 'page',
      page: 1,
      pageSize: 20,
      totalItems: 1,
      totalPages: 1,
    });
  }
  @Get('one')
  one() {
    return { id: 'x', totalMinor: 123n, at: new Date('2026-01-01T00:00:00Z') };
  }
  @Get('huge')
  huge() {
    return { n: 2n ** 60n };
  }
  @Get('denied')
  denied() {
    throw new AppException('PERMISSION_DENIED', 'No.', { meta: { permission: 'members.update' } });
  }
  @Get('nest-404')
  nest404() {
    throw new HttpException('secret internal detail', 404);
  }
  @Get('boom')
  boom() {
    throw new Error('database password is hunter2');
  }
  @Post()
  create(@Body() body: CreateThingDto) {
    return body;
  }
}

@Controller('internal/v1')
@UseGuards(ServiceTokenGuard)
class InternalController {
  @Get('ping')
  ping() {
    return { pong: true };
  }
  @Get('scoped')
  @RequireServiceScopes('authz:resolve')
  scoped() {
    return { ok: true };
  }
}

const silent = createLogger({ service: 'test', destination: new Writable({ write: (_c, _e, cb) => cb() }) });
const coreKey = makeKey();
const billingKey = makeKey();

describe('HTTP pipeline (envelope, errors, listeners, service guard)', () => {
  let app: NestExpressApplication;
  let listeners: Listeners;
  let pub: string;
  let internal: string;
  const billing = new ServiceTokenSigner('billing-service', billingKey.privateKey);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ServiceKitCoreModule.forRoot({ logger: silent }),
        ServiceAuthModule.forRootAsync({
          useFactory: () => ({
            service: 'core-api',
            privateKey: coreKey.privatePem,
            trustedKeys: trustedKeysJson({ 'billing-service': billingKey }),
            replayStore: new MemoryReplayStore(),
          }),
        }),
      ],
      controllers: [ThingsController, InternalController],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureServiceApp(app, {
      config: { NODE_ENV: 'test', SWAGGER_ENABLED: 'false', APP_URL: 'https://app.example.test' },
      logger: silent,
    });
    listeners = await startServiceListeners(app, { host: '127.0.0.1', port: 0, internalPort: 0 });
    pub = `http://127.0.0.1:${listeners.publicPort}`;
    internal = `http://127.0.0.1:${listeners.internalPort}`;
  });
  afterAll(() => listeners.close());

  it('wraps results in { data } and converts BigInt/Date', async () => {
    const res = await request(pub).get('/api/v1/things/one').expect(200);
    expect(res.body).toEqual({ data: { id: 'x', totalMinor: 123, at: '2026-01-01T00:00:00.000Z' } });
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('renders paginated results as { data, meta.pagination }', async () => {
    const res = await request(pub).get('/api/v1/things').expect(200);
    expect(res.body).toEqual({
      data: [{ id: 'a', amountMinor: 1999 }],
      meta: { pagination: { type: 'page', page: 1, pageSize: 20, totalItems: 1, totalPages: 1 } },
    });
  });

  it('refuses to serialize unsafe BigInt (500 INTERNAL_ERROR, not a lossy number)', async () => {
    const res = await request(pub).get('/api/v1/things/huge').expect(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
  });

  it('maps AppException to the error envelope with meta and echoes X-Request-Id', async () => {
    const res = await request(pub).get('/api/v1/things/denied').set('X-Request-Id', 'client-req-12345').expect(403);
    expect(res.body).toEqual({
      error: {
        code: 'PERMISSION_DENIED',
        message: 'No.',
        meta: { permission: 'members.update' },
        requestId: 'client-req-12345',
      },
    });
    expect(res.headers['x-request-id']).toBe('client-req-12345');
  });

  it('ignores unsafe client request ids', async () => {
    const res = await request(pub).get('/api/v1/things/denied').set('X-Request-Id', 'bad id\twith spaces').expect(403);
    expect(res.body.error.requestId).not.toContain(' ');
  });

  it('maps Nest HttpExceptions and unknown routes without leaking messages', async () => {
    const a = await request(pub).get('/api/v1/things/nest-404').expect(404);
    expect(a.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'The requested resource was not found.' });
    const b = await request(pub).get('/api/v1/nope').expect(404);
    expect(b.body.error.code).toBe('NOT_FOUND');
  });

  it('maps unknown errors to a generic 500 INTERNAL_ERROR', async () => {
    const res = await request(pub).get('/api/v1/things/boom').expect(500);
    expect(res.body.error).toMatchObject({ code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' });
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
  });

  it('validates bodies with zod: 400 VALIDATION_FAILED with details; unknown keys rejected', async () => {
    const res = await request(pub).post('/api/v1/things').send({ name: 'x', count: 1.5, extra: true }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    const fields = (res.body.error.details as { field?: string }[]).map((d) => d.field ?? '');
    expect(fields).toEqual(expect.arrayContaining(['name', 'count']));
    expect(res.body.error.details.length).toBeGreaterThanOrEqual(3);
    await request(pub)
      .post('/api/v1/things')
      .send({ name: 'ok', count: 2 })
      .expect(201, { data: { name: 'ok', count: 2 } });
  });

  it('maps malformed JSON to 400 BAD_REQUEST', async () => {
    const res = await request(pub)
      .post('/api/v1/things')
      .set('content-type', 'application/json')
      .send('{"name":')
      .expect(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });

  describe('listener gating', () => {
    it('internal routes are not reachable on the public listener', async () => {
      const res = await request(pub)
        .get('/internal/v1/ping')
        .set('authorization', `Service ${billing.sign({ aud: 'core-api' })}`)
        .expect(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('public API routes are not reachable on the internal listener', async () => {
      await request(internal).get('/api/v1/things/one').expect(404);
      await request(internal).get('/API/V1/things/one').expect(404);
    });

    it('the gate is case-insensitive: Express routing is, so /Internal/v1/... must not reach the handler on the public port (SECURITY §3.10a)', async () => {
      for (const path of ['/Internal/v1/ping', '/INTERNAL/v1/ping', '/internal/V1/ping'])
        await request(pub)
          .get(path)
          .set('authorization', `Service ${billing.sign({ aud: 'core-api' })}`)
          .expect(404);
    });
  });

  describe('originGuard (CSRF defence in depth, SECURITY §3.2)', () => {
    const body = { name: 'ok', count: 1 };

    it('rejects state-changing requests from another origin (Origin or Referer) with 403, before the handler runs', async () => {
      for (const set of [
        { origin: 'https://evil.example' },
        { origin: 'null' },
        { origin: 'https://app.example.test.evil.example' },
        { origin: 'http://app.example.test' },
        { referer: 'https://evil.example/page' },
      ]) {
        const res = await request(pub).post('/api/v1/things').set(set).send(body).expect(403);
        expect(res.body.error).toMatchObject({ code: 'PERMISSION_DENIED', meta: { reason: 'ORIGIN_NOT_ALLOWED' } });
      }
      await request(pub).post('/api/v1/things').set('sec-fetch-site', 'cross-site').send(body).expect(403);
      await request(pub).delete('/api/v1/things').set('origin', 'https://evil.example').expect(403);
    });

    it('lets the web origin, same-site/none fetch metadata and header-less (non-browser) clients through; GET is never blocked', async () => {
      await request(pub).post('/api/v1/things').set('origin', 'https://app.example.test').send(body).expect(201);
      await request(pub)
        .post('/api/v1/things')
        .set('referer', 'https://app.example.test/o/acme')
        .send(body)
        .expect(201);
      await request(pub).post('/api/v1/things').set('sec-fetch-site', 'same-origin').send(body).expect(201);
      await request(pub).post('/api/v1/things').send(body).expect(201);
      await request(pub).get('/api/v1/things/one').set('origin', 'https://evil.example').expect(200);
    });

    it('exempts provider webhooks (signature-authenticated, no cookies)', async () => {
      const res = await request(pub).post('/api/v1/webhooks/stripe').set('origin', 'https://evil.example').send({});
      expect(res.status).not.toBe(403);
    });
  });

  describe('ServiceTokenGuard', () => {
    it('signed call → 200', async () => {
      const res = await request(internal)
        .get('/internal/v1/ping')
        .set('authorization', `Service ${billing.sign({ aud: 'core-api' })}`)
        .expect(200);
      expect(res.body).toEqual({ data: { pong: true } });
    });

    it('unsigned / wrong scheme → 401 SERVICE_UNAUTHORIZED', async () => {
      const a = await request(internal).get('/internal/v1/ping').expect(401);
      expect(a.body.error.code).toBe('SERVICE_UNAUTHORIZED');
      const b = await request(internal)
        .get('/internal/v1/ping')
        .set('authorization', `Bearer ${billing.sign({ aud: 'core-api' })}`)
        .expect(401);
      expect(b.body.error.code).toBe('SERVICE_UNAUTHORIZED');
    });

    it('replayed token → 401', async () => {
      const token = billing.sign({ aud: 'core-api' });
      await request(internal).get('/internal/v1/ping').set('authorization', `Service ${token}`).expect(200);
      const res = await request(internal).get('/internal/v1/ping').set('authorization', `Service ${token}`).expect(401);
      expect(res.body.error.code).toBe('SERVICE_UNAUTHORIZED');
    });

    it('missing required endpoint scope → 401; with scope → 200', async () => {
      await request(internal)
        .get('/internal/v1/scoped')
        .set('authorization', `Service ${billing.sign({ aud: 'core-api' })}`)
        .expect(401);
      await request(internal)
        .get('/internal/v1/scoped')
        .set('authorization', `Service ${billing.sign({ aud: 'core-api', scope: ['authz:resolve'] })}`)
        .expect(200);
    });
  });
});

describe('startServiceListeners — separate internal bind address (Compose edge/internal split)', () => {
  it('binds the internal listener to internalHost and the public listener to host', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ServiceKitCoreModule.forRoot({ logger: silent })],
      controllers: [ThingsController],
    }).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureServiceApp(app, { config: { NODE_ENV: 'test', SWAGGER_ENABLED: 'false' }, logger: silent });
    const listeners = await startServiceListeners(app, {
      host: '0.0.0.0',
      internalHost: '127.0.0.1',
      port: 0,
      internalPort: 0,
    });
    try {
      expect((listeners.publicServer.address() as { address: string }).address).toBe('0.0.0.0');
      expect((listeners.internalServer.address() as { address: string }).address).toBe('127.0.0.1');
    } finally {
      await listeners.close();
    }
  });
});
