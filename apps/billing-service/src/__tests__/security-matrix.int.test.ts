/**
 * P11-1 — SECURITY §4 #1 / #4 / #8 for billing-service (see docs/SECURITY-TEST-MATRIX.md), plus pen-test
 * regressions. Core-api's principal resolution is stubbed with REALISTIC semantics: membership is only returned
 * for the organization the session belongs to (a request for any other org id resolves `membership: null`).
 *
 *   route matrix generated from the live router (every route, so new routes are covered automatically):
 *     tenant routes — no session 401 · foreign org 403 NOT_A_MEMBER · member without grants 403 PERMISSION_DENIED
 *     admin routes  — plain user 403 PLATFORM_ROLE_REQUIRED (also under case-variant paths) · no session 401
 *   org A's session + org B's invoice id → 404, B untouched
 *   #8 a spoofed browser return (success URL / query params) changes no state; client return URLs must be same-origin
 *   CSRF: cookie-authenticated mutations from another origin → 403 before any handler
 */
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';

import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { API_BASE_PATH, type PermissionKey, type ResolvePrincipalResponse } from '@nexuscore/contracts';
import { createLogger } from '@nexuscore/observability';
import {
  configureServiceApp,
  hashSessionToken,
  IS_PUBLIC_KEY,
  keyIdFor,
  type Listeners,
  MEMBER_ONLY_KEY,
  type PermissionRequirement,
  REQUIRED_PERMISSIONS_KEY,
  startServiceListeners,
} from '@nexuscore/service-kit';

import { AppModule } from '../app.module.js';
import { loadBillingServiceConfig } from '../config/billing-service.config.js';
import { type PrismaService } from '../database/prisma.service.js';
import { BILLING_DB } from '../domain/tokens.js';
import { AccountProvisioningService } from '../modules/accounts/application/account-provisioning.service.js';
import { onAppOrigin } from '../modules/payments/application/payments.service.js';
import type { PaymentProviderRegistry } from '../modules/payments/domain/provider-registry.js';
import { PAYMENT_PROVIDER_REGISTRY } from '../modules/payments/payments.tokens.js';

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

interface RouteInfo {
  method: string;
  path: string;
  permissions: string[] | undefined;
  memberOnly: boolean;
  isPublic: boolean;
}
const joinPath = (...parts: string[]) =>
  `/${parts
    .flatMap((p) => p.split('/'))
    .filter(Boolean)
    .join('/')}`;
const fill = (path: string, params: Record<string, string>, fallback: string) =>
  path.replace(/:([A-Za-z0-9_]+)/g, (_m, name: string) => params[name] ?? fallback);

function discoverRoutes(app: NestExpressApplication): RouteInfo[] {
  const routes: RouteInfo[] = [];
  for (const module of app.get(ModulesContainer).values())
    for (const wrapper of module.controllers.values()) {
      const controller = wrapper.metatype as (new (...args: never[]) => unknown) | null;
      if (!controller) continue;
      const controllerPaths = ([] as string[]).concat(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
      const proto = controller.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const methodPaths = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
        if (methodPaths === undefined) continue;
        const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
        const meta = <T>(key: string): T | undefined =>
          (Reflect.getMetadata(key, handler) as T | undefined) ??
          (Reflect.getMetadata(key, controller) as T | undefined);
        for (const cp of controllerPaths)
          for (const mp of ([] as string[]).concat(methodPaths)) {
            const raw = joinPath(cp, mp).slice(1);
            if (/^(health|internal)(\/|$)/.test(raw)) continue;
            routes.push({
              method: method ?? 'ALL',
              path: joinPath(API_BASE_PATH, raw),
              permissions: meta<PermissionRequirement>(REQUIRED_PERMISSIONS_KEY)?.permissions,
              memberOnly: meta<boolean>(MEMBER_ONLY_KEY) === true,
              isPublic: meta<boolean>(IS_PUBLIC_KEY) === true,
            });
          }
      }
    }
  return routes;
}

type Session = {
  orgId: string | null;
  perms: PermissionKey[];
  platformRole?: 'user' | 'platform_support' | 'platform_admin';
};

