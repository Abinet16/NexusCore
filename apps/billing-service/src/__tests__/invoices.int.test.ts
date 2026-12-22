/**
 * P6-1 — invoices: draft → finalise (gap-free numbering under concurrency), immutability, void, tenant
 * isolation on list/detail, against the dev billing DB with core-api's principal resolution stubbed.
 * Numbers are issued in the year 2099 so the test sequence never touches real ones (cleaned up around the run).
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

type Body = { data?: { id: string }[] & Record<string, unknown>; error?: { code: string } };

describe('billing invoices (P6-1)', () => {
  let listeners: Listeners;
  let base: string;
  let prisma: PrismaService;
  let stub: Server;
  let invoices: InvoicesService;
  let provisioning: AccountProvisioningService;
  const sessions = new Map<
    string,
    { orgId: string; perms: PermissionKey[]; platformRole?: 'user' | 'platform_admin' }
  >();
  const orgIds: string[] = [];
  const YEAR = 2099;
  const when = new Date(Date.UTC(YEAR, 5, 1));
  const cleanup = async () => {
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

  async function org(perms: PermissionKey[] = ['billing.read'], platformRole: 'user' | 'platform_admin' = 'user') {
    const orgId = randomUUID();
    orgIds.push(orgId);
    const token = randomBytes(16).toString('hex');
    sessions.set(token, { orgId, perms, platformRole });
    await provisioning.ensure(orgId, `Org ${orgId.slice(0, 6)}`, { type: 'system' });
    const get = async (path: string, asOrg = orgId) => {
      const res = await fetch(`${base}/orgs/${asOrg}/billing/invoices${path}`, {
        headers: { cookie: `better-auth.session_token=${token}.sig` },
      });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as Body };
    };
    const post = async (path: string, body?: unknown) => {
      const res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { cookie: `better-auth.session_token=${token}.sig`, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as Body };
    };
    return { orgId, get, post };
  }

  const system = { type: 'system' } as const;
  const priceId = async () =>
    (await prisma.planPrice.findFirstOrThrow({ where: { plan: { key: 'starter' }, currency: 'USD', isActive: true } }))
      .id;

  it('draft → finalise: number, totals, outbox + audit; immutable afterwards', async () => {
    const { orgId, get } = await org();
    const price = await priceId();
    const draft = await invoices.createDraft({ organizationId: orgId, planPriceId: price }, system);
    expect(draft).toMatchObject({ status: 'draft', number: null, taxMinor: 0, taxRateBps: 0 });
    expect(draft.items).toHaveLength(1);
    expect(draft.totalMinor).toBe(draft.items[0]!.amountMinor);

    const open = await invoices.finalize(orgId, draft.id, system, when);
    expect(open).toMatchObject({
      status: 'open',
      number: expect.stringMatching(/^INV-2099-\d{6}$/),
      amountDueMinor: draft.totalMinor,
    });
    expect(open.issuedAt).toBe(when.toISOString());
    expect(open.billingDetails).not.toBeNull();

    const events = await prisma.outboxEvent.findMany({ where: { organizationId: orgId, aggregateId: draft.id } });
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['invoice.finalized', 'audit.record_requested']));

    // immutable: re-finalise is a conflict, number and amounts unchanged
    await expect(invoices.finalize(orgId, draft.id, system, when)).rejects.toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
    });
    const again = await get(`/${draft.id}`);
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ number: open.number, totalMinor: open.totalMinor, status: 'open' });
  });

  it('numbers are sequential and gap-free under concurrent finalise', async () => {
    const { orgId } = await org();
    const price = await priceId();
    const drafts = await Promise.all(
      Array.from({ length: 8 }, () => invoices.createDraft({ organizationId: orgId, planPriceId: price }, system)),
    );
    const results = await Promise.all(drafts.map((d) => invoices.finalize(orgId, d.id, system, when)));
    const seq = results.map((r) => Number(r.number!.slice(-6))).sort((a, b) => a - b);
    expect(new Set(seq).size).toBe(8);
    expect(seq[7]! - seq[0]!).toBe(7); // contiguous

    // a failed finalise must not burn a number
    const failing = await invoices.createDraft({ organizationId: orgId, planPriceId: price }, system);
    await invoices.finalize(orgId, failing.id, system, when);
    const before = (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { id: `INV-${YEAR}` } })).lastValue;
    await expect(invoices.finalize(orgId, failing.id, system, when)).rejects.toBeDefined();
    expect((await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { id: `INV-${YEAR}` } })).lastValue).toBe(
      before,
    );
  });

  it('void: only open, unpaid; audited', async () => {
    const { orgId } = await org();
    const draft = await invoices.createDraft({ organizationId: orgId, planPriceId: await priceId() }, system);
    await expect(invoices.void(orgId, draft.id, system)).rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });
    await invoices.finalize(orgId, draft.id, system, when);
    expect(await invoices.void(orgId, draft.id, system)).toMatchObject({ status: 'void' });
    await expect(invoices.void(orgId, draft.id, system)).rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });
    const audits = await prisma.outboxEvent.findMany({
      where: { organizationId: orgId, type: 'audit.record_requested' },
    });
    expect(JSON.stringify(audits.map((a) => a.payload))).toContain('invoice.voided');
  });

  it('list/detail are tenant-isolated and need billing.read', async () => {
    const a = await org();
    const b = await org();
    const price = await priceId();
    const inv = await invoices.createDraft({ organizationId: a.orgId, planPriceId: price }, system);
    await invoices.finalize(a.orgId, inv.id, system, when);

    const listA = await a.get('?status=open');
    expect(listA.status).toBe(200);
    expect(listA.body.data!.map((i) => i.id)).toEqual([inv.id]);
    expect((await b.get('')).body.data).toEqual([]);
    expect((await b.get(`/${inv.id}`)).status).toBe(404);
    expect((await a.get('/not-a-uuid')).status).toBe(404);
    // path org differs from the session's org → rejected by the tenant guard
    expect((await b.get(`/${inv.id}`, a.orgId)).status).not.toBe(200);

    const denied = await org([]);
    expect((await denied.get('')).status).toBe(403);
  });

  it('admin void: platform_admin only; double void rejected; org detail shows void', async () => {
    const owner = await org();
    const admin = await org([], 'platform_admin');
    const inv = await invoices.createDraft({ organizationId: owner.orgId, planPriceId: await priceId() }, system);
    await invoices.finalize(owner.orgId, inv.id, system, when);
    const path = `/admin/billing/invoices/${inv.id}/void`;

    expect((await owner.post(path, {})).status).toBe(403);
    expect((await admin.post(`/admin/billing/invoices/${randomUUID()}/void`, {})).status).toBe(404);
    const ok = await admin.post(path, { reason: 'issued in error' });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ id: inv.id, status: 'void' });
    const again = await admin.post(path, {});
    expect(again.status).toBe(409);
    expect(again.body.error?.code).toBe('INVALID_STATE_TRANSITION');
    expect((await owner.get(`/${inv.id}`)).body.data).toMatchObject({ status: 'void' });
    const audits = await prisma.outboxEvent.findMany({
      where: { organizationId: owner.orgId, type: 'audit.record_requested' },
    });
    expect(JSON.stringify(audits.map((a) => a.payload))).toContain('issued in error');
  });
});
