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

type Body = { data?: { id: string }[] & Record<string, unknown>; error?: { code: string } };

describe('billing payments (P6-2)', () => {
  let listeners: Listeners;
  let base: string;
  let prisma: PrismaService;
  let stub: Server;
  let invoices: InvoicesService;
  let payments: PaymentsService;
  let registry: PaymentProviderRegistry;
  let provisioning: AccountProvisioningService;
  const sessions = new Map<string, { orgId: string; perms: PermissionKey[] }>();
  const orgIds: string[] = [];
  const YEAR = 2099;
  const when = new Date(Date.UTC(YEAR, 5, 1));
  const cleanup = async () => {
    await prisma.payment.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.invoice.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.invoice.deleteMany({ where: { number: { startsWith: `INV-${YEAR}-` } } });
    await prisma.invoiceNumberSequence.deleteMany({ where: { id: `INV-${YEAR}` } });
    await prisma.idempotencyKey.deleteMany({ where: { scope: { contains: ':' }, key: { startsWith: 'itest-' } } });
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

  async function org(perms: PermissionKey[] = ['billing.read', 'billing.manage']) {
    const orgId = randomUUID();
    orgIds.push(orgId);
    const token = randomBytes(16).toString('hex');
    sessions.set(token, { orgId, perms });
    await provisioning.ensure(orgId, `Org ${orgId.slice(0, 6)}`, { type: 'system' });
    const post = async (invoiceId: string, key: string | null, body: unknown = {}, asOrg = orgId) => {
      const res = await fetch(`${base}/orgs/${asOrg}/billing/invoices/${invoiceId}/pay`, {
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
        body: (await res.json().catch(() => ({}))) as Body,
      };
    };
    return { orgId, post };
  }

  const system = { type: 'system' } as const;
  const fake = (k: 'stripe' | 'chapa') => registry.get(k) as unknown as FakePaymentProvider;
  async function openInvoice(orgId: string) {
    const price = await prisma.planPrice.findFirstOrThrow({
      where: { plan: { key: 'starter' }, currency: 'USD', isActive: true },
    });
    const d = await invoices.createDraft({ organizationId: orgId, planPriceId: price.id }, system);
    return invoices.finalize(orgId, d.id, system, when);
  }
  const keyOf = () => `itest-${randomUUID()}`;

  it('pay → succeed marks the invoice paid once, even if applyResult runs twice', async () => {
    const { orgId, post } = await org();
    const inv = await openInvoice(orgId);
    const res = await post(inv.id, keyOf());
    expect(res.status).toBe(200);
    const data = res.body.data as unknown as { paymentId: string; invoiceId: string; checkoutUrl: string };
    expect(data).toMatchObject({ invoiceId: inv.id, checkoutUrl: expect.stringContaining('fake-pay.test') });
    const pay = await prisma.payment.findUniqueOrThrow({ where: { id: data.paymentId } });
    expect(pay).toMatchObject({ status: 'PENDING', provider: 'STRIPE', currency: inv.currency });
    expect(Number(pay.amountMinor)).toBe(inv.amountDueMinor); // from the invoice

    const result = await fake('stripe').verifyPayment({ paymentId: pay.id, providerReference: pay.providerReference! });
    const first = await payments.applyResult(orgId, pay.id, result);
    const [second, third] = await Promise.all([
      payments.applyResult(orgId, pay.id, result),
      payments.applyResult(orgId, pay.id, result),
    ]);
    expect(first.changed).toBe(true);
    expect([second.changed, third.changed]).toEqual([false, false]);

    const after = await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(after).toMatchObject({ status: 'PAID' });
    expect(Number(after.amountPaidMinor)).toBe(inv.totalMinor);
    expect(Number(after.amountDueMinor)).toBe(0);
    const events = await prisma.outboxEvent.findMany({ where: { organizationId: orgId } });
    const count = (t: string) => events.filter((e) => e.type === t).length;
    expect(count('payment.succeeded')).toBe(1);
    expect(count('invoice.paid')).toBe(1);

    // a paid invoice cannot be paid again
    expect((await post(inv.id, keyOf())).status).toBe(409);
  });

  it('amount mismatch fails the attempt and leaves the invoice open', async () => {
    const { orgId, post } = await org();
    const inv = await openInvoice(orgId);
    const data = (await post(inv.id, keyOf())).body.data as unknown as { paymentId: string };
    const pay = await prisma.payment.findUniqueOrThrow({ where: { id: data.paymentId } });
    const out = await payments.applyResult(orgId, pay.id, {
      providerReference: pay.providerReference!,
      status: 'succeeded',
      amount: { amountMinor: 1, currency: pay.currency },
      raw: {},
    });
    expect(out.payment).toMatchObject({ status: 'FAILED', failureCode: 'amount_mismatch' });
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe('OPEN');
  });

  it('provider outage marks the attempt failed and answers 502', async () => {
    const { orgId, post } = await org();
    const inv = await openInvoice(orgId);
    fake('stripe').failNextCheckout = true;
    const res = await post(inv.id, keyOf());
    expect(res.status).toBe(502);
    expect(await prisma.payment.findMany({ where: { invoiceId: inv.id } })).toMatchObject([
      { status: 'FAILED', failureCode: 'provider_error' },
    ]);
  });

  it('Idempotency-Key: replay returns the stored response, a different body conflicts, key is required', async () => {
    const { orgId, post } = await org();
    const inv = await openInvoice(orgId);
    const key = keyOf();
    const a = await post(inv.id, key, { provider: 'stripe' });
    const b = await post(inv.id, key, { provider: 'stripe' });
    expect(a.status).toBe(200);
    expect(b).toMatchObject({ status: 200, replayed: 'true' });
    expect(b.body.data).toEqual(a.body.data);
    expect(await prisma.payment.count({ where: { invoiceId: inv.id } })).toBe(1);
    const c = await post(inv.id, key, { provider: 'chapa' });
    expect(c.status).toBe(409);
    expect(c.body.error?.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await post(inv.id, null)).status).toBe(400);
  });

  it('is tenant-isolated and needs billing.manage', async () => {
    const a = await org();
    const b = await org();
    const inv = await openInvoice(a.orgId);
    expect((await b.post(inv.id, keyOf())).status).toBe(404); // other tenant's invoice
    expect((await b.post(inv.id, keyOf(), {}, a.orgId)).status).not.toBe(200); // path org ≠ session org
    expect((await b.post('not-a-uuid', keyOf())).status).toBe(404);
    const reader = await org(['billing.read']);
    const own = await openInvoice(reader.orgId);
    expect((await reader.post(own.id, keyOf())).status).toBe(403);
    expect(await prisma.payment.count({ where: { organizationId: { in: [a.orgId, b.orgId, reader.orgId] } } })).toBe(0);
  });

  it('rejects a provider that does not support the invoice currency', async () => {
    const { orgId, post } = await org();
    const inv = await openInvoice(orgId);
    expect((await post(inv.id, keyOf(), { provider: 'chapa' })).status).toBe(422);
  });
});
