/**
 * P5-5 — usage: consume (Redis + idempotent usage_records) → worker flush (usage_counters) → read endpoints
 * (billing.read), against the dev billing DB and Redis with core-api's principal resolution stubbed.
 */
import { createPrivateKey, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Prisma } from '@nexuscore/db-billing';
import { type PermissionKey, type ResolvePrincipalResponse } from '@nexuscore/contracts';
import { createLogger } from '@nexuscore/observability';
import {
  configureServiceApp,
  hashSessionToken,
  keyIdFor,
  type Listeners,
  REDIS_CLIENT,
  type Redis,
  ServiceTokenSigner,
  startServiceListeners,
} from '@nexuscore/service-kit';

import { AppModule } from '../app.module.js';
import { loadBillingServiceConfig } from '../config/billing-service.config.js';
import { type PrismaService } from '../database/prisma.service.js';
import { BILLING_DB } from '../domain/tokens.js';
import { AccountProvisioningService } from '../modules/accounts/application/account-provisioning.service.js';
import { UsageFlushService } from '../modules/usage/application/usage-flush.service.js';
import { UsageService } from '../modules/usage/application/usage.service.js';

const silent = createLogger({ service: 'billing-service', destination: new Writable({ write: (_c, _e, cb) => cb() }) });
const keyPair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    kid: keyIdFor(privateKey),
  };
};
const billingKey = keyPair();
const coreKey = keyPair();

type UsageRow = { featureKey: string; used: number | null; enabled: boolean; quantity: number; source: string | null };
type Body = { data?: UsageRow[]; meta?: { pagination?: { nextCursor: string | null } }; error?: { code: string } };

