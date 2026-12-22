/**
 * P5-0…P5-3, P5-6, P5-8 — billing-service against the dev billing DB (migrated + seeded) and Redis, with
 * core-api's internal API played by a stub (principal resolution, org summary, usage gauges).
 * Covers: provisioning / ensure idempotency, internal entitlements API (signed, fallback for unknown orgs),
 * `ent:ver` publication, trial start (once), plan change without payment (free → paid starts a checkout, P6-7),
 * cancel at period end / resume / immediate cancel, lifecycle scans (trial expiry, grace → suspended →
 * expired, cancel at period end, free renewal), suspended → snapshot readOnly, platform-admin routes
 * (role required, overrides bump the version), and core down → user API 503 while lifecycle jobs continue.
 */
import { createPrivateKey, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  type EntitlementSnapshotResponse,
  type PermissionKey,
  REDIS_KEYS,
  type ResolvePrincipalResponse,
} from '@nexuscore/contracts';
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
import { SubscriptionLifecycleService } from '../modules/subscriptions/application/subscription-lifecycle.service.js';

const silent = createLogger({ service: 'billing-service', destination: new Writable({ write: (_c, _e, cb) => cb() }) });
const key = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    kid: keyIdFor(privateKey),
  };
};
const billingKey = key();
const coreKey = key();
const DAY = 86_400_000;

type Body = {
  data?: Record<string, unknown> & { status?: string };
  error?: { code: string; meta?: Record<string, unknown> };
};

