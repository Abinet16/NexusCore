/**
 * P6-2 — payments core with FakePaymentProvider: pay → applyResult idempotency, HTTP Idempotency-Key replay,
 * tenant isolation and permission checks, against the dev billing DB with core-api's principal resolution stubbed.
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
import { PaymentsService } from '../modules/payments/application/payments.service.js';
import { PAYMENT_PROVIDER_REGISTRY } from '../modules/payments/payments.tokens.js';
import type { PaymentProviderRegistry } from '../modules/payments/domain/provider-registry.js';
import type { FakePaymentProvider } from '../modules/payments/infrastructure/providers/fake-payment.provider.js';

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

describe('billing checkout & proration (P6-7)', () => {
  let listeners: Listeners;
  let base: string;
  let prisma: PrismaService;
  let stub: Server;
  let payments: PaymentsService;
  let registry: PaymentProviderRegistry;
  let provisioning: AccountProvisioningService;
  let app: NestExpressApplication;
  const sessions = new Map<string, { orgId: string; perms: PermissionKey[] }>();
  const orgIds: string[] = [];
  const cleanup = async () => {
    await prisma.payment.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.invoice.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.idempotencyKey.deleteMany({ where: { scope: { contains: ':' }, key: { startsWith: 'itest-' } } });
  };

  beforeAll(async () => {
    stub = createServer((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const gauges = /\/usage-gauges$/.test(req.url ?? '');
        if (gauges) {
          res
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ data: { organizationId: 'x', measuredAt: new Date().toISOString(), gauges: {} } }));
          return;
        }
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
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureServiceApp(app, { config: { NODE_ENV: 'test', SWAGGER_ENABLED: 'false' }, logger: silent });
    listeners = await startServiceListeners(app, { host: '127.0.0.1', port: 0, internalPort: 0 });
    base = `http://127.0.0.1:${listeners.publicPort}/api/v1`;
    prisma = app.get<PrismaService>(BILLING_DB);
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

  async function org(perms: PermissionKey[] = ['billing.read', 'billing.manage']) {
    const orgId = randomUUID();
    orgIds.push(orgId);
    const token = randomBytes(16).toString('hex');
    sessions.set(token, { orgId, perms });
    await provisioning.ensure(orgId, `Org ${orgId.slice(0, 6)}`, { type: 'system' });
    const post = async (path: string, body: unknown, key: string | null = `itest-${randomUUID()}`) => {
      const res = await fetch(`${base}/orgs/${orgId}/billing/subscription/${path}`, {
        method: 'POST',
        headers: {
          cookie: `better-auth.session_token=${token}.sig`,
          'content-type': 'application/json',
          ...(key ? { 'idempotency-key': key } : {}),
        },
        body: JSON.stringify(body),
      });
       
      return {
        status: res.status,
        replayed: res.headers.get('idempotent-replayed'),
        body: (await res.json().catch(() => ({}))) as {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          data?: Record<string, any>;
          error?: { code: string; meta?: Record<string, unknown> };
        },
      };
    };
    return { orgId, post };
  }

  const fake = (k: 'stripe' | 'chapa') => registry.get(k) as unknown as FakePaymentProvider;
  const priceOf = async (plan: string, currency = 'USD') =>
    (
      await prisma.planPrice.findFirstOrThrow({
        where: { plan: { key: plan }, currency, isActive: true, interval: 'MONTH' },
      })
    ).id;

  /** Confirms the pending payment of a checkout the way a webhook would (provider-verified result → applyResult). */
  async function settle(orgId: string, paymentId: string) {
    const pay = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const result = await fake('stripe').verifyPayment({ paymentId, providerReference: pay.providerReference! });
    return payments.applyResult(orgId, paymentId, result);
  }
  const live = (orgId: string) =>
    prisma.subscription.findFirstOrThrow({
      where: { organizationId: orgId, status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE', 'SUSPENDED'] } },
      include: { plan: true },
    });

  async function paidOrg(plan = 'starter') {
    const o = await org();
    const res = await o.post('checkout', { planPriceId: await priceOf(plan), provider: 'stripe' });
    expect(res.status).toBe(200);
    await settle(o.orgId, res.body.data!.paymentId);
    return o;
  }

  it('free → paid: checkout creates an open invoice, the plan switches only after payment succeeds', async () => {
    const o = await org();
    const price = await priceOf('starter');
    const res = await o.post('checkout', { planPriceId: price, provider: 'stripe' });
    expect(res.status).toBe(200);
    const data = res.body.data! as { paymentId: string; invoiceId: string; checkoutUrl: string };
    expect(data.checkoutUrl).toContain('fake-pay.test');
    const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: data.invoiceId }, include: { items: true } });
    expect(invoice).toMatchObject({
      status: 'OPEN',
      currency: 'USD',
      metadata: { intent: { kind: 'new_subscription', planPriceId: price } },
    });
    expect(invoice.number).toBeTruthy();
    expect(invoice.items).toHaveLength(1);
    expect((await live(o.orgId)).plan.key).toBe('free'); // not before payment

    const before = (await prisma.billingAccount.findUniqueOrThrow({ where: { organizationId: o.orgId } }))
      .entitlementsVersion;
    expect((await settle(o.orgId, data.paymentId)).changed).toBe(true);
    expect((await settle(o.orgId, data.paymentId)).changed).toBe(false);
    const sub = await live(o.orgId);
    expect(sub).toMatchObject({ status: 'ACTIVE' });
    expect(sub.plan.key).toBe('starter');
    expect(sub.currentPeriodEnd.getTime()).toBeGreaterThan(Date.now() + 27 * 86_400_000);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: data.invoiceId } })).status).toBe('PAID');
    expect(
      (await prisma.billingAccount.findUniqueOrThrow({ where: { organizationId: o.orgId } })).entitlementsVersion,
    ).toBe(before + 1);
    const events = await prisma.outboxEvent.findMany({
      where: { organizationId: o.orgId, type: 'subscription.plan_changed' },
    });
    expect(events).toHaveLength(1);
  });

  it('checkout: Idempotency-Key replays, provider outage voids the invoice, free target needs no payment', async () => {
    const o = await org();
    const body = { planPriceId: await priceOf('starter'), provider: 'stripe' };
    const key = `itest-${randomUUID()}`;
    const a = await o.post('checkout', body, key);
    const b = await o.post('checkout', body, key);
    expect(b).toMatchObject({ status: 200, replayed: 'true' });
    expect(b.body.data).toEqual(a.body.data);
    expect(await prisma.invoice.count({ where: { organizationId: o.orgId } })).toBe(1);
    expect((await o.post('checkout', body, null)).status).toBe(400);

    const o2 = await org();
    fake('stripe').failNextCheckout = true;
    expect((await o2.post('checkout', { planPriceId: await priceOf('starter'), provider: 'stripe' })).status).toBe(502);
    expect(await prisma.invoice.findMany({ where: { organizationId: o2.orgId } })).toMatchObject([{ status: 'VOID' }]);

    expect(
      (await o2.post('checkout', { planPriceId: await priceOf('free'), provider: 'stripe' })).body.error?.meta?.rule,
    ).toBe('same_plan');
    // a free target needs no payment: answered with the subscription (downgrade scheduled for the period end)
    const paid = await paidOrg('starter');
    const free = await paid.post('checkout', { planPriceId: await priceOf('free'), provider: 'stripe' });
    expect(free.status).toBe(200);
    expect(free.body.data?.subscription.plan.key).toBe('starter');
    expect(free.body.data?.subscription.scheduledChange.planKey).toBe('free');
  });

  it('upgrade mid-period: negative PRORATION credit + remaining-time charge, plan switches after payment', async () => {
    const o = await paidOrg('starter');
    const sub0 = await live(o.orgId);
    const now = Date.now();
    const periodEnd = new Date(now + 20 * 86_400_000);
    await prisma.subscription.update({
      where: { id: sub0.id },
      data: { currentPeriodStart: new Date(now - 10 * 86_400_000), currentPeriodEnd: periodEnd },
    });
    const res = await o.post('change-plan', { planPriceId: await priceOf('business'), provider: 'stripe' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ effective: 'immediate', subscription: { plan: { key: 'starter' } } });
    const { checkout, invoice } = res.body.data! as {
      checkout: { paymentId: string; invoiceId: string };
      invoice: { totalMinor: number };
    };
    const inv = await prisma.invoice.findUniqueOrThrow({
      where: { id: checkout.invoiceId },
      include: { items: { orderBy: { amountMinor: 'asc' } } },
    });
    expect(inv.items.map((i) => [i.type, Number(i.amountMinor)])).toEqual([
      ['PRORATION', -1267], // round(1900 × 20/30)
      ['PRORATION', 5267], // round(7900 × 20/30)
    ]);
    expect(Number(inv.subtotalMinor)).toBe(4000);
    expect(inv.totalMinor).toBe(inv.subtotalMinor - inv.discountMinor + inv.taxMinor);
    expect(invoice.totalMinor).toBe(Number(inv.totalMinor));
    expect((await live(o.orgId)).plan.key).toBe('starter'); // not before payment

    await settle(o.orgId, checkout.paymentId);
    const after = await live(o.orgId);
    expect(after.plan.key).toBe('business');
    expect(after.currentPeriodEnd.getTime()).toBe(periodEnd.getTime()); // period kept
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe('PAID');
  });

  it('downgrade is scheduled to the period end without an invoice', async () => {
    const o = await paidOrg('business');
    const invoicesBefore = await prisma.invoice.count({ where: { organizationId: o.orgId } });
    const res = await o.post('change-plan', { planPriceId: await priceOf('starter') });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ effective: 'period_end', invoice: null, checkout: null, checkoutUrl: null });
    const sub = await live(o.orgId);
    expect(sub.plan.key).toBe('business');
    expect(sub.scheduledPlanPriceId).toBe(await priceOf('starter'));
    expect(sub.scheduledChangeAt?.getTime()).toBe(sub.currentPeriodEnd.getTime());
    expect(await prisma.invoice.count({ where: { organizationId: o.orgId } })).toBe(invoicesBefore);
  });

  it('paying a renewal invoice reactivates a past_due subscription', async () => {
    const o = await paidOrg('starter');
    const sub = await live(o.orgId);
    await prisma.subscription.update({ where: { id: sub.id }, data: { status: 'PAST_DUE', pastDueAt: new Date() } });
    const draft = await app
      .get(InvoicesService)
      .createDraft(
        { organizationId: o.orgId, planPriceId: sub.planPriceId, subscriptionId: sub.id },
        { type: 'system' },
      );
    const inv = await app.get(InvoicesService).finalize(o.orgId, draft.id, { type: 'system' });
    const co = await payments.pay(
      o.orgId,
      inv.id,
      { provider: 'stripe' },
      { actor: { type: 'system' }, userEmail: 'u@example.test' },
    );
    await settle(o.orgId, co.paymentId);
    expect(await live(o.orgId)).toMatchObject({ status: 'ACTIVE', pastDueAt: null });
  });

  it('rejects: same plan, checkout on a paid subscription, and read-only members (403)', async () => {
    const o = await paidOrg('starter');
    const same = await o.post('change-plan', { planPriceId: await priceOf('starter') });
    expect(same.body.error?.meta?.rule).toBe('same_plan');
    const co = await o.post('checkout', { planPriceId: await priceOf('business'), provider: 'stripe' });
    expect(co.status).toBe(422);
    expect(co.body.error?.meta?.rule).toBe('checkout_not_applicable');

    const reader = await org(['billing.read']);
    const before = await prisma.invoice.count({ where: { organizationId: reader.orgId } });
    expect((await reader.post('checkout', { planPriceId: await priceOf('starter'), provider: 'stripe' })).status).toBe(
      403,
    );
    expect((await reader.post('change-plan', { planPriceId: await priceOf('starter') })).status).toBe(403);
    expect(await prisma.invoice.count({ where: { organizationId: reader.orgId } })).toBe(before);
  });
});
