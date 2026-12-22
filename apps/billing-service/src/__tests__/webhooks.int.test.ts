/**
 * P6-3 — webhook ingestion, processing and admin replay against the dev billing DB (core-api principal stubbed).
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
import { PaymentsService } from '../modules/payments/application/payments.service.js';
import { PAYMENT_PROVIDER_REGISTRY } from '../modules/payments/payments.tokens.js';
import type { PaymentProviderRegistry } from '../modules/payments/domain/provider-registry.js';
import type { FakePaymentProvider } from '../modules/payments/infrastructure/providers/fake-payment.provider.js';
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

describe('billing webhooks (P6-3)', () => {
  let listeners: Listeners;
  let base: string;
  let prisma: PrismaService;
  let stub: Server;
  let invoices: InvoicesService;
  let payments: PaymentsService;
  let registry: PaymentProviderRegistry;
  let provisioning: AccountProvisioningService;
  const sessions = new Map<string, { orgId: string; perms: PermissionKey[]; role: 'user' | 'platform_admin' }>();
  const orgIds: string[] = [];
  const YEAR = 2099;
  const when = new Date(Date.UTC(YEAR, 5, 1));
  const cleanup = async () => {
    await prisma.refund.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.payment.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.invoice.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.invoice.deleteMany({ where: { number: { startsWith: `INV-${YEAR}-` } } });
    await prisma.invoiceNumberSequence.deleteMany({ where: { id: `INV-${YEAR}` } });
    await prisma.webhookEvent.deleteMany({ where: { providerEventId: { startsWith: 'itest-' } } });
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
                platformRole: s.role,
                twoFactorEnabled: true,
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
    payments = app.get(PaymentsService);
    registry = app.get(PAYMENT_PROVIDER_REGISTRY);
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

  const system = { type: 'system' } as const;
  const fake = (k: 'stripe' | 'chapa') => registry.get(k) as unknown as FakePaymentProvider;
  async function newOrg() {
    const orgId = randomUUID();
    orgIds.push(orgId);
    await provisioning.ensure(orgId, `Org ${orgId.slice(0, 6)}`, system);
    return orgId;
  }
  function login(role: 'user' | 'platform_admin') {
    const token = randomBytes(16).toString('hex');
    sessions.set(token, { orgId: randomUUID(), perms: [], role });
    return { cookie: `better-auth.session_token=${token}.sig` };
  }
  async function pendingPayment() {
    const orgId = await newOrg();
    const price = await prisma.planPrice.findFirstOrThrow({
      where: { plan: { key: 'starter' }, currency: 'USD', isActive: true },
    });
    const d = await invoices.createDraft({ organizationId: orgId, planPriceId: price.id }, system);
    const inv = await invoices.finalize(orgId, d.id, system, when);
    const out = await payments.pay(orgId, inv.id, {}, { actor: system, userEmail: 'u@example.test' });
    const pay = await prisma.payment.findUniqueOrThrow({ where: { id: out.paymentId } });
    return { orgId, inv, pay };
  }
  const evId = () => `itest-${randomUUID()}`;
  async function deliver(provider: string, payload: Record<string, unknown>, opts: { sig?: string } = {}) {
    const raw = JSON.stringify(payload);
    const res = await fetch(`${base}/webhooks/${provider}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fake-signature': opts.sig ?? fake('stripe').sign(raw) },
      body: raw,
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  }
  const admin = (path: string, cookie: string, method = 'GET') =>
    fetch(`${base}/admin/billing/webhook-events${path}`, { method, headers: { cookie } });

  it('valid signed webhook marks the payment succeeded and the invoice paid', async () => {
    const { pay, inv } = await pendingPayment();
    const id = evId();
    const res = await deliver('stripe', { id, type: 'payment.succeeded', providerReference: pay.providerReference });
    expect(res).toMatchObject({ status: 200, body: { received: true } });
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: pay.id } })).toMatchObject({ status: 'SUCCEEDED' });
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).toMatchObject({ status: 'PAID' });
    expect(await prisma.webhookEvent.findFirstOrThrow({ where: { providerEventId: id } })).toMatchObject({
      status: 'PROCESSED',
      attempts: 1,
      paymentId: pay.id,
      signatureValid: true,
    });
  });

  it('duplicate deliveries (sequential and concurrent) are processed once', async () => {
    const { pay, orgId } = await pendingPayment();
    const id = evId();
    const payload = { id, type: 'payment.succeeded', providerReference: pay.providerReference };
    const results = await Promise.all([
      deliver('stripe', payload),
      deliver('stripe', payload),
      deliver('stripe', payload),
    ]);
    expect((await deliver('stripe', payload)).status).toBe(200);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await prisma.webhookEvent.count({ where: { providerEventId: id } })).toBe(1);
    expect(await prisma.webhookEvent.findFirstOrThrow({ where: { providerEventId: id } })).toMatchObject({
      status: 'PROCESSED',
      attempts: 1,
    });
    const events = await prisma.outboxEvent.findMany({ where: { organizationId: orgId } });
    expect(events.filter((e) => e.type === 'payment.succeeded')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'invoice.paid')).toHaveLength(1);
  });

  it('rejects a bad signature with 400 and stores nothing', async () => {
    const id = evId();
    const res = await deliver('stripe', { id, type: 'payment.succeeded', providerReference: 'x' }, { sig: 'deadbeef' });
    expect(res.status).toBe(400);
    expect(await prisma.webhookEvent.count({ where: { providerEventId: id } })).toBe(0);
  });

  it('unknown provider is 404; unknown payment reference is stored as ignored', async () => {
    expect((await deliver('nope', { id: evId(), type: 'payment.succeeded' })).status).toBe(404);
    const id = evId();
    expect((await deliver('stripe', { id, type: 'payment.succeeded', providerReference: 'fake_unknown' })).status).toBe(
      200,
    );
    expect(await prisma.webhookEvent.findFirstOrThrow({ where: { providerEventId: id } })).toMatchObject({
      status: 'IGNORED',
    });
  });

  it('a failed event is listed for platform admins and can be retried; non-admins get 403', async () => {
    const { pay, inv } = await pendingPayment();
    const id = evId();
    fake('stripe').failNextVerify = true;
    expect(
      (await deliver('stripe', { id, type: 'payment.succeeded', providerReference: pay.providerReference })).status,
    ).toBe(200);
    const failed = await prisma.webhookEvent.findFirstOrThrow({ where: { providerEventId: id } });
    expect(failed).toMatchObject({
      status: 'FAILED',
      attempts: 1,
      lastError: expect.stringContaining('verify outage'),
    });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: pay.id } })).status).toBe('PENDING');

    const adm = login('platform_admin');
    const listRes = await admin('?limit=100', adm.cookie);
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as {
      data: { id: string; status: string }[];
      meta: { pagination: { type: string } };
    };
    expect(list.meta.pagination.type).toBe('cursor');
    expect(list.data.find((e) => e.id === failed.id)).toMatchObject({ status: 'failed', attempts: 1 });

    const user = login('user');
    expect((await admin('', user.cookie)).status).toBe(403);
    expect((await admin(`/${failed.id}/retry`, user.cookie, 'POST')).status).toBe(403);
    expect((await prisma.webhookEvent.findUniqueOrThrow({ where: { id: failed.id } })).status).toBe('FAILED');

    const retry = await admin(`/${failed.id}/retry`, adm.cookie, 'POST');
    expect(retry.status).toBe(200);
    expect(((await retry.json()) as { data: object }).data).toMatchObject({ status: 'processed', attempts: 2 });
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).toMatchObject({ status: 'PAID' });
    expect((await admin(`/${failed.id}/retry`, adm.cookie, 'POST')).status).toBe(409); // no longer failed
    expect((await admin('/not-a-uuid/retry', adm.cookie, 'POST')).status).toBe(404);
  });
  it('maps a reference-less payment_intent event via paymentId, only when the organization matches', async () => {
    const a = await pendingPayment();
    const b = await pendingPayment();
    const spoof = evId();
    await deliver('stripe', { id: spoof, type: 'payment.succeeded', paymentId: a.pay.id, organizationId: b.orgId });
    expect(await prisma.webhookEvent.findFirstOrThrow({ where: { providerEventId: spoof } })).toMatchObject({
      status: 'IGNORED',
    });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: a.pay.id } })).status).toBe('PENDING');
    const id = evId();
    await deliver('stripe', { id, type: 'payment.succeeded', paymentId: a.pay.id, organizationId: a.orgId });
    expect(await prisma.webhookEvent.findFirstOrThrow({ where: { providerEventId: id } })).toMatchObject({
      status: 'PROCESSED',
      paymentId: a.pay.id,
    });
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: a.pay.id } })).toMatchObject({ status: 'SUCCEEDED' });
  });

  it('admin refund: partial then remaining, bounded, idempotent, audited, platform_admin only', async () => {
    const { pay, orgId } = await pendingPayment();
    await deliver('stripe', { id: evId(), type: 'payment.succeeded', providerReference: pay.providerReference });
    const total = Number(pay.amountMinor);
    const adm = login('platform_admin');
    const post = (id: string, body: unknown, cookie: string, key: string | null = randomUUID()) =>
      fetch(`${base}/admin/billing/payments/${id}/refund`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
        body: JSON.stringify(body),
      });
    expect((await post(pay.id, { reason: 'x' }, login('user').cookie)).status).toBe(403);
    expect((await post(pay.id, { reason: 'x' }, adm.cookie, null)).status).toBe(400);
    expect((await post(randomUUID(), { reason: 'x' }, adm.cookie)).status).toBe(404);

    const key = randomUUID();
    const first = await post(pay.id, { amountMinor: 100, reason: 'goodwill' }, adm.cookie, key);
    expect(first.status).toBe(200);
    expect(((await first.json()) as { data: object }).data).toMatchObject({
      amountMinor: 100,
      status: 'succeeded',
      paymentId: pay.id,
    });
    expect(
      (await post(pay.id, { amountMinor: 100, reason: 'goodwill' }, adm.cookie, key)).headers.get(
        'idempotent-replayed',
      ),
    ).toBe('true');
    expect(fake('stripe').refunds.filter((r) => r.paymentId === pay.id)).toHaveLength(1);
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: pay.id } })).toMatchObject({
      status: 'PARTIALLY_REFUNDED',
      amountRefundedMinor: 100n,
    });

    expect((await post(pay.id, { amountMinor: total, reason: 'too much' }, adm.cookie)).status).toBe(422);
    const rest = await post(pay.id, { reason: 'rest' }, adm.cookie);
    expect(((await rest.json()) as { data: object }).data).toMatchObject({
      amountMinor: total - 100,
      status: 'succeeded',
    });
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: pay.id } })).toMatchObject({
      status: 'REFUNDED',
      amountRefundedMinor: BigInt(total),
    });
    expect((await post(pay.id, { reason: 'again' }, adm.cookie)).status).toBe(409);

    const events = await prisma.outboxEvent.findMany({ where: { organizationId: orgId, type: 'payment.refunded' } });
    expect(events).toHaveLength(2);
    expect(await prisma.refund.count({ where: { paymentId: pay.id, status: 'SUCCEEDED' } })).toBe(2);
  });
});
