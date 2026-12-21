/**
 * P6-1 — invoices: draft → finalise (gap-free numbering under concurrency), immutability, void, tenant
 * isolation on list/detail, against the dev billing DB with core-api's principal resolution stubbed.
 * Numbers are issued in the year 2099 so the test sequence never touches real ones (cleaned up around the run).
 */
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = { data?: any; error?: { code: string } };

describe('billing web endpoints (P6-9 backend)', () => {
  let listeners: Listeners;
  let base: string;
  let prisma: PrismaService;
  let stub: Server;
  let invoices: InvoicesService;
  let registry: PaymentProviderRegistry;
  const pdfDir = mkdtempSync(join(tmpdir(), 'nx-pdf-'));
  let provisioning: AccountProvisioningService;
  const sessions = new Map<
    string,
    { orgId: string; perms: PermissionKey[]; platformRole?: 'user' | 'platform_admin' }
  >();
  const orgIds: string[] = [];
  const YEAR = 2099;
  const when = new Date(Date.UTC(YEAR, 5, 1));
  const cleanup = async () => {
    await prisma.paymentMethod.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.billingCustomer.deleteMany({ where: { organizationId: { in: orgIds } } });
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
      INVOICE_PDF_DIR: pdfDir,
      CORE_INTERNAL_URL: `http://127.0.0.1:${(stub.address() as AddressInfo).port}`,
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config, silent)] }).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureServiceApp(app, { config: { NODE_ENV: 'test', SWAGGER_ENABLED: 'false' }, logger: silent });
    listeners = await startServiceListeners(app, { host: '127.0.0.1', port: 0, internalPort: 0 });
    base = `http://127.0.0.1:${listeners.publicPort}/api/v1`;
    prisma = app.get<PrismaService>(BILLING_DB);
    invoices = app.get(InvoicesService);
    registry = app.get(PAYMENT_PROVIDER_REGISTRY);
    await cleanup();
    provisioning = app.get(AccountProvisioningService);
  });

  afterAll(async () => {
    await cleanup();
    await prisma.outboxEvent.deleteMany({ where: { organizationId: { in: orgIds } } });
    rmSync(pdfDir, { recursive: true, force: true });
    await listeners?.close();
    stub.closeAllConnections();
    await new Promise((r) => stub.close(r));
  });

  async function org(perms: PermissionKey[] = ['billing.read'], platformRole: 'user' | 'platform_admin' = 'user') {
    const orgId = randomUUID();
    orgIds.push(orgId);
    const token = randomBytes(16).toString('hex');
    sessions.set(token, { orgId, perms, platformRole });
    await provisioning.ensure(orgId, `Org ${orgId.slice(0, 6)}`, { type: 'system' });
    const call = async (
      method: string,
      path: string,
      body?: unknown,
      headers: Record<string, string> = {},
      asOrg = orgId,
    ) => {
      const res = await fetch(`${base}/orgs/${asOrg}/billing${path}`, {
        method,
        headers: {
          cookie: `better-auth.session_token=${token}.sig`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const raw = Buffer.from(await res.arrayBuffer());
      let json: Body = {};
      try {
        json = JSON.parse(raw.toString('utf8')) as Body;
      } catch {
        /* binary body */
      }
      return { status: res.status, headers: res.headers, raw, body: json };
    };
    return { orgId, call };
  }

  const system = { type: 'system' } as const;
  const priceId = async () =>
    (await prisma.planPrice.findFirstOrThrow({ where: { plan: { key: 'starter' }, currency: 'USD', isActive: true } }))
      .id;
  const fake = (k: 'stripe' | 'chapa') => registry.get(k) as unknown as FakePaymentProvider;
  const idem = () => ({ 'idempotency-key': randomUUID() });
  const auditActions = async (orgId: string) =>
    (await prisma.outboxEvent.findMany({ where: { organizationId: orgId, type: 'audit.record_requested' } })).map(
      (e) => (e.payload as { payload: { action: string } }).payload.action,
    );
  const deliver = async (body: Record<string, unknown>) => {
    const raw = JSON.stringify(body);
    const res = await fetch(`${base}/webhooks/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fake-signature': fake('stripe').sign(raw) },
      body: raw,
    });
    return res.status;
  };

  it('invoice PDF: application/pdf with %PDF bytes, attachment named by number, rendered on demand', async () => {
    const a = await org();
    const draft = await invoices.createDraft({ organizationId: a.orgId, planPriceId: await priceId() }, system);
    expect((await a.call('GET', `/invoices/${draft.id}/pdf`)).status).toBe(409); // draft
    const open = await invoices.finalize(a.orgId, draft.id, system, when);
    const res = await a.call('GET', `/invoices/${draft.id}/pdf`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/pdf');
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${open.number}.pdf"`);
    expect(res.raw.subarray(0, 4).toString('latin1')).toBe('%PDF');
    expect((await a.call('GET', `/invoices/${draft.id}/pdf`)).raw.equals(res.raw)).toBe(true); // served from the store
  });

  it('invoice PDF: tenant isolated and needs billing.read', async () => {
    const a = await org();
    const b = await org();
    const inv = await invoices.createDraft({ organizationId: a.orgId, planPriceId: await priceId() }, system);
    await invoices.finalize(a.orgId, inv.id, system, when);
    expect((await b.call('GET', `/invoices/${inv.id}/pdf`)).status).toBe(404);
    expect((await b.call('GET', `/invoices/${inv.id}/pdf`, undefined, {}, a.orgId)).status).not.toBe(200);
    expect((await a.call('GET', '/invoices/not-a-uuid/pdf')).status).toBe(404);
    expect((await (await org([])).call('GET', `/invoices/${inv.id}/pdf`)).status).toBe(403);
  });

  it('billing profile: read, update (audited, taxExempt read-only), permissions, tenant isolation', async () => {
    const a = await org(['billing.read', 'billing.manage']);
    const reader = await org(['billing.read']);
    const initial = await a.call('GET', '/profile');
    expect(initial.status).toBe(200);
    expect(initial.body.data).toMatchObject({ taxExempt: false });

    const put = await a.call('PUT', '/profile', {
      legalName: 'Acme PLC',
      email: 'billing@acme.test',
      city: 'Addis Ababa',
      country: 'ET',
      taxId: 'TIN123',
    });
    expect(put.status).toBe(200);
    expect(put.body.data).toMatchObject({
      legalName: 'Acme PLC',
      email: 'billing@acme.test',
      country: 'ET',
      taxId: 'TIN123',
      taxExempt: false,
    });
    expect((await a.call('GET', '/profile')).body.data.legalName).toBe('Acme PLC');
    const audit = (
      await prisma.outboxEvent.findMany({ where: { organizationId: a.orgId, type: 'audit.record_requested' } })
    ).map((e) => (e.payload as { payload: { action: string; metadata: { fields: string[] } } }).payload);
    const entry = audit.find((p) => p.action === 'billing_profile.updated');
    expect(entry?.metadata.fields).toEqual(expect.arrayContaining(['legalName', 'email', 'taxId']));
    expect(JSON.stringify(entry)).not.toContain('TIN123');

    expect((await a.call('PUT', '/profile', { taxExempt: true })).status).toBe(400);
    expect((await a.call('PUT', '/profile', { country: 'Ethiopia' })).status).toBe(400);
    expect((await reader.call('PUT', '/profile', { legalName: 'X' })).status).toBe(403);
    expect((await (await org([])).call('GET', '/profile')).status).toBe(403);
    expect((await reader.call('GET', '/profile')).body.data.legalName).toBeNull(); // other tenant unaffected
  });

  it('payment methods: setup session (fake), webhook upsert, list, default, remove, isolation, 403s', async () => {
    const a = await org(['billing.read', 'billing.manage']);
    const b = await org(['billing.read', 'billing.manage']);
    const reader = await org(['billing.read']);

    expect((await reader.call('POST', '/payment-methods/setup', { provider: 'stripe' }, idem())).status).toBe(403);
    expect((await a.call('POST', '/payment-methods/setup', { provider: 'stripe' })).status).toBe(400); // Idempotency-Key required
    const chapa = await a.call('POST', '/payment-methods/setup', { provider: 'chapa' }, idem());
    expect(chapa.status).toBe(422);
    expect(chapa.body.error?.code).toBe('BUSINESS_RULE_VIOLATION');

    const setup = await a.call('POST', '/payment-methods/setup', { provider: 'stripe' }, idem());
    expect(setup.status).toBe(200);
    expect(setup.body.data.setupUrl).toMatch(/^https:\/\/fake-pay\.test\/setup\//);
    const customer = await prisma.billingCustomer.findFirstOrThrow({
      where: { organizationId: a.orgId, provider: 'STRIPE' },
    });
    expect(fake('stripe').setups.at(-1)).toMatchObject({
      organizationId: a.orgId,
      providerCustomerId: customer.providerCustomerId,
    });

    const attach = (pmId: string, last4: string, custId = customer.providerCustomerId) => ({
      id: `evt_${randomUUID()}`,
      type: 'payment_method.attached',
      providerCustomerId: custId,
      paymentMethod: { id: pmId, type: 'card', brand: 'visa', last4, expMonth: 12, expYear: 2031 },
    });
    const pm1 = `pm_${randomUUID()}`;
    const pm2 = `pm_${randomUUID()}`;
    expect(await deliver(attach(pm1, '4242'))).toBe(200);
    expect(await deliver(attach(pm2, '1111'))).toBe(200);
    expect(await deliver(attach(`pm_${randomUUID()}`, '0000', 'cus_unknown'))).toBe(200); // ignored

    const list = await a.call('GET', '/payment-methods');
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(2);
    expect(list.body.data[0]).toMatchObject({
      provider: 'stripe',
      type: 'card',
      brand: 'visa',
      last4: '4242',
      expMonth: 12,
      expYear: 2031,
      isDefault: true,
    });
    expect(JSON.stringify(list.body.data)).not.toContain('providerPaymentMethodId');
    expect((await b.call('GET', '/payment-methods')).body.data).toEqual([]);
    expect((await (await org([])).call('GET', '/payment-methods')).status).toBe(403);

    const second = list.body.data.find((m: { last4: string }) => m.last4 === '1111');
    const first = list.body.data.find((m: { last4: string }) => m.last4 === '4242');
    expect((await b.call('POST', `/payment-methods/${second.id}/default`)).status).toBe(404);
    expect((await b.call('DELETE', `/payment-methods/${second.id}`)).status).toBe(404);
    expect((await reader.call('POST', `/payment-methods/${second.id}/default`)).status).toBe(403);
    expect((await reader.call('DELETE', `/payment-methods/${second.id}`)).status).toBe(403);

    const def = await a.call('POST', `/payment-methods/${second.id}/default`);
    expect(def.status).toBe(200);
    expect(def.body.data).toMatchObject({ id: second.id, isDefault: true });
    const afterDefault = (await a.call('GET', '/payment-methods')).body.data as { id: string; isDefault: boolean }[];
    expect(afterDefault.filter((m) => m.isDefault).map((m) => m.id)).toEqual([second.id]);

    expect((await a.call('DELETE', `/payment-methods/${second.id}`)).status).toBe(204);
    expect(fake('stripe').detached).toContain(pm2);
    const afterRemove = (await a.call('GET', '/payment-methods')).body.data as { id: string; isDefault: boolean }[];
    expect(afterRemove).toEqual([expect.objectContaining({ id: first.id, isDefault: true })]);
    expect((await a.call('DELETE', `/payment-methods/${second.id}`)).status).toBe(404);
    expect(await auditActions(a.orgId)).toEqual(
      expect.arrayContaining(['payment_method.added', 'payment_method.default_set', 'payment_method.removed']),
    );

    expect(
      await deliver({ id: `evt_${randomUUID()}`, type: 'payment_method.detached', paymentMethod: { id: pm1 } }),
    ).toBe(200);
    expect((await a.call('GET', '/payment-methods')).body.data).toEqual([]);
  });

  it('payments list: paginated, filterable, tenant isolated, billing.read', async () => {
    const a = await org();
    const b = await org();
    const inv = await invoices.createDraft({ organizationId: a.orgId, planPriceId: await priceId() }, system);
    await invoices.finalize(a.orgId, inv.id, system, when);
    for (let i = 0; i < 3; i++) {
      await prisma.payment.create({
        data: {
          organizationId: a.orgId,
          invoiceId: inv.id,
          provider: 'STRIPE',
          status: i === 0 ? 'FAILED' : 'PENDING',
          amountMinor: 1000n + BigInt(i),
          currency: 'USD',
          idempotencyKey: `${a.orgId}:${randomUUID()}`,
        },
      });
    }
    const page1 = await a.call('GET', '/payments?pageSize=2');
    expect(page1.status).toBe(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.data[0]).toMatchObject({ invoiceId: inv.id, provider: 'stripe', currency: 'USD' });
    expect((await a.call('GET', '/payments?pageSize=2&page=2')).body.data).toHaveLength(1);
    expect((await a.call('GET', '/payments?status=failed')).body.data).toHaveLength(1);
    expect((await a.call('GET', `/payments?invoiceId=${inv.id}`)).body.data).toHaveLength(3);
    const one = page1.body.data[0].id as string;
    expect((await a.call('GET', `/payments/${one}`)).status).toBe(200);
    expect((await b.call('GET', '/payments')).body.data).toEqual([]);
    expect((await b.call('GET', `/payments/${one}`)).status).toBe(404);
    expect((await (await org([])).call('GET', '/payments')).status).toBe(403);
  });
});