describe('billing-service subscriptions, entitlements and lifecycle (Phase 5)', () => {
  let listeners: Listeners;
  let base: string;
  let internal: string;
  let redis: Redis;
  let prisma: PrismaService;
  let stub: Server;
  let coreUp = true;
  let lifecycle: SubscriptionLifecycleService;
  let provisioning: AccountProvisioningService;
  let coreSigner: ServiceTokenSigner;
  const sessions = new Map<
    string,
    { userId: string; orgId: string; platformRole: 'user' | 'platform_admin'; grants: PermissionKey[] }
  >();
  const orgIds: string[] = [];

  beforeAll(async () => {
    stub = createServer((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        if (!coreUp) {
          res.writeHead(503).end();
          return;
        }
        const json = (data: unknown) =>
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data }));
        if (req.url === '/internal/v1/authz/resolve') {
          const body = JSON.parse(raw) as { cookieHeader: string; organizationId?: string };
          const token = /session_token=([^.;]+)/.exec(body.cookieHeader)?.[1] ?? '';
          const s = sessions.get(token);
          if (!s) return json({ authenticated: false });
          const answer: ResolvePrincipalResponse = {
            authenticated: true,
            user: {
              id: s.userId,
              email: 'b@example.test',
              name: 'B',
              emailVerified: true,
              platformRole: s.platformRole,
              twoFactorEnabled: true,
            },
            sessionTokenHash: hashSessionToken(token),
            userVersion: 0,
            ...(body.organizationId === undefined
              ? {}
              : {
                  organization:
                    body.organizationId === s.orgId
                      ? {
                          id: s.orgId,
                          status: 'active',
                          authzVersion: 1,
                          membership: { id: randomUUID(), status: 'active', roleKeys: ['owner'], isOwner: true },
                          permissions: {
                            orgGrants: s.grants,
                            orgDenies: [],
                            scopedGrants: [],
                            scopedDenies: [],
                            nextExpiry: null,
                          },
                        }
                      : null,
                }),
          };
          return json(answer);
        }
        const gauges = /^\/internal\/v1\/organizations\/([0-9a-f-]{36})\/usage-gauges$/.exec(req.url ?? '');
        if (gauges)
          return json({
            organizationId: gauges[1],
            measuredAt: new Date().toISOString(),
            gauges: { 'limit.members': 5, 'limit.installed_modules': 0 },
          });
        const summary = /^\/internal\/v1\/organizations\/([0-9a-f-]{36})$/.exec(req.url ?? '');
        if (summary)
          return json({
            id: summary[1],
            name: 'Lazy Org',
            slug: 'lazy',
            status: 'active',
            createdAt: new Date().toISOString(),
          });
        res.writeHead(404).end();
        return;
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
    redis = app.get<Redis>(REDIS_CLIENT);
    prisma = app.get<PrismaService>(BILLING_DB);
    lifecycle = app.get(SubscriptionLifecycleService);
    provisioning = app.get(AccountProvisioningService);
    coreSigner = new ServiceTokenSigner('core-api', createPrivateKey(coreKey.privatePem));
  });

  afterAll(async () => {
    await prisma.outboxEvent.deleteMany({ where: { organizationId: { in: orgIds } } });
    await listeners?.close();
    stub.closeAllConnections();
    await new Promise((r) => stub.close(r));
  });

  /** Provisioned org (free plan) + an owner session. */
  async function org(
    opts: { provision?: boolean; platformRole?: 'user' | 'platform_admin'; grants?: PermissionKey[] } = {},
  ) {
    const orgId = randomUUID();
    orgIds.push(orgId);
    const token = randomBytes(16).toString('hex');
    sessions.set(token, {
      userId: randomUUID(),
      orgId,
      platformRole: opts.platformRole ?? 'user',
      grants: opts.grants ?? ['billing.read', 'billing.manage'],
    });
    if (opts.provision !== false) await provisioning.ensure(orgId, `Org ${orgId.slice(0, 6)}`, { type: 'system' });
    const call = async (method: string, path: string, body?: unknown, targetOrg: string = orgId) => {
      const res = await fetch(
        `${base}${path.startsWith('/admin') || path.startsWith('/public') ? path : `/orgs/${targetOrg}/billing${path}`}`,
        {
          method,
          headers: {
            cookie: `better-auth.session_token=${token}.sig`,
            'content-type': 'application/json',
            ...(path === '/subscription/change-plan' ? { 'idempotency-key': `itest-${randomUUID()}` } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        },
      );
      return { status: res.status, body: (await res.json().catch(() => ({}))) as Body };
    };
    return { orgId, call };
  }

  const priceOf = async (planKey: string) =>
    (await prisma.planPrice.findFirstOrThrow({ where: { plan: { key: planKey }, currency: 'USD', isActive: true } }))
      .id;

  const snapshot = async (orgId: string) => {
    const res = await fetch(`${internal}/entitlements/${orgId}`, {
      headers: {
        authorization: `Service ${coreSigner.sign({ aud: 'billing-service', scope: ['entitlements:read'] })}`,
      },
    });
    return { status: res.status, body: (await res.json()) as { data: EntitlementSnapshotResponse } };
  };

  it('P5-0 ensure is idempotent; internal entitlements API is signed and serves the fallback plan for unknown orgs', async () => {
    const o = await org();
    const again = await provisioning.ensure(o.orgId, 'x', { type: 'system' });
    expect(again).toMatchObject({ created: false, entitlementsVersion: 1 });
    expect(await prisma.subscription.count({ where: { organizationId: o.orgId } })).toBe(1);
    expect(await redis.get(REDIS_KEYS.entitlementsVersion(o.orgId))).toBe('1');
    const snap = await snapshot(o.orgId);
    expect(snap.status).toBe(200);
    expect(snap.body.data).toMatchObject({
      accountProvisioned: true,
      subscription: { status: 'active', planKey: 'free' },
    });
    expect(snap.body.data.snapshot.features['limit.members']).toEqual({ type: 'limit', enabled: true, limit: 3 });
    const unknown = await snapshot(randomUUID());
    expect(unknown.body.data).toMatchObject({
      accountProvisioned: false,
      subscription: null,
      snapshot: { source: 'fallback_plan', planKey: 'free', version: 0 },
    });
    expect((await fetch(`${internal}/entitlements/${o.orgId}`)).status).toBe(401); // unsigned
    expect((await fetch(`${base.replace('/api/v1', '')}/internal/v1/entitlements/${o.orgId}`)).status).toBe(404); // public port
  });

  it('P5-1 public plans list active plans with prices and entitlements (no session)', async () => {
    const res = await fetch(`${base}/public/plans?currency=USD`);
    const plans = ((await res.json()) as { data: { key: string; prices: { currency: string }[] }[] }).data;
    expect(plans.map((p) => p.key)).toEqual(expect.arrayContaining(['free', 'starter', 'business']));
    expect(plans.every((p) => p.prices.every((x) => x.currency === 'USD'))).toBe(true);
  });

  it('P5-6 free → paid needs payment; trial once; cancel at period end / resume; trial → free downgrade', async () => {
    const o = await org();
    const starter = await priceOf('starter');
    const pay = await o.call('POST', '/subscription/change-plan', { planPriceId: starter });
    // P6-7: free → paid answers with an invoice + checkout; the plan only switches after payment
    expect(pay.status).toBe(200);
    expect(pay.body.data).toMatchObject({
      subscription: { plan: { key: 'free' } },
      checkout: { checkoutUrl: expect.any(String) },
    });
    // a smuggled amount is rejected, never interpreted
    expect((await o.call('POST', '/subscription/change-plan', { planPriceId: starter, amountMinor: 0 })).status).toBe(
      400,
    );

    const trial = await o.call('POST', '/subscription/trial', { planPriceId: starter });
    expect(trial.status).toBe(201);
    expect(trial.body.data).toMatchObject({ status: 'trialing', plan: { key: 'starter' } });
    expect((await o.call('POST', '/subscription/trial', { planPriceId: starter })).body.error?.meta?.rule).toBe(
      'trial_already_used',
    );
    expect((await snapshot(o.orgId)).body.data.snapshot.features['flag.custom_roles']!.enabled).toBe(true);
    expect(Number(await redis.get(REDIS_KEYS.entitlementsVersion(o.orgId)))).toBe(2);

    expect((await o.call('POST', '/subscription/cancel', { atPeriodEnd: true })).body.data).toMatchObject({
      cancelAtPeriodEnd: true,
    });
    expect((await o.call('POST', '/subscription/resume', {})).body.data).toMatchObject({ cancelAtPeriodEnd: false });
    expect((await o.call('POST', '/subscription/resume', {})).body.error?.meta?.rule).toBe('nothing_to_resume');

    // gauges (5 members) exceed free (3) → downgrade refused
    const down = await o.call('POST', '/subscription/change-plan', { planPriceId: await priceOf('free') });
    expect(down.body.error).toMatchObject({
      meta: { rule: 'over_limit', feature: 'limit.members', limit: 3, current: 5 },
    });
    const history = await o.call('GET', '/subscription/history');
    expect((history.body.data as unknown as { toStatus: string }[]).map((e) => e.toStatus)).toEqual([
      'trialing',
      'cancelled',
      'active',
    ]);
  });

  it('P5-6 lifecycle: trial expiry → expired (fallback plan); past_due → suspended (readOnly) → expired; cancel at period end; free renewal', async () => {
    const trialOrg = await org();
    await trialOrg.call('POST', '/subscription/trial', { planPriceId: await priceOf('starter') });
    await prisma.subscription.updateMany({
      where: { organizationId: trialOrg.orgId, status: 'TRIALING' },
      data: { trialEndsAt: new Date(Date.now() - 1000) },
    });
    await lifecycle.trialExpiryScan();
    const afterTrial = (await snapshot(trialOrg.orgId)).body.data;
    expect(afterTrial.subscription).toBeNull();
    expect(afterTrial.snapshot).toMatchObject({ source: 'fallback_plan', planKey: 'free' });

    const dunning = await org();
    const sub = await prisma.subscription.findFirstOrThrow({ where: { organizationId: dunning.orgId } });
    await prisma.subscription.update({
      where: { id: sub.id },
      data: { status: 'PAST_DUE', pastDueAt: new Date(Date.now() - 8 * DAY) },
    });
    coreUp = false; // lifecycle jobs never need core
    try {
      await lifecycle.graceScan();
    } finally {
      coreUp = true;
    }
    const suspended = (await snapshot(dunning.orgId)).body.data;
    expect(suspended.subscription?.status).toBe('suspended');
    expect(suspended.snapshot.readOnly).toBe(true);
    await prisma.subscription.update({ where: { id: sub.id }, data: { suspendedAt: new Date(Date.now() - 31 * DAY) } });
    await lifecycle.suspensionScan();
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).status).toBe('EXPIRED');
    expect(
      (
        await prisma.subscriptionEvent.findMany({ where: { subscriptionId: sub.id }, orderBy: { createdAt: 'asc' } })
      ).map((e) => e.reason),
    ).toEqual(['free_plan_selected', 'grace_period_elapsed', 'suspension_period_elapsed']);

    const renew = await org();
    const free = await prisma.subscription.findFirstOrThrow({ where: { organizationId: renew.orgId } });
    await prisma.subscription.update({
      where: { id: free.id },
      data: { currentPeriodEnd: new Date(Date.now() - 1000) },
    });
    await lifecycle.periodEndScan();
    const renewed = await prisma.subscription.findUniqueOrThrow({ where: { id: free.id } });
    expect(renewed.status).toBe('ACTIVE');
    expect(renewed.currentPeriodEnd.getTime()).toBeGreaterThan(Date.now());

    const cancel = await org();
    await cancel.call('POST', '/subscription/cancel', { atPeriodEnd: true });
    await prisma.subscription.updateMany({
      where: { organizationId: cancel.orgId },
      data: { currentPeriodEnd: new Date(Date.now() - 1000) },
    });
    await lifecycle.periodEndScan();
    expect((await prisma.subscription.findFirstOrThrow({ where: { organizationId: cancel.orgId } })).status).toBe(
      'CANCELLED',
    );
    // every status change produced subscription.status_changed + audit.record_requested outbox events
    const types = await prisma.outboxEvent.findMany({
      where: { organizationId: cancel.orgId },
      select: { type: true },
    });
    expect(new Set(types.map((t) => t.type))).toEqual(
      new Set(['subscription.status_changed', 'entitlements.changed', 'audit.record_requested']),
    );
  });

  it('P5-2 invalid transitions are refused by the state machine (409)', async () => {
    const admin = await org({ platformRole: 'platform_admin' });
    const sub = await prisma.subscription.findFirstOrThrow({ where: { organizationId: admin.orgId } });
    const res = await admin.call('POST', `/admin/billing/subscriptions/${sub.id}/transition`, { to: 'suspended' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'INVALID_STATE_TRANSITION',
      meta: { from: 'active', to: 'suspended' },
    });
  });

  it('platform-admin routes: role required (403), overrides change entitlements and bump the version', async () => {
    const user = await org();
    expect((await user.call('GET', '/admin/billing/features')).body.error?.code).toBe('PLATFORM_ROLE_REQUIRED');
    const admin = await org({ platformRole: 'platform_admin' });
    const put = await admin.call('PUT', `/admin/billing/organizations/${user.orgId}/entitlement-overrides`, {
      featureKey: 'flag.custom_roles',
      enabled: true,
      reason: 'support grant',
    });
    expect(put.status).toBe(200);
    const snap = (await snapshot(user.orgId)).body.data.snapshot;
    expect(snap.features['flag.custom_roles']!.enabled).toBe(true);
    expect(snap.version).toBe(2);
    expect(
      (await admin.call('DELETE', `/admin/billing/organizations/${user.orgId}/entitlement-overrides/flag.custom_roles`))
        .status,
    ).toBe(204);
  });

  it('P5-1 admin catalog writes: 403 for non-admin; plan/price/entitlement lifecycle bumps ent:ver of plan orgs', async () => {
    const user = await org();
    for (const [m, path, body] of [
      ['POST', '/admin/billing/plans', { key: 'nope', name: 'Nope' }],
      ['PATCH', `/admin/billing/plans/${randomUUID()}`, { name: 'x' }],
      ['PUT', `/admin/billing/plans/${randomUUID()}/entitlements`, { entitlements: [] }],
      ['POST', `/admin/billing/plans/${randomUUID()}/prices`, { currency: 'USD', amountMinor: 1, interval: 'month' }],
      ['POST', `/admin/billing/plan-prices/${randomUUID()}/deactivate`, {}],
    ] as const) {
      const res = await user.call(m, path, body);
      expect([m, res.status, res.body.error?.code]).toEqual([m, 403, 'PLATFORM_ROLE_REQUIRED']);
    }
    const admin = await org({ platformRole: 'platform_admin' });
    const key = `t${randomBytes(4).toString('hex')}`;
    const created = await admin.call('POST', '/admin/billing/plans', { key, name: 'Temp', isPublic: false });
    expect(created.status).toBe(201);
    const planId = created.body.data!.id as string;
    expect((await admin.call('POST', '/admin/billing/plans', { key, name: 'Dup' })).status).toBe(409);

    const p1 = await admin.call('POST', `/admin/billing/plans/${planId}/prices`, {
      currency: 'USD',
      amountMinor: 1000,
      interval: 'month',
    });
    expect(p1.status).toBe(201);
    const p2 = await admin.call('POST', `/admin/billing/plans/${planId}/prices`, {
      currency: 'USD',
      amountMinor: 1500,
      interval: 'month',
    });
    expect(p2.status).toBe(201);
    expect(await prisma.planPrice.findMany({ where: { planId, isActive: true } })).toHaveLength(1);
    const off = await admin.call('POST', `/admin/billing/plan-prices/${p2.body.data!.id as string}/deactivate`, {});
    expect(off.body.data).toMatchObject({ isActive: false });
    expect((await admin.call('POST', `/admin/billing/plan-prices/${randomUUID()}/deactivate`, {})).status).toBe(404);

    const bad = await admin.call('PUT', `/admin/billing/plans/${planId}/entitlements`, {
      entitlements: [{ featureKey: 'flag.custom_roles', enabled: true, limitValue: 2 }],
    });
    expect(bad.status).toBe(422);
    expect(bad.body.error?.meta?.rule).toBe('feature_type_mismatch');
    const unknown = await admin.call('PUT', `/admin/billing/plans/${planId}/entitlements`, {
      entitlements: [{ featureKey: 'flag.does_not_exist', enabled: true }],
    });
    expect(unknown.body.error?.meta?.rule).toBe('unknown_feature');

    // an org on the plan sees the version bump after an entitlement change
    const tenant = await org();
    const sub = await prisma.subscription.findFirstOrThrow({ where: { organizationId: tenant.orgId } });
    await prisma.subscription.update({ where: { id: sub.id }, data: { planId } });
    const before = (await snapshot(tenant.orgId)).body.data.snapshot.version;
    const set = await admin.call('PUT', `/admin/billing/plans/${planId}/entitlements`, {
      entitlements: [
        { featureKey: 'flag.custom_roles', enabled: true },
        { featureKey: 'limit.members', enabled: true, limitValue: 7 },
      ],
    });
    expect(set.status).toBe(200);
    const snap = (await snapshot(tenant.orgId)).body.data.snapshot;
    expect(snap.version).toBe(before + 1);
    expect(snap.features['limit.members']).toEqual({ type: 'limit', enabled: true, limit: 7 });
    expect(await redis.get(REDIS_KEYS.entitlementsVersion(tenant.orgId))).toBe(String(before + 1));

    const archived = await admin.call('PATCH', `/admin/billing/plans/${planId}`, { isActive: false });
    expect(archived.body.data).toMatchObject({ isActive: false, key });
    const fallback = await prisma.plan.findFirstOrThrow({ where: { key: 'free' } });
    const refused = await admin.call('PATCH', `/admin/billing/plans/${fallback.id}`, { isActive: false });
    expect(refused.status).toBe(422);
    expect(refused.body.error?.meta?.rule).toBe('plan_in_use');

    await prisma.subscription.update({ where: { id: sub.id }, data: { planId: fallback.id } });
  });

  it('#8 subscription bypass: member without billing.manage cannot change plan, trial, cancel or resume', async () => {
    const viewer = await org({ grants: ['billing.read'] });
    const paid = await priceOf('starter');
    const before = await prisma.subscription.findFirstOrThrow({ where: { organizationId: viewer.orgId } });
    for (const [path, body] of [
      ['/subscription/change-plan', { planPriceId: paid }],
      ['/subscription/trial', { planPriceId: paid }],
      ['/subscription/cancel', {}],
      ['/subscription/resume', {}],
    ] as const) {
      const res = await viewer.call('POST', path, body);
      expect([path, res.status, res.body.error?.code]).toEqual([path, 403, 'PERMISSION_DENIED']);
    }
    expect((await viewer.call('GET', '/subscription')).status).toBe(200);
    const after = await prisma.subscription.findFirstOrThrow({ where: { organizationId: viewer.orgId } });
    expect(after).toMatchObject({ planId: before.planId, status: before.status });
    expect((await snapshot(viewer.orgId)).body.data.snapshot.version).toBe(1);
  });

  it('#8 subscription bypass: client-supplied plan/entitlement/status fields are rejected and never applied', async () => {
    const tenant = await org();
    const paid = await priceOf('starter');
    const subBefore = await prisma.subscription.findFirstOrThrow({ where: { organizationId: tenant.orgId } });
    const smuggles = [
      { planPriceId: paid, planKey: 'enterprise' },
      { planPriceId: paid, status: 'active', amountMinor: 0 },
      { planPriceId: await priceOf('free'), entitlements: { 'flag.custom_roles': true } },
    ];
    for (const body of smuggles) {
      const res = await tenant.call('POST', '/subscription/change-plan', body);
      expect([JSON.stringify(body), res.status, res.body.error?.code]).toEqual([
        JSON.stringify(body),
        400,
        'VALIDATION_FAILED',
      ]);
    }
    // a paid plan cannot be obtained without payment, whatever the body says
    const paidChange = await tenant.call('POST', '/subscription/change-plan', { planPriceId: paid });
    expect(paidChange.status).toBe(200); // checkout started, nothing granted before payment
    const smuggledTrial = await tenant.call('POST', '/subscription/trial', {
      planPriceId: paid,
      trialDays: 3650,
      status: 'active',
    });
    expect(smuggledTrial.status).toBe(400);
    const subAfter = await prisma.subscription.findFirstOrThrow({ where: { organizationId: tenant.orgId } });
    expect(subAfter).toMatchObject({ planId: subBefore.planId, status: subBefore.status });
    const snap = (await snapshot(tenant.orgId)).body.data.snapshot;
    expect(snap.features['flag.custom_roles']!.enabled).toBe(false);
    expect(snap.version).toBe(1);
  });

  it('#8 subscription bypass: a tenant owner cannot reach platform-admin or override routes, even for its own org', async () => {
    const owner = await org();
    for (const [m, path, body] of [
      [
        'PUT',
        `/admin/billing/organizations/${owner.orgId}/entitlement-overrides`,
        { featureKey: 'flag.custom_roles', enabled: true, reason: 'self grant' },
      ],
      ['DELETE', `/admin/billing/organizations/${owner.orgId}/entitlement-overrides/flag.custom_roles`, undefined],
    ] as const) {
      const res = await owner.call(m, path, body);
      expect([m, res.status, res.body.error?.code]).toEqual([m, 403, 'PLATFORM_ROLE_REQUIRED']);
    }
    expect((await snapshot(owner.orgId)).body.data.snapshot.features['flag.custom_roles']!.enabled).toBe(false);
  });

  it('#8 internal entitlement/provisioning routes are not reachable with a user session, a wrong scope or on the public listener', async () => {
    const tenant = await org();
    const cookie = { cookie: 'better-auth.session_token=anything.sig' };
    const viaUser = await fetch(`${internal}/entitlements/${tenant.orgId}`, { headers: cookie });
    expect(viaUser.status).toBe(401);
    const wrongScope = await fetch(`${internal}/accounts/${tenant.orgId}/ensure`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Service ${coreSigner.sign({ aud: 'billing-service', scope: ['entitlements:read'] })}`,
      },
      body: JSON.stringify({ organizationName: 'Hijack' }),
    });
    expect(wrongScope.status).toBe(401); // missing scope → SERVICE_UNAUTHORIZED
    for (const path of [
      `/internal/v1/entitlements/${tenant.orgId}`,
      `/api/v1/internal/v1/entitlements/${tenant.orgId}`,
    ]) {
      const publicPort = new URL(base).origin;
      const res = await fetch(`${publicPort}${path}`, {
        headers: {
          authorization: `Service ${coreSigner.sign({ aud: 'billing-service', scope: ['entitlements:read'] })}`,
        },
      });
      expect([path, res.status]).toEqual([path, 404]);
    }
    // there is no internal route that changes plans or entitlements
    const change = await fetch(`${internal}/subscriptions/${tenant.orgId}/change-plan`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Service ${coreSigner.sign({ aud: 'billing-service', scope: ['accounts:write'] })}`,
      },
      body: '{}',
    });
    expect(change.status).toBe(404);
  });

  it('#2/#8 cross-tenant: org A owner hitting org B /billing/* is refused and B is untouched', async () => {
    const a = await org();
    const b = await org();
    const paid = await priceOf('starter');
    const subB = await prisma.subscription.findFirstOrThrow({ where: { organizationId: b.orgId } });
    for (const [m, path, body] of [
      ['GET', '/subscription', undefined],
      ['GET', '/subscription/history', undefined],
      ['GET', '/entitlements', undefined],
      ['GET', '/usage', undefined],
      ['POST', '/subscription/change-plan', { planPriceId: paid }],
      ['POST', '/subscription/trial', { planPriceId: paid }],
      ['POST', '/subscription/cancel', {}],
    ] as const) {
      const res = await a.call(m, path, body, b.orgId);
      expect([m, path, [403, 404].includes(res.status)]).toEqual([m, path, true]);
      expect(res.body.data).toBeUndefined();
    }
    expect(await prisma.subscription.findFirstOrThrow({ where: { organizationId: b.orgId } })).toMatchObject({
      planId: subB.planId,
      status: subB.status,
    });
    expect((await snapshot(b.orgId)).body.data.snapshot.version).toBe(1);
  });

  it('core down → billing user API 503 (fail closed) while the internal API keeps answering', async () => {
    const o = await org({ provision: false });
    coreUp = false;
    try {
      const res = await o.call('GET', '/subscription');
      expect(res.status).toBe(503);
      expect(res.body.error?.code).toBe('DEPENDENCY_UNAVAILABLE');
      expect((await snapshot(o.orgId)).status).toBe(200);
    } finally {
      coreUp = true;
    }
    // lazy provisioning through core's org summary once core is back
    const change = await o.call('POST', '/subscription/change-plan', { planPriceId: await priceOf('free') });
    expect(change.body.error?.meta?.rule).toBe('same_plan');
    expect(await prisma.billingAccount.findUnique({ where: { organizationId: o.orgId } })).toMatchObject({
      organizationName: 'Lazy Org',
    });
  });
});