describe('billing usage (P5-5)', () => {
  let listeners: Listeners;
  let base: string;
  let redis: Redis;
  let prisma: PrismaService;
  let stub: Server;
  let usage: UsageService;
  let flush: UsageFlushService;
  let provisioning: AccountProvisioningService;
  let internal: string;
  let coreSigner: ServiceTokenSigner;
  const sessions = new Map<string, { orgId: string; perms: PermissionKey[] }>();
  const orgIds: string[] = [];

  beforeAll(async () => {
    stub = createServer((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as { cookieHeader: string; organizationId?: string };
        const token = /session_token=([^.;]+)/.exec(body.cookieHeader ?? '')?.[1] ?? '';
        const s = sessions.get(token);
        const answer: ResolvePrincipalResponse = !s
          ? { authenticated: false }
          : {
              authenticated: true,
              user: { id: randomUUID(), email: 'u@example.test', name: 'U', emailVerified: true, platformRole: 'user' },
              sessionTokenHash: hashSessionToken(token),
              userVersion: 0,
              ...(body.organizationId === undefined
                ? {}
                : {
                    organization: {
                      id: s.orgId,
                      status: 'active',
                      authzVersion: 1,
                      membership: { id: randomUUID(), status: 'active', roleKeys: ['member'], isOwner: false },
                      permissions: {
                        orgGrants: s.perms,
                        orgDenies: [],
                        scopedGrants: [],
                        scopedDenies: [],
                        nextExpiry: null,
                      },
                    },
                  }),
            };
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: answer }));
      });
    });
    await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
    const config = loadBillingServiceConfig({
      ...process.env,
      PORT: '0',
      INTERNAL_PORT: '0',
      HOST: '127.0.0.1',
      SERVICE_PRIVATE_KEY: billingKey.privatePem,
      SERVICE_TRUSTED_KEYS: JSON.stringify({ 'core-api': { [coreKey.kid]: coreKey.publicPem } }),
      CORE_INTERNAL_URL: `http://127.0.0.1:${(stub.address() as AddressInfo).port}`,
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config, silent)] }).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureServiceApp(app, { config: { NODE_ENV: 'test', SWAGGER_ENABLED: 'false' }, logger: silent });
    listeners = await startServiceListeners(app, { host: '127.0.0.1', port: 0, internalPort: 0 });
    base = `http://127.0.0.1:${listeners.publicPort}/api/v1`;
    internal = `http://127.0.0.1:${listeners.internalPort}/internal/v1`;
    coreSigner = new ServiceTokenSigner('core-api', createPrivateKey(coreKey.privatePem));
    redis = app.get<Redis>(REDIS_CLIENT);
    prisma = app.get<PrismaService>(BILLING_DB);
    usage = app.get(UsageService);
    flush = app.get(UsageFlushService);
    provisioning = app.get(AccountProvisioningService);
  });

  afterAll(async () => {
    const keys = await redis.keys(`usage:${'*'}`);
    const mine = keys.filter((k) => orgIds.some((o) => k.includes(o)));
    if (mine.length) await redis.del(...mine);
    await prisma.outboxEvent.deleteMany({ where: { organizationId: { in: orgIds } } });
    await listeners?.close();
    stub.closeAllConnections();
    await new Promise((r) => stub.close(r));
  });

  async function org(perms: PermissionKey[] = ['billing.read']) {
    const orgId = randomUUID();
    orgIds.push(orgId);
    const token = randomBytes(16).toString('hex');
    sessions.set(token, { orgId, perms });
    await provisioning.ensure(orgId, `Org ${orgId.slice(0, 6)}`, { type: 'system' });
    const get = async (path: string) => {
      const res = await fetch(`${base}/orgs/${orgId}/billing/usage${path}`, {
        headers: { cookie: `better-auth.session_token=${token}.sig` },
      });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as Body };
    };
    return { orgId, get };
  }

  it('consume → flush → read, idempotent at every step', async () => {
    const { orgId, get } = await org();
    const meter = 'meter.api_requests';
    expect(await usage.consume(orgId, meter, 3, { idempotencyKey: `k-${orgId}`, source: 'test' })).toMatchObject({
      used: 3,
      applied: true,
    });
    expect(await usage.consume(orgId, meter, 3, { idempotencyKey: `k-${orgId}`, source: 'test' })).toMatchObject({
      used: 3,
      applied: false,
    });
    await usage.consume(orgId, meter, 2);

    const before = await get(`?featureKey=${meter}`);
    expect(before.status).toBe(200);
    expect(before.body.data?.[0]).toMatchObject({ featureKey: meter, used: 5, enabled: true });

    const first = await flush.flush();
    expect(first.flushed).toBeGreaterThanOrEqual(1);
    await flush.flush(); // idempotent
    const rows = await prisma.usageCounter.findMany({ where: { organizationId: orgId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.used).toBe(5n);
    expect(rows[0]!.periodEnd.getTime()).toBeGreaterThan(rows[0]!.periodStart.getTime());

    // Redis lost (flushed value survives): read falls back to the durable counter
    const keys = (await redis.keys(`usage:${orgId}:*`)) as string[];
    await redis.del(...keys);
    expect((await get(`?featureKey=${meter}`)).body.data?.[0]?.used).toBe(5);

    const records = await get(`/records?featureKey=${meter}&limit=1`);
    expect(records.status).toBe(200);
    expect(records.body.data).toHaveLength(1);
    expect(records.body.data?.[0]).toMatchObject({ featureKey: meter, quantity: 3, source: 'test' });
  });

  it('requires billing.read', async () => {
    const { get } = await org([]);
    expect((await get('')).status).toBe(403);
    expect((await get('/records')).status).toBe(403);
  });

  describe('internal POST /internal/v1/usage/consume', () => {
    const meter = 'meter.api_requests';
    const consume = (body: unknown, headers: Record<string, string>, url = `${internal}/usage/consume`) =>
      fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
    const auth = (scope: ('usage:write' | 'entitlements:read')[]) => ({
      authorization: `Service ${coreSigner.sign({ aud: 'billing-service', scope })}`,
    });

    it('valid token consumes (idempotent); wrong scope / user cookie 401; public listener 404', async () => {
      const { orgId } = await org();
      const body = { organizationId: orgId, meterKey: meter, quantity: 4, idempotencyKey: `i-${orgId}` };
      const ok = await consume(body, auth(['usage:write']));
      expect(ok.status).toBe(200);
      expect(((await ok.json()) as { data: unknown }).data).toEqual({
        used: 4,
        limit: 10_000,
        remaining: 9_996,
        applied: true,
      });
      const again = await consume(body, auth(['usage:write']));
      expect(((await again.json()) as { data: unknown }).data).toMatchObject({ used: 4, applied: false });

      expect((await consume(body, auth(['entitlements:read']))).status).toBe(401);
      expect((await consume(body, { cookie: 'better-auth.session_token=abc.sig' })).status).toBe(401);
      expect((await consume(body, {})).status).toBe(401);
      expect(
        (await consume(body, auth(['usage:write']), `${base.replace('/api/v1', '')}/internal/v1/usage/consume`)).status,
      ).toBe(404);
      expect((await consume({ ...body, quantity: 0 }, auth(['usage:write']))).status).toBe(400);
    });

    it('hard limit exceeded → LIMIT_EXCEEDED', async () => {
      const { orgId } = await org();
      const free = await prisma.plan.findUniqueOrThrow({ where: { key: 'free' } });
      const prev = free.metadata as Record<string, unknown> | null;
      await prisma.plan.update({
        where: { id: free.id },
        data: { metadata: { ...(prev ?? {}), hardMeters: [meter] } },
      });
      try {
        const res = await consume({ organizationId: orgId, meterKey: meter, quantity: 10_001 }, auth(['usage:write']));
        expect(res.status).toBe(403);
        expect(((await res.json()) as Body).error?.code).toBe('LIMIT_EXCEEDED');
        const fit = await consume({ organizationId: orgId, meterKey: meter, quantity: 10_000 }, auth(['usage:write']));
        expect(((await fit.json()) as { data: unknown }).data).toMatchObject({ used: 10_000, remaining: 0 });
        expect(
          (await consume({ organizationId: orgId, meterKey: meter, quantity: 1 }, auth(['usage:write']))).status,
        ).toBe(403);
      } finally {
        await prisma.plan.update({
          where: { id: free.id },
          data: prev === null ? { metadata: Prisma.DbNull } : { metadata: prev as Prisma.InputJsonValue },
        });
      }
    });
  });
});