describe('SECURITY §4 gap tests (billing-service): route matrix, cross-tenant resources, spoofed returns, CSRF', () => {
  let listeners: Listeners;
  let origin: string;
  let base: string;
  let prisma: PrismaService;
  let stub: Server;
  let app: NestExpressApplication;
  let provisioning: AccountProvisioningService;
  let registry: PaymentProviderRegistry;
  let appUrl: string;
  const sessions = new Map<string, Session>();
  const orgIds: string[] = [];

  const cleanup = async () => {
    await prisma.payment.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.invoice.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.idempotencyKey.deleteMany({ where: { key: { startsWith: 'itest-sm-' } } });
    await prisma.outboxEvent.deleteMany({ where: { organizationId: { in: orgIds } } });
  };

  beforeAll(async () => {
    stub = createServer((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        if (/\/usage-gauges$/.test(req.url ?? '')) {
          res
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ data: { organizationId: 'x', measuredAt: new Date().toISOString(), gauges: {} } }));
          return;
        }
        const body = JSON.parse(raw || '{}') as { cookieHeader?: string; organizationId?: string };
        const token = /session_token=([^.;]+)/.exec(body.cookieHeader ?? '')?.[1] ?? '';
        const s = sessions.get(token);
        const asked = body.organizationId;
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
              ...(asked === undefined
                ? {}
                : {
                    organization: {
                      id: asked,
                      status: 'active',
                      authzVersion: 1,
                      // realistic core: membership only for the session's own organization
                      membership:
                        asked === s.orgId
                          ? { id: randomUUID(), status: 'active', roleKeys: ['member'], isOwner: false }
                          : null,
                      permissions:
                        asked === s.orgId
                          ? { orgGrants: s.perms, orgDenies: [], scopedGrants: [], scopedDenies: [], nextExpiry: null }
                          : null,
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
    appUrl = config.APP_URL;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config, silent)] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureServiceApp(app, {
      config: { NODE_ENV: 'test', SWAGGER_ENABLED: 'false', APP_URL: appUrl },
      logger: silent,
    });
    listeners = await startServiceListeners(app, { host: '127.0.0.1', port: 0, internalPort: 0 });
    origin = `http://127.0.0.1:${listeners.publicPort}`;
    base = `${origin}/api/v1`;
    prisma = app.get<PrismaService>(BILLING_DB);
    provisioning = app.get(AccountProvisioningService);
    registry = app.get(PAYMENT_PROVIDER_REGISTRY);
  });

  afterAll(async () => {
    if (prisma) await cleanup();
    await listeners?.close();
    stub?.closeAllConnections();
    await new Promise((r) => stub?.close(r));
  });

  const newSession = (s: Session) => {
    const token = randomBytes(16).toString('hex');
    sessions.set(token, s);
    return `better-auth.session_token=${token}.sig`;
  };
  async function org(perms: PermissionKey[] = ['billing.read', 'billing.manage']) {
    const orgId = randomUUID();
    orgIds.push(orgId);
    await provisioning.ensure(orgId, `Org ${orgId.slice(0, 6)}`, { type: 'system' });
    const cookie = newSession({ orgId, perms });
    const call = async (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          cookie,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          'idempotency-key': `itest-sm-${randomUUID()}`,
          ...extra,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return {
        status: res.status,
        body: (await res.json().catch(() => ({}))) as {
          data?: { invoiceId?: string; paymentId?: string; plan?: { key?: string } };
          error?: { code: string; meta?: Record<string, unknown> };
        },
      };
    };
    return { orgId, cookie, call, url: (p: string) => `/orgs/${orgId}/billing/${p}` };
  }
  const priceOf = async (plan: string, currency = 'USD') =>
    (
      await prisma.planPrice.findFirstOrThrow({
        where: { plan: { key: plan }, currency, isActive: true, interval: 'MONTH' },
      })
    ).id;

  describe('route matrix (generated from the router)', () => {
    let routes: RouteInfo[];
    let tenantRoutes: RouteInfo[];
    let adminRoutes: RouteInfo[];
    beforeAll(() => {
      routes = discoverRoutes(app);
      tenantRoutes = routes.filter((r) => r.path.startsWith(`${API_BASE_PATH}/orgs/:orgId`));
      adminRoutes = routes.filter((r) => r.path.startsWith(`${API_BASE_PATH}/admin/`));
    });

    it('discovers the routes (not vacuous) and every tenant route declares a permission or @MemberOnly; none public', () => {
      const sig = routes.map((r) => `${r.method} ${r.path}`);
      expect(tenantRoutes.length).toBeGreaterThan(20);
      expect(adminRoutes.length).toBeGreaterThan(15);
      expect(sig).toEqual(
        expect.arrayContaining([
          'GET /api/v1/orgs/:orgId/billing/invoices',
          'GET /api/v1/orgs/:orgId/billing/invoices/:invoiceId/pdf',
          'POST /api/v1/orgs/:orgId/billing/invoices/:invoiceId/pay',
          'POST /api/v1/orgs/:orgId/billing/subscription/checkout',
          'GET /api/v1/admin/billing/plans',
          'POST /api/v1/admin/billing/payments/:paymentId/refund',
          'POST /api/v1/webhooks/:provider',
        ]),
      );
      const undecorated = tenantRoutes.filter((r) => !(r.permissions?.length || r.memberOnly) || r.isPublic);
      expect(undecorated.map((r) => `${r.method} ${r.path}`)).toEqual([]);
    });

    it('the only public routes are plans, webhooks and internal ones (nothing tenant-scoped is public)', () => {
      const publics = routes.filter((r) => r.isPublic).map((r) => `${r.method} ${r.path}`);
      expect(publics.filter((p) => /\/orgs\/|\/admin\//.test(p))).toEqual([]);
      expect(publics.sort()).toEqual(['GET /api/v1/public/plans', 'POST /api/v1/webhooks/:provider']);
    });

    it('every tenant route: no session → 401', async () => {
      const orgId = randomUUID();
      for (const r of tenantRoutes) {
        const res = await fetch(`${origin}${fill(r.path, { orgId }, randomUUID())}`, {
          method: r.method,
          headers: { 'content-type': 'application/json' },
          ...(r.method === 'GET' ? {} : { body: '{}' }),
        });
        expect({ route: `${r.method} ${r.path}`, status: res.status }).toEqual({
          route: `${r.method} ${r.path}`,
          status: 401,
        });
      }
    });

    it("every tenant route: a member of org A using org B's id → 403 NOT_A_MEMBER, never data", async () => {
      const a = await org();
      const b = await org();
      for (const r of tenantRoutes) {
        const res = await a.call(
          r.method,
          fill(r.path, { orgId: b.orgId }, randomUUID()).replace('/api/v1', ''),
          r.method === 'GET' ? undefined : {},
        );
        expect({ route: `${r.method} ${r.path}`, status: res.status, code: res.body.error?.code }).toEqual({
          route: `${r.method} ${r.path}`,
          status: 403,
          code: 'NOT_A_MEMBER',
        });
      }
    });

    it('every tenant route: a member holding NO permissions → 403 PERMISSION_DENIED (default deny; @MemberOnly routes excepted)', async () => {
      const a = await org([]);
      for (const r of tenantRoutes.filter((x) => !x.memberOnly)) {
        const res = await a.call(
          r.method,
          fill(r.path, { orgId: a.orgId }, randomUUID()).replace('/api/v1', ''),
          r.method === 'GET' ? undefined : {},
        );
        expect({ route: `${r.method} ${r.path}`, status: res.status, code: res.body.error?.code }).toEqual({
          route: `${r.method} ${r.path}`,
          status: 403,
          code: 'PERMISSION_DENIED',
        });
      }
    });

    it('every tenant route: read-only member (billing.read) cannot reach any route that needs billing.manage', async () => {
      const a = await org(['billing.read']);
      const managed = tenantRoutes.filter((r) => r.permissions?.includes('billing.manage'));
      expect(managed.length).toBeGreaterThan(5);
      for (const r of managed) {
        const res = await a.call(
          r.method,
          fill(r.path, { orgId: a.orgId }, randomUUID()).replace('/api/v1', ''),
          r.method === 'GET' ? undefined : {},
        );
        expect({ route: `${r.method} ${r.path}`, status: res.status, code: res.body.error?.code }).toEqual({
          route: `${r.method} ${r.path}`,
          status: 403,
          code: 'PERMISSION_DENIED',
        });
      }
    });

    it('every admin route: no session → 401; plain user (even a billing.manage owner) → 403 PLATFORM_ROLE_REQUIRED, also under case-variant paths', async () => {
      const a = await org();
      const support = newSession({ orgId: null, perms: [], platformRole: 'platform_support' });
      for (const r of adminRoutes) {
        const path = fill(r.path, {}, randomUUID());
        const anon = await fetch(`${origin}${path}`, {
          method: r.method,
          headers: { 'content-type': 'application/json' },
          ...(r.method === 'GET' ? {} : { body: '{}' }),
        });
        expect({ route: `${r.method} ${r.path}`, status: anon.status }).toEqual({
          route: `${r.method} ${r.path}`,
          status: 401,
        });
        for (const variant of [path, path.replace('/admin/', '/ADMIN/').replace('/api/v1', '/API/V1')]) {
          const res = await a.call(r.method, variant.replace(/^\/api\/v1/i, ''), r.method === 'GET' ? undefined : {});
          expect({ route: `${r.method} ${variant}`, status: res.status, code: res.body.error?.code }).toEqual({
            route: `${r.method} ${variant}`,
            status: 403,
            code: 'PLATFORM_ROLE_REQUIRED',
          });
        }
        // support is read-only: every mutation is refused even for the platform_support role
        if (r.method !== 'GET') {
          const res = await fetch(`${origin}${path}`, {
            method: r.method,
            headers: { cookie: support, 'content-type': 'application/json' },
            body: '{}',
          });
          expect({ route: `${r.method} ${r.path}`, status: res.status }).toEqual({
            route: `${r.method} ${r.path}`,
            status: 403,
          });
        }
      }
    });
  });

  describe('#1 org A + org B resource ids', () => {
    it("org A's session cannot read, download or pay org B's invoice (404) and B's invoice stays untouched", async () => {
      const a = await org();
      const b = await org();
      const started = await b.call('POST', b.url('subscription/checkout'), {
        planPriceId: await priceOf('starter'),
        provider: 'stripe',
      });
      expect(started.status).toBe(200);
      const { invoiceId, paymentId } = started.body.data as { invoiceId: string; paymentId: string };

      const attempts = [
        await a.call('GET', a.url(`invoices/${invoiceId}`)),
        await a.call('GET', a.url(`invoices/${invoiceId}/pdf`)),
        await a.call('POST', a.url(`invoices/${invoiceId}/pay`), {}),
      ];
      for (const res of attempts)
        expect({ status: res.status, code: res.body.error?.code }).toEqual({ status: 404, code: expect.any(String) });
      // and the id of B's payment method / payment cannot be used through A either
      expect((await a.call('DELETE', a.url(`payment-methods/${randomUUID()}`))).status).toBe(404);

      const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      expect(invoice).toMatchObject({ organizationId: b.orgId, status: 'OPEN' });
      expect(await prisma.payment.count({ where: { organizationId: a.orgId } })).toBe(0);
      expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).organizationId).toBe(b.orgId);
    });
  });

  describe('#8 spoofed browser returns and client-supplied return URLs', () => {
    it('hitting the success URL / returning with ?payment=…&status=success changes no state (only a verified webhook does)', async () => {
      const o = await org();
      const start = await o.call('POST', o.url('subscription/checkout'), {
        planPriceId: await priceOf('starter'),
        provider: 'stripe',
      });
      const { invoiceId, paymentId } = start.body.data as { invoiceId: string; paymentId: string };
      const subscription = () => o.call('GET', o.url('subscription'));
      expect((await subscription()).body.data?.plan?.key).toBe('free');

      // the "return page" calls: nothing here may flip the plan, the invoice or the payment
      for (const path of [
        o.url(`subscription?payment=${paymentId}&status=success`),
        o.url(`invoices?payment=${paymentId}&status=paid`),
        o.url(`invoices/${invoiceId}?status=paid&paid=true`),
      ])
        await o.call('GET', path);
      // a client cannot mark things paid through the API either
      const forged = await o.call('POST', o.url(`invoices/${invoiceId}/pay`), {
        status: 'paid',
        paid: true,
        amountMinor: 1,
      });
      expect(forged.status).toBe(400);

      expect((await subscription()).body.data?.plan?.key).toBe('free');
      expect((await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe('OPEN');
      expect((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe('PENDING');
    });

    it('onAppOrigin: only same-origin http(s) return URLs survive; everything else falls back to the default page', () => {
      const app = 'https://app.example.test';
      expect(onAppOrigin('https://app.example.test/o/acme/billing?x=1', app)).toBe(
        'https://app.example.test/o/acme/billing?x=1',
      );
      for (const bad of [
        'https://evil.example/phish',
        'https://app.example.test.evil.example/',
        'http://app.example.test/',
        'https://app.example.test@evil.example/',
        'javascript:alert(1)',
        'data:text/html,x',
        '//evil.example',
        'not a url',
        '',
      ])
        expect({ bad, out: onAppOrigin(bad, app) }).toEqual({ bad, out: undefined });
      expect(onAppOrigin(undefined, app)).toBeUndefined();
    });

    it('checkout with attacker-chosen success/cancel URLs reaches the provider with the default same-origin URLs instead', async () => {
      const o = await org();
      const provider = registry.get('stripe')!;
      const spy = jest.spyOn(provider, 'createCheckoutSession');
      try {
        const res = await o.call('POST', o.url('subscription/checkout'), {
          planPriceId: await priceOf('starter'),
          provider: 'stripe',
          successUrl: 'https://evil.example/steal',
          cancelUrl: 'https://evil.example/cancel',
        });
        expect(res.status).toBe(200);
        const input = spy.mock.calls[0]![0];
        expect(new URL(input.successUrl).origin).toBe(new URL(appUrl).origin);
        expect(new URL(input.cancelUrl).origin).toBe(new URL(appUrl).origin);
        expect(`${input.successUrl} ${input.cancelUrl}`).not.toContain('evil.example');
        expect(new URL(input.webhookUrl).origin).toBe(new URL(appUrl).origin);
      } finally {
        spy.mockRestore();
      }
    });

    it('a legitimate same-origin return URL is honoured', async () => {
      const o = await org();
      const provider = registry.get('stripe')!;
      const spy = jest.spyOn(provider, 'createCheckoutSession');
      try {
        const good = `${appUrl.replace(/\/$/, '')}/o/acme/settings/billing?checkout=success`;
        const res = await o.call('POST', o.url('subscription/checkout'), {
          planPriceId: await priceOf('starter'),
          provider: 'stripe',
          successUrl: good,
        });
        expect(res.status).toBe(200);
        expect(spy.mock.calls[0]![0].successUrl).toBe(good);
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('#10 sensitive information exposure (billing)', () => {
    it('invoice, payment, subscription, profile and payment-method responses never carry secrets, provider payloads or internals', async () => {
      const o = await org();
      const started = await o.call('POST', o.url('subscription/checkout'), {
        planPriceId: await priceOf('starter'),
        provider: 'stripe',
      });
      const { invoiceId } = started.body.data as { invoiceId: string };
      const responses = await Promise.all(
        [
          'subscription',
          'subscription/history',
          'invoices',
          `invoices/${invoiceId}`,
          'payments',
          'profile',
          'payment-methods',
          'entitlements',
          'usage',
        ].map(async (p) => {
          const res = await o.call('GET', o.url(p));
          return { p, status: res.status, body: res.body };
        }),
      );
      for (const r of responses) expect({ p: r.p, ok: r.status < 500 }).toEqual({ p: r.p, ok: true });
      const forbidden =
        /^(password|secret|token|tokenHash|token_hash|apiKey|privateKey|clientSecret|webhookSecret|signature|payload|raw)$/i;
      const hits = (v: unknown, path = '$'): string[] =>
        Array.isArray(v)
          ? v.flatMap((x, i) => hits(x, `${path}[${i}]`))
          : v && typeof v === 'object'
            ? Object.entries(v).flatMap(([k, x]) => [
                ...(forbidden.test(k) ? [`${path}.${k}`] : []),
                ...hits(x, `${path}.${k}`),
              ])
            : [];
      expect(responses.flatMap((r) => hits(r.body, r.p))).toEqual([]);
      const text = JSON.stringify(responses);
      expect(text).not.toMatch(/sk_(test|live)_|whsec_|CHASECK|dev-fake-webhook-secret|stack|prisma/i);
    });

    it('webhook errors never echo secrets, expected signatures or internals', async () => {
      const res = await fetch(`${base}/webhooks/stripe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=deadbeef' },
        body: '{"id":"evt_x"}',
      });
      const text = await res.text();
      expect(res.status).toBe(400);
      expect(text).not.toMatch(/deadbeef|whsec|expected|secret|stack|prisma/i);
      expect(
        (
          await fetch(`${base}/webhooks/not-a-provider`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
        ).status,
      ).toBe(404);
    });
  });

  describe('CSRF and listener gating', () => {
    it('cookie-authenticated billing mutations from another origin → 403 and nothing is created; the web origin works', async () => {
      const o = await org();
      const body = { planPriceId: await priceOf('starter'), provider: 'stripe' };
      const evil = await o.call('POST', o.url('subscription/checkout'), body, { origin: 'https://evil.example' });
      expect(evil.status).toBe(403);
      expect(evil.body.error?.meta?.reason).toBe('ORIGIN_NOT_ALLOWED');
      const form = await o.call('POST', o.url('subscription/checkout'), body, { 'sec-fetch-site': 'cross-site' });
      expect(form.status).toBe(403);
      expect(await prisma.invoice.count({ where: { organizationId: o.orgId } })).toBe(0);
      const ok = await o.call('POST', o.url('subscription/checkout'), body, { origin: appUrl });
      expect(ok.status).toBe(200);
    });

    it('/Internal/v1/* is 404 on the public port under any casing', async () => {
      for (const p of ['/Internal/v1/ping', '/INTERNAL/v1/entitlements/' + randomUUID()]) {
        const res = await fetch(`${origin}${p}`, { headers: { authorization: 'Service x.y.z' } });
        expect({ p, status: res.status }).toEqual({ p, status: 404 });
      }
    });
  });
});
