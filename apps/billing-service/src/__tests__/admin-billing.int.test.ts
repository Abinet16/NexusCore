/**
 * P9-2a — platform admin billing API: role matrix on every `/admin/billing/*` route, cross-tenant payment /
 * invoice / subscription lists with filters, plan archive + invoice void audit. Core's principal resolution is
 * stubbed (same harness as invoices.int.test). Invoice numbers use the year 2098 so real sequences are untouched.
 */
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { type PermissionKey, type ResolvePrincipalResponse } from '@nexuscore/contracts';
import { createLogger } from '@nexuscore/observability';
import {
  configureServiceApp,
  hashSessionToken,
  keyIdFor,
  type Listeners,
  startServiceListeners,
} from '@nexuscore/service-kit';

import { AppModule } from '../app.module.js';
import { loadBillingServiceConfig } from '../config/billing-service.config.js';
import { type PrismaService } from '../database/prisma.service.js';
import { BILLING_DB } from '../domain/tokens.js';
import { AccountProvisioningService } from '../modules/accounts/application/account-provisioning.service.js';
import { InvoicesService } from '../modules/invoices/application/invoices.service.js';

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

type Body = { data?: unknown; meta?: { pagination: Record<string, unknown> }; error?: { code: string } };

describe('platform admin billing (P9-2a)', () => {
  let listeners: Listeners;
  let base: string;
  let prisma: PrismaService;
  let stub: Server;
  let invoices: InvoicesService;
  let provisioning: AccountProvisioningService;
  const sessions = new Map<
    string,
    {
      orgId: string;
      perms: PermissionKey[];
      platformRole?: 'user' | 'platform_support' | 'platform_admin';
      twoFactorEnabled?: boolean;
    }
  >();
  const orgIds: string[] = [];
  const YEAR = 2098;
  const when = new Date(Date.UTC(YEAR, 5, 1));
  const cleanup = async () => {
    await prisma.payment.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.invoice.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.invoice.deleteMany({ where: { number: { startsWith: `INV-${YEAR}-` } } });
    await prisma.invoiceNumberSequence.deleteMany({ where: { id: `INV-${YEAR}` } });
  };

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
              user: {
                id: randomUUID(),
                email: 'u@example.test',
                name: 'U',
                emailVerified: true,
                platformRole: s.platformRole ?? 'user',
                twoFactorEnabled: s.twoFactorEnabled ?? true,
              },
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
    prisma = app.get<PrismaService>(BILLING_DB);
    invoices = app.get(InvoicesService);
    await cleanup();
    provisioning = app.get(AccountProvisioningService);
  });

  afterAll(async () => {
    await cleanup();
    await prisma.outboxEvent.deleteMany({ where: { organizationId: { in: orgIds } } });
    await listeners?.close();
    stub.closeAllConnections();
    await new Promise((r) => stub.close(r));
  });

  async function org(
    perms: PermissionKey[] = ['billing.read'],
    platformRole: 'user' | 'platform_support' | 'platform_admin' = 'user',
    twoFactorEnabled = true,
  ) {
    const orgId = randomUUID();
    orgIds.push(orgId);
    const token = randomBytes(16).toString('hex');
    sessions.set(token, { orgId, perms, platformRole, twoFactorEnabled });
    await provisioning.ensure(orgId, `Org ${orgId.slice(0, 6)}`, { type: 'system' });
    const get = async (path: string, asOrg = orgId) => {
      const res = await fetch(`${base}/orgs/${asOrg}/billing/invoices${path}`, {
        headers: { cookie: `better-auth.session_token=${token}.sig` },
      });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as Body };
    };
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { cookie: `better-auth.session_token=${token}.sig`, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as Body };
    };
    const post = (path: string, body?: unknown) => call('POST', path, body);
    return { orgId, get, post, call };
  }

  const system = { type: 'system' } as const;
  const priceId = async () =>
    (await prisma.planPrice.findFirstOrThrow({ where: { plan: { key: 'starter' }, currency: 'USD', isActive: true } }))
      .id;

  const ROUTES: [string, string, unknown?][] = [
    ['GET', '/admin/billing/plans'],
    ['POST', '/admin/billing/plans', { key: 'nope', name: 'Nope' }],
    ['PATCH', `/admin/billing/plans/${randomUUID()}`, { isActive: false }],
    ['PUT', `/admin/billing/plans/${randomUUID()}/entitlements`, { entitlements: [] }],
    ['POST', `/admin/billing/plans/${randomUUID()}/prices`, { currency: 'USD', amountMinor: 1, interval: 'month' }],
    ['POST', `/admin/billing/plan-prices/${randomUUID()}/deactivate`, {}],
    ['GET', '/admin/billing/features'],
    ['GET', '/admin/billing/subscriptions'],
    ['POST', `/admin/billing/subscriptions/${randomUUID()}/transition`, { to: 'suspended' }],
    ['GET', '/admin/billing/payments'],
    ['GET', `/admin/billing/payments/${randomUUID()}`],
    ['POST', `/admin/billing/payments/${randomUUID()}/refund`, { reason: 'x' }],
    ['GET', '/admin/billing/invoices'],
    ['GET', `/admin/billing/invoices/${randomUUID()}`],
    ['POST', `/admin/billing/invoices/${randomUUID()}/void`, {}],
  ];
  const MUTATIONS = ROUTES.filter(([m]) => m !== 'GET');

  it('regular users get 403 PLATFORM_ROLE_REQUIRED on every admin billing route', async () => {
    const user = await org(['billing.read', 'billing.manage']); // org permissions never grant platform access
    for (const [method, path, body] of ROUTES) {
      const res = await user.call(method, path, body);
      expect([method, path, res.status, res.body.error?.code]).toEqual([method, path, 403, 'PLATFORM_ROLE_REQUIRED']);
    }
  });

  it('platform roles without 2FA get 403 TWO_FACTOR_REQUIRED on every admin billing route (P11-4)', async () => {
    const admin = await org([], 'platform_admin', false);
    for (const [method, path, body] of ROUTES) {
      const res = await admin.call(method, path, body);
      expect([method, path, res.status, res.body.error?.code]).toEqual([method, path, 403, 'TWO_FACTOR_REQUIRED']);
    }
  });

  it('unauthenticated requests are rejected', async () => {
    const res = await fetch(`${base}/admin/billing/payments`);
    expect(res.status).toBe(401);
  });

  it('support (read role) cannot call mutations', async () => {
    const support = await org([], 'platform_support');
    for (const [method, path, body] of MUTATIONS) {
      expect([method, path, (await support.call(method, path, body)).status]).toEqual([method, path, 403]);
    }
    expect((await support.call('GET', '/admin/billing/payments')).status).toBe(200);
  });

  it('payments: cross-tenant list with filters, pagination envelope and detail', async () => {
    const a = await org();
    const b = await org();
    const admin = await org([], 'platform_admin');
    const inv = await invoices.createDraft({ organizationId: a.orgId, planPriceId: await priceId() }, system);
    const mk = (
      organizationId: string,
      status: 'SUCCEEDED' | 'FAILED',
      provider: 'STRIPE' | 'CHAPA',
      invoiceId?: string,
    ) =>
      prisma.payment.create({
        data: {
          organizationId,
          provider,
          status,
          amountMinor: 500n,
          currency: 'USD',
          idempotencyKey: randomUUID(),
          ...(invoiceId ? { invoiceId } : {}),
        },
      });
    const pa = await mk(a.orgId, 'SUCCEEDED', 'STRIPE', inv.id);
    const pb = await mk(b.orgId, 'FAILED', 'CHAPA');

    const all = await admin.call('GET', '/admin/billing/payments?pageSize=100');
    expect(all.status).toBe(200);
    const ids = (all.body.data as unknown as { id: string }[]).map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining([pa.id, pb.id])); // across tenants

    const byOrg = await admin.call('GET', `/admin/billing/payments?organizationId=${a.orgId}`);
    expect((byOrg.body.data as unknown as { id: string }[]).map((p) => p.id)).toEqual([pa.id]);
    const byStatus = await admin.call(
      'GET',
      `/admin/billing/payments?organizationId=${b.orgId}&status=failed&provider=chapa`,
    );
    expect((byStatus.body.data as unknown as { id: string }[]).map((p) => p.id)).toEqual([pb.id]);
    expect(
      (
        (await admin.call('GET', `/admin/billing/payments?organizationId=${b.orgId}&status=succeeded`)).body
          .data as unknown as unknown[]
      ).length,
    ).toBe(0);
    expect(
      (
        (await admin.call('GET', `/admin/billing/payments?invoiceId=${inv.id}`)).body.data as unknown as {
          id: string;
        }[]
      ).map((p) => p.id),
    ).toEqual([pa.id]);

    const paged = await admin.call('GET', `/admin/billing/payments?pageSize=1&page=1`);
    expect((paged.body as unknown as { meta: { pagination: object } }).meta.pagination).toMatchObject({
      type: 'page',
      page: 1,
      pageSize: 1,
    });
    expect((paged.body.data as unknown as unknown[]).length).toBe(1);

    const detail = await admin.call('GET', `/admin/billing/payments/${pa.id}`);
    expect(detail.body.data).toMatchObject({
      id: pa.id,
      organizationId: a.orgId,
      status: 'succeeded',
      provider: 'stripe',
      amountMinor: 500,
    });
    expect((await admin.call('GET', `/admin/billing/payments/${randomUUID()}`)).status).toBe(404);
    expect((await admin.call('GET', '/admin/billing/payments/not-a-uuid')).status).toBe(404);
    for (const q of ['status=bogus', 'provider=paypal', 'organizationId=nope', 'pageSize=0', 'pageSize=101', 'x=1']) {
      expect([q, (await admin.call('GET', `/admin/billing/payments?${q}`)).status]).toEqual([q, 400]);
    }
  });

  it('invoices: cross-tenant list with filters and detail; void is audited', async () => {
    const a = await org();
    const b = await org();
    const admin = await org([], 'platform_admin');
    const price = await priceId();
    const ia = await invoices.createDraft({ organizationId: a.orgId, planPriceId: price }, system);
    await invoices.finalize(a.orgId, ia.id, system, when);
    const ib = await invoices.createDraft({ organizationId: b.orgId, planPriceId: price }, system);

    const ids = (r: { body: { data?: unknown } }) => (r.body.data as { id: string }[]).map((i) => i.id);
    expect(ids(await admin.call('GET', '/admin/billing/invoices?pageSize=100'))).toEqual(
      expect.arrayContaining([ia.id, ib.id]),
    );
    expect(ids(await admin.call('GET', `/admin/billing/invoices?organizationId=${a.orgId}&status=open`))).toEqual([
      ia.id,
    ]);
    expect(ids(await admin.call('GET', `/admin/billing/invoices?organizationId=${b.orgId}&status=draft`))).toEqual([
      ib.id,
    ]);
    expect(ids(await admin.call('GET', `/admin/billing/invoices?organizationId=${b.orgId}&status=open`))).toEqual([]);
    const future = await admin.call(
      'GET',
      `/admin/billing/invoices?organizationId=${a.orgId}&from=2200-01-01T00:00:00Z`,
    );
    expect(ids(future)).toEqual([]);
    const list = await admin.call('GET', `/admin/billing/invoices?organizationId=${a.orgId}`);
    expect((list.body as unknown as { meta: { pagination: object } }).meta.pagination).toMatchObject({
      type: 'page',
      totalItems: 1,
    });
    expect((list.body.data as unknown as { organizationId: string }[])[0]!.organizationId).toBe(a.orgId);

    const detail = await admin.call('GET', `/admin/billing/invoices/${ia.id}`);
    expect(detail.body.data).toMatchObject({ id: ia.id, organizationId: a.orgId, status: 'open' });
    expect((detail.body.data as unknown as { items: unknown[] }).items).toHaveLength(1);
    expect((await admin.call('GET', `/admin/billing/invoices/${randomUUID()}`)).status).toBe(404);
    for (const q of ['status=nope', 'from=yesterday', 'organizationId=x', 'bogus=1']) {
      expect([q, (await admin.call('GET', `/admin/billing/invoices?${q}`)).status]).toEqual([q, 400]);
    }

    expect(
      (await admin.call('POST', `/admin/billing/invoices/${ia.id}/void`, { reason: 'dup', extra: 1 })).status,
    ).toBe(400);
    expect((await admin.call('POST', `/admin/billing/invoices/${ia.id}/void`, { reason: 'dup invoice' })).status).toBe(
      200,
    );
    expect((await admin.call('POST', `/admin/billing/invoices/${ib.id}/void`, {})).status).toBe(409); // draft cannot be voided
    const audits = await prisma.outboxEvent.findMany({
      where: { organizationId: a.orgId, type: 'audit.record_requested' },
    });
    const voided = audits
      .map((e) => e.payload as { actor: { type: string; userId: string }; payload: { action: string } })
      .find((p) => p.payload.action === 'invoice.voided');
    expect(voided?.actor.type).toBe('platform_admin');
  });

  it('subscriptions: list with filters and org name', async () => {
    const a = await org();
    const admin = await org([], 'platform_admin');
    const list = await admin.call('GET', `/admin/billing/subscriptions?organizationId=${a.orgId}`);
    expect(list.status).toBe(200);
    const rows = list.body.data as unknown as { organizationName: string; status: string }[];
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0]!.organizationName).toContain('Org');
    expect((list.body as unknown as { meta: { pagination: object } }).meta.pagination).toMatchObject({ type: 'page' });
    const status = rows[0]!.status;
    expect(
      (
        (await admin.call('GET', `/admin/billing/subscriptions?organizationId=${a.orgId}&status=${status}`)).body
          .data as unknown as unknown[]
      ).length,
    ).toBe(rows.length);
    expect(
      (
        (await admin.call('GET', `/admin/billing/subscriptions?organizationId=${a.orgId}&status=expired`)).body
          .data as unknown as unknown[]
      ).length,
    ).toBe(status === 'expired' ? rows.length : 0);
    expect((await admin.call('GET', '/admin/billing/subscriptions?status=bogus')).status).toBe(400);
  });

  it('plans: create, validate, archive; prices immutable once used; audited', async () => {
    const admin = await org([], 'platform_admin');
    const key = `adm-${randomUUID().slice(0, 8)}`;
    expect((await admin.call('POST', '/admin/billing/plans', { key: 'Bad Key', name: 'x' })).status).toBe(400);
    const created = await admin.call('POST', '/admin/billing/plans', { key, name: 'Admin Temp', isPublic: false });
    expect(created.status).toBe(201);
    const planId = (created.body.data as unknown as { id: string }).id;
    const price = await admin.call('POST', `/admin/billing/plans/${planId}/prices`, {
      currency: 'USD',
      amountMinor: 900,
      interval: 'month',
    });
    expect(price.status).toBe(201);
    expect((await admin.call('PATCH', `/admin/billing/plans/${planId}`, {})).status).toBe(400);
    expect((await admin.call('PATCH', `/admin/billing/plans/${planId}`, { isActive: false })).status).toBe(200);
    const listed = await admin.call('GET', '/admin/billing/plans?includeInactive=true');
    expect((listed.body.data as unknown as { key: string }[]).map((p) => p.key)).toContain(key);
    const audits = await prisma.outboxEvent.findMany({
      where: {
        type: 'audit.record_requested',
        aggregateId: { in: [planId, (price.body.data as unknown as { id: string }).id] },
      },
    });
    expect(audits.length).toBeGreaterThanOrEqual(3); // plan.created, plan_price.created, plan.updated
    await prisma.outboxEvent.deleteMany({ where: { aggregateId: planId } });
    await prisma.planPrice.deleteMany({ where: { planId } });
    await prisma.plan.deleteMany({ where: { id: planId } });
  });
});
