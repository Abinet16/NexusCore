/**
 * P6-10 — security test #7 (duplicate payment webhooks) end to end for every provider signature scheme, tenant
 * safety of webhook mapping, and provider outage / timeout behaviour. The registry keeps the fake provider for
 * payment I/O but swaps in the REAL stripe / chapa / arifpay `verifyWebhook` (test secrets), so signatures are real.
 */
import { createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { type PermissionKey, type PaymentProviderKey, type ResolvePrincipalResponse } from '@nexuscore/contracts';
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
import { WebhooksService } from '../modules/payments/application/webhooks.service.js';
import { PaymentProviderRegistry } from '../modules/payments/domain/provider-registry.js';
import { PAYMENT_PROVIDER_REGISTRY } from '../modules/payments/payments.tokens.js';
import { ArifPayClient } from '../modules/payments/infrastructure/providers/arifpay-client.js';
import { ArifPayPaymentProvider } from '../modules/payments/infrastructure/providers/arifpay-payment.provider.js';
import { ChapaClient } from '../modules/payments/infrastructure/providers/chapa-client.js';
import { ChapaPaymentProvider } from '../modules/payments/infrastructure/providers/chapa-payment.provider.js';
import { FakePaymentProvider } from '../modules/payments/infrastructure/providers/fake-payment.provider.js';
import { StripeClient } from '../modules/payments/infrastructure/providers/stripe-client.js';
import { StripePaymentProvider } from '../modules/payments/infrastructure/providers/stripe-payment.provider.js';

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

const SECRETS = { stripe: 'whsec_sec7', chapa: 'chapa_sec7', arifpay: 'arif_sec7' } as const;
const hmac = (secret: string, data: string | Buffer) => createHmac('sha256', secret).update(data).digest('hex');
const hanging: typeof fetch = (_u, init) =>
  new Promise((_, reject) =>
    (init as RequestInit).signal?.addEventListener('abort', () => reject((init as RequestInit).signal?.reason)),
  );

interface Delivery {
  path: string;
  headers: Record<string, string>;
  raw: string;
}
type Scheme = (ref: string, tweak?: Record<string, unknown>) => { raw: string; sign: (raw: string) => Delivery };
const schemes: Record<
  'fake' | 'stripe' | 'chapa' | 'arifpay',
  { provider: PaymentProviderKey; currency: string; build: Scheme }
> = {
  fake: {
    provider: 'stripe',
    currency: 'USD',
    build: (ref, tweak) => {
      const raw = JSON.stringify({
        id: `itest-${randomUUID()}`,
        type: 'payment.succeeded',
        providerReference: ref,
        ...tweak,
      });
      return {
        raw,
        sign: (r) => ({ path: 'stripe', raw: r, headers: { 'x-fake-signature': hmac('dev-fake-webhook-secret', r) } }),
      };
    },
  },
  stripe: {
    provider: 'stripe',
    currency: 'USD',
    build: (ref, tweak) => {
      const raw = JSON.stringify({
        id: `itest-${randomUUID()}`,
        type: 'checkout.session.completed',
        created: Math.floor(Date.now() / 1000),
        data: { object: { id: ref } },
        ...tweak,
      });
      return {
        raw,
        sign: (r) => {
          const t = Math.floor(Date.now() / 1000);
          return {
            path: 'stripe',
            raw: r,
            headers: { 'stripe-signature': `t=${t},v1=${hmac(SECRETS.stripe, `${t}.${r}`)}` },
          };
        },
      };
    },
  },
  chapa: {
    provider: 'chapa',
    currency: 'ETB',
    build: (ref, tweak) => {
      const raw = JSON.stringify({
        event: 'charge.success',
        status: 'success',
        tx_ref: ref,
        reference: `AP${randomUUID()}`,
        ...tweak,
      });
      return {
        raw,
        sign: (r) => ({ path: 'chapa', raw: r, headers: { 'x-chapa-signature': hmac(SECRETS.chapa, r) } }),
      };
    },
  },
  arifpay: {
    provider: 'arifpay',
    currency: 'ETB',
    build: (ref, tweak) => {
      const raw = JSON.stringify({
        sessionId: ref,
        nonce: randomUUID(),
        transactionStatus: 'SUCCESS',
        transaction: { transactionId: `tx${randomUUID()}` },
        ...tweak,
      });
      return {
        raw,
        sign: (r) => ({ path: `arifpay?token=${hmac(SECRETS.arifpay, 'arifpay-notify')}`, raw: r, headers: {} }),
      };
    },
  },
};

describe('billing payment security: duplicate webhooks, tenant safety, provider outages (P6-10)', () => {
  let listeners: Listeners;
  let base: string;
  let prisma: PrismaService;
  let stub: Server;
  let provisioning: AccountProvisioningService;
  let app: NestExpressApplication;
  const fakes = {
    stripe: new FakePaymentProvider('stripe', ['USD']),
    chapa: new FakePaymentProvider('chapa', ['ETB']),
    arifpay: new FakePaymentProvider('arifpay', ['ETB']),
  };
  // Real adapters whose HTTP never answers: used to exercise the genuine client timeout path.
  const realChapaHang = new ChapaPaymentProvider(
    new ChapaClient({ secretKey: 'CHASECK_TEST-x', fetchImpl: hanging, timeoutMs: 50 }),
    SECRETS.chapa,
  );
  const realStripeHang = new StripePaymentProvider(
    new StripeClient({ secretKey: 'sk_test_x', fetchImpl: hanging, timeoutMs: 50 }),
    SECRETS.stripe,
  );
  let hangCheckout = false;
  let hangVerify = false;
  const sessions = new Map<string, { orgId: string; perms: PermissionKey[] }>();
  const orgIds: string[] = [];
  const cleanup = async () => {
    await prisma.webhookEvent.deleteMany({
      where: { OR: [{ organizationId: { in: orgIds } }, { providerEventId: { startsWith: 'itest-' } }] },
    });
    await prisma.payment.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.invoice.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.idempotencyKey.deleteMany({ where: { scope: { contains: ':' }, key: { startsWith: 'itest-' } } });
  };

  beforeAll(async () => {
    fakes.stripe.verifyWebhook = (i) =>
      new StripePaymentProvider(new StripeClient({ secretKey: 'sk_test_x' }), SECRETS.stripe).verifyWebhook(i);
    fakes.chapa.verifyWebhook = (i) => realChapaHang.verifyWebhook(i); // verifyWebhook never does I/O
    fakes.arifpay.verifyWebhook = (i) =>
      new ArifPayPaymentProvider(new ArifPayClient({ apiKey: 'k' }), SECRETS.arifpay).verifyWebhook(i);
    const originalCheckout = fakes.chapa.createCheckoutSession.bind(fakes.chapa);
    fakes.chapa.createCheckoutSession = (input) =>
      hangCheckout ? realChapaHang.createCheckoutSession(input) : originalCheckout(input);
    const originalVerify = fakes.stripe.verifyPayment.bind(fakes.stripe);
    fakes.stripe.verifyPayment = (input) => (hangVerify ? realStripeHang.verifyPayment(input) : originalVerify(input));
    // The fake `stripe` provider doubles as the "fake signature" path; swap the verifier per request header instead.
    const stripeVerify = fakes.stripe.verifyWebhook;
    fakes.stripe.verifyWebhook = (i) =>
      i.headers['x-fake-signature']
        ? FakePaymentProvider.prototype.verifyWebhook.call(fakes.stripe, i)
        : stripeVerify(i);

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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config, silent)] })
      .overrideProvider(PAYMENT_PROVIDER_REGISTRY)
      .useValue(new PaymentProviderRegistry([fakes.stripe, fakes.chapa, fakes.arifpay]))
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureServiceApp(app, { config: { NODE_ENV: 'test', SWAGGER_ENABLED: 'false' }, logger: silent });
    listeners = await startServiceListeners(app, { host: '127.0.0.1', port: 0, internalPort: 0 });
    base = `http://127.0.0.1:${listeners.publicPort}/api/v1`;
    prisma = app.get<PrismaService>(BILLING_DB);
    provisioning = app.get(AccountProvisioningService);
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await prisma.outboxEvent.deleteMany({ where: { organizationId: { in: orgIds } } });
    await listeners?.close();
    stub.closeAllConnections();
    await new Promise((r) => stub.close(r));
  });

  async function org() {
    const orgId = randomUUID();
    orgIds.push(orgId);
    const token = randomBytes(16).toString('hex');
    sessions.set(token, { orgId, perms: ['billing.read', 'billing.manage'] });
    await provisioning.ensure(orgId, `Org ${orgId.slice(0, 6)}`, { type: 'system' });
    const req = async (method: string, path: string, body?: unknown, key: string | null = `itest-${randomUUID()}`) => {
      const res = await fetch(`${base}/orgs/${orgId}/billing/${path}`, {
        method,
        headers: {
          cookie: `better-auth.session_token=${token}.sig`,
          'content-type': 'application/json',
          ...(key ? { 'idempotency-key': key } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
       
      return {
        status: res.status,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        body: (await res.json().catch(() => ({}))) as { data?: Record<string, any>; error?: { code: string } },
      };
    };
    return {
      orgId,
      checkout: (body: unknown, key?: string | null) => req('POST', 'subscription/checkout', body, key),
      pay: (invoiceId: string, body: unknown = {}, key?: string | null) =>
        req('POST', `invoices/${invoiceId}/pay`, body, key),
    };
  }
  const priceOf = async (plan: string, currency: string) =>
    (
      await prisma.planPrice.findFirstOrThrow({
        where: { plan: { key: plan }, currency, isActive: true, interval: 'MONTH' },
      })
    ).id;

  async function pending(s: (typeof schemes)[keyof typeof schemes]) {
    const o = await org();
    const res = await o.checkout({ planPriceId: await priceOf('starter', s.currency), provider: s.provider });
    expect(res.status).toBe(200);
    const d = res.body.data as { paymentId: string; invoiceId: string };
    const pay = await prisma.payment.findUniqueOrThrow({ where: { id: d.paymentId } });
    return { o, orgId: o.orgId, pay, invoiceId: d.invoiceId, ref: pay.providerReference! };
  }
  const post = async (d: Delivery) => {
    const res = await fetch(`${base}/webhooks/${d.path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...d.headers },
      body: d.raw,
    });
    return res.status;
  };
  const outbox = async (orgId: string) => {
    const events = await prisma.outboxEvent.findMany({ where: { organizationId: orgId } });
    const types = (t: string) => events.filter((e) => e.type === t).length;
    const audits = (a: string) =>
      events.filter(
        (e) =>
          e.type === 'audit.record_requested' && (e.payload as { payload?: { action?: string } }).payload?.action === a,
      ).length;
    return { types, audits };
  };

  describe.each(Object.keys(schemes) as (keyof typeof schemes)[])('duplicate delivery via %s signatures', (name) => {
    const s = schemes[name];

    it('N sequential + concurrent duplicates apply exactly one effect; replay after success is a 200 no-op', async () => {
      const { orgId, pay, invoiceId, ref } = await pending(s);
      const built = s.build(ref);
      const d = built.sign(built.raw);
      expect(await post(d)).toBe(200);
      const burst = await Promise.all(Array.from({ length: 6 }, () => post(d)));
      expect(burst).toEqual([200, 200, 200, 200, 200, 200]);
      for (let i = 0; i < 3; i++) expect(await post(d)).toBe(200);

      expect(await prisma.webhookEvent.findMany({ where: { paymentId: pay.id } })).toMatchObject([
        { status: 'PROCESSED', attempts: 1, signatureValid: true },
      ]);
      expect(await prisma.payment.findUniqueOrThrow({ where: { id: pay.id } })).toMatchObject({ status: 'SUCCEEDED' });
      expect(await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toMatchObject({
        status: 'PAID',
        amountDueMinor: 0n,
      });
      const { types, audits } = await outbox(orgId);
      expect(types('payment.succeeded')).toBe(1);
      expect(types('invoice.paid')).toBe(1);
      expect(types('subscription.plan_changed')).toBe(1);
      expect(audits('payment.succeeded')).toBe(1);
      expect(audits('invoice.paid')).toBe(1);
      expect(
        await prisma.subscription.count({
          where: { organizationId: orgId, status: 'ACTIVE', plan: { key: 'starter' } },
        }),
      ).toBe(1);
    });

    it('a modified body replayed with the original signature is rejected and stores nothing new', async () => {
      const { orgId, pay, ref } = await pending(s);
      const built = s.build(ref);
      const ok = built.sign(built.raw);
      expect(await post(ok)).toBe(200);
      const tampered = built.sign(built.raw);
      tampered.raw = JSON.stringify({ ...JSON.parse(built.raw), amount: 1 });
      if (name === 'arifpay') {
        // ArifPay authenticates with a URL token that is not bound to the body; the re-verification with the
        // provider (verifyPayment) is the guard, so a modified body is at worst a new, harmless event.
        expect(await post(tampered)).toBe(200);
        expect(await post({ ...tampered, path: 'arifpay?token=deadbeef' })).toBe(400);
      } else {
        expect(await post(tampered)).toBe(400);
        expect(await prisma.webhookEvent.count({ where: { paymentId: pay.id } })).toBe(1);
      }
      expect(await prisma.payment.findUniqueOrThrow({ where: { id: pay.id } })).toMatchObject({ status: 'SUCCEEDED' });
      expect((await outbox(orgId)).types('payment.succeeded')).toBe(1);
    });

    it('a webhook for org A cannot affect org B, even with B in the (signed) metadata', async () => {
      const a = await pending(s);
      const b = await pending(s);
      const built = s.build(a.ref, { organizationId: b.orgId, paymentId: b.pay.id });
      expect(await post(built.sign(built.raw))).toBe(200);
      expect(await prisma.payment.findUniqueOrThrow({ where: { id: a.pay.id } })).toMatchObject({
        status: 'SUCCEEDED',
      });
      expect(await prisma.payment.findUniqueOrThrow({ where: { id: b.pay.id } })).toMatchObject({ status: 'PENDING' });
      expect(await prisma.invoice.findUniqueOrThrow({ where: { id: b.invoiceId } })).toMatchObject({ status: 'OPEN' });
      expect((await outbox(b.orgId)).types('payment.succeeded')).toBe(0);
    });
  });

  it('fake path: a paymentId from org A paired with org B is ignored; the matching org applies', async () => {
    const a = await pending(schemes.fake);
    const b = await pending(schemes.fake);
    const spoof = schemes.fake.build('unused', {
      providerReference: undefined,
      paymentId: a.pay.id,
      organizationId: b.orgId,
    });
    expect(await post(spoof.sign(spoof.raw))).toBe(200);
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: a.pay.id } })).toMatchObject({ status: 'PENDING' });
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: b.pay.id } })).toMatchObject({ status: 'PENDING' });
  });

  describe('provider failures', () => {
    it('checkout start timeout answers 502, voids the half-built invoice, FAILs the attempt; a retry with a new key works', async () => {
      const o = await org();
      const body = { planPriceId: await priceOf('starter', 'ETB'), provider: 'chapa' };
      hangCheckout = true;
      try {
        const res = await o.checkout(body);
        expect(res.status).toBe(502);
      } finally {
        hangCheckout = false;
      }
      expect(await prisma.invoice.findMany({ where: { organizationId: o.orgId } })).toMatchObject([{ status: 'VOID' }]);
      expect(await prisma.payment.findMany({ where: { organizationId: o.orgId } })).toMatchObject([
        { status: 'FAILED', failureCode: 'provider_error' },
      ]);
      const retry = await o.checkout(body);
      expect(retry.status).toBe(200);
      expect(await prisma.invoice.count({ where: { organizationId: o.orgId, status: 'OPEN' } })).toBe(1);
    });

    it('paying an open invoice: provider timeout leaves it OPEN with a FAILED attempt, retry with a new key succeeds', async () => {
      const { o, invoiceId } = await pending(schemes.chapa);
      const [first] = await prisma.payment.findMany({ where: { invoiceId } });
      await prisma.payment.update({ where: { id: first!.id }, data: { status: 'FAILED', failureCode: 'x' } });
      hangCheckout = true;
      try {
        expect((await o.pay(invoiceId, { provider: 'chapa' })).status).toBe(502);
      } finally {
        hangCheckout = false;
      }
      expect(await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toMatchObject({ status: 'OPEN' });
      expect(
        (await prisma.payment.findMany({ where: { invoiceId }, orderBy: { createdAt: 'desc' } }))[0],
      ).toMatchObject({ status: 'FAILED', failureCode: 'provider_error' });
      const retry = await o.pay(invoiceId, { provider: 'chapa' });
      expect(retry.status).toBe(200);
      expect(await prisma.payment.count({ where: { invoiceId, status: 'PENDING' } })).toBe(1);
    });

    it('verifyPayment timeout inside webhook processing marks the event FAILED; admin retry succeeds once the provider recovers', async () => {
      const { orgId, pay, invoiceId, ref } = await pending(schemes.fake);
      const built = schemes.fake.build(ref);
      const d = built.sign(built.raw);
      hangVerify = true;
      try {
        expect(await post(d)).toBe(200); // acknowledged; failure is recorded, not surfaced to the provider
      } finally {
        hangVerify = false;
      }
      const failed = await prisma.webhookEvent.findFirstOrThrow({
        where: { providerEventId: JSON.parse(built.raw).id as string },
      });
      expect(failed).toMatchObject({ status: 'FAILED', attempts: 1 });
      expect(failed.lastError).toBeTruthy();
      expect(await prisma.payment.findUniqueOrThrow({ where: { id: pay.id } })).toMatchObject({ status: 'PENDING' });
      // a redelivery of a FAILED event is not re-processed inline (the unique row exists); an admin retry does it
      expect(await post(d)).toBe(200);
      expect(await prisma.webhookEvent.findUniqueOrThrow({ where: { id: failed.id } })).toMatchObject({
        status: 'FAILED',
        attempts: 1,
      });
      await app.get(WebhooksService).retry(failed.id, { type: 'system' });
      expect(await prisma.webhookEvent.findUniqueOrThrow({ where: { id: failed.id } })).toMatchObject({
        status: 'PROCESSED',
        attempts: 2,
        lastError: null,
      });
      expect(await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toMatchObject({ status: 'PAID' });
      expect((await outbox(orgId)).types('payment.succeeded')).toBe(1);
    });
  });
});
