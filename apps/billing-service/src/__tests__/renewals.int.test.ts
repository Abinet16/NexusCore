/**
 * P6-8 — renewal invoices, collection (off-session charge / payment due notification / bounded retries) and
 * reconciliation scans with FakePaymentProvider, against the dev billing DB + Redis.
 */
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createLogger } from '@nexuscore/observability';

import { AppModule } from '../app.module.js';
import { loadBillingServiceConfig } from '../config/billing-service.config.js';
import { type PrismaService } from '../database/prisma.service.js';
import { BILLING_DB } from '../domain/tokens.js';
import { AccountProvisioningService } from '../modules/accounts/application/account-provisioning.service.js';
import { PaymentsService } from '../modules/payments/application/payments.service.js';
import type { PaymentProviderRegistry } from '../modules/payments/domain/provider-registry.js';
import type { FakePaymentProvider } from '../modules/payments/infrastructure/providers/fake-payment.provider.js';
import { PAYMENT_PROVIDER_REGISTRY } from '../modules/payments/payments.tokens.js';
import { RenewalsService } from '../modules/renewals/application/renewals.service.js';
import { SubscriptionLifecycleService } from '../modules/subscriptions/application/subscription-lifecycle.service.js';

const silent = createLogger({ service: 'billing-service', destination: new Writable({ write: (_c, _e, cb) => cb() }) });
const DAY = 86_400_000;
const BATCH = { batchSize: 1000 };

describe('renewals, collection and reconciliation (P6-8)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let renewals: RenewalsService;
  let lifecycle: SubscriptionLifecycleService;
  let payments: PaymentsService;
  let provisioning: AccountProvisioningService;
  let stripe: FakePaymentProvider;
  const orgIds: string[] = [];

  beforeAll(async () => {
    const config = loadBillingServiceConfig({
      ...process.env,
      PORT: '0',
      INTERNAL_PORT: '0',
      HOST: '127.0.0.1',
      // throwaway key: the suite makes no signed calls, but the config requires one (CI has no .env.local)
      SERVICE_PRIVATE_KEY: generateKeyPairSync('ed25519')
        .privateKey.export({ type: 'pkcs8', format: 'pem' })
        .toString(),
      CORE_INTERNAL_URL: 'http://127.0.0.1:9',
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config, silent)] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    prisma = app.get<PrismaService>(BILLING_DB);
    renewals = app.get(RenewalsService);
    lifecycle = app.get(SubscriptionLifecycleService);
    payments = app.get(PaymentsService);
    provisioning = app.get(AccountProvisioningService);
    stripe = app
      .get<PaymentProviderRegistry>(PAYMENT_PROVIDER_REGISTRY)
      .get('stripe') as unknown as FakePaymentProvider;
    stripe.enableSavedPaymentMethods();
  });

  beforeEach(() => {
    stripe.charges.length = 0;
    stripe.nextChargeStatus = 'succeeded';
  });

  afterAll(async () => {
    stripe.enableSavedPaymentMethods(false);
    await prisma.payment.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.invoice.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.outboxEvent.deleteMany({ where: { organizationId: { in: orgIds } } });
    await app?.close();
  });

  const priceOf = async (plan: string) =>
    (
      await prisma.planPrice.findFirstOrThrow({
        where: { plan: { key: plan }, currency: 'USD', isActive: true, interval: 'MONTH' },
      })
    ).id;

  /** An org on a paid plan whose current period ends at `periodEnd`. */
  async function paidOrg(opts: { plan?: string; periodEnd: Date; method?: boolean; scheduled?: string }) {
    const orgId = randomUUID();
    orgIds.push(orgId);
    await provisioning.ensure(orgId, `Renewal ${orgId.slice(0, 6)}`, { type: 'system' });
    const sub = await prisma.subscription.findFirstOrThrow({
      where: { organizationId: orgId, status: { in: ['ACTIVE', 'TRIALING'] } },
    });
    const priceId = await priceOf(opts.plan ?? 'starter');
    const price = await prisma.planPrice.findUniqueOrThrow({ where: { id: priceId } });
    await prisma.subscription.update({
      where: { id: sub.id },
      data: {
        status: 'ACTIVE',
        planId: price.planId,
        planPriceId: priceId,
        currentPeriodStart: new Date(opts.periodEnd.getTime() - 30 * DAY),
        currentPeriodEnd: opts.periodEnd,
        ...(opts.scheduled
          ? { scheduledPlanPriceId: await priceOf(opts.scheduled), scheduledChangeAt: opts.periodEnd }
          : {}),
      },
    });
    if (opts.method) {
      await prisma.billingCustomer.create({
        data: { organizationId: orgId, provider: 'STRIPE', providerCustomerId: `cus_${orgId}` },
      });
      await prisma.paymentMethod.create({
        data: {
          organizationId: orgId,
          provider: 'STRIPE',
          providerPaymentMethodId: `pm_${orgId}`,
          type: 'CARD',
          isDefault: true,
        },
      });
    }
    return { orgId, subId: sub.id };
  }

  const invoicesOf = (orgId: string) =>
    prisma.invoice.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'asc' } });
  const subOf = (id: string) => prisma.subscription.findUniqueOrThrow({ where: { id }, include: { plan: true } });

  it('creates exactly one renewal invoice per period, also when scans run twice or concurrently', async () => {
    const periodEnd = new Date(Date.now() + 30 * 60_000);
    const o = await paidOrg({ periodEnd });
    await Promise.all([
      renewals.renewalScan(new Date(), BATCH),
      renewals.renewalScan(new Date(), BATCH),
      renewals.renewalScan(new Date(), BATCH),
    ]);
    await renewals.renewalScan(new Date(), BATCH);
    const invoices = await invoicesOf(o.orgId);
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({
      status: 'OPEN',
      currency: 'USD',
      subscriptionId: o.subId,
      periodStart: periodEnd,
      dueAt: periodEnd,
      metadata: { intent: { kind: 'renewal', subscriptionId: o.subId } },
    });
    expect(Number(invoices[0]!.totalMinor)).toBe(1900);
    expect(invoices[0]!.number).toBeTruthy();
    expect(invoices[0]!.periodEnd!.getTime()).toBeGreaterThan(periodEnd.getTime() + 27 * DAY);
  });

  it('does not renew free plans, cancelling subscriptions or periods beyond the lead time', async () => {
    const far = await paidOrg({ periodEnd: new Date(Date.now() + 5 * DAY) });
    const cancelling = await paidOrg({ periodEnd: new Date(Date.now() + 10 * 60_000) });
    await prisma.subscription.update({ where: { id: cancelling.subId }, data: { cancelAtPeriodEnd: true } });
    const free = await paidOrg({ plan: 'free', periodEnd: new Date(Date.now() + 10 * 60_000) });
    await renewals.renewalScan(new Date(), BATCH);
    for (const o of [far, cancelling, free]) expect(await invoicesOf(o.orgId)).toHaveLength(0);
  });

  it('collects with the saved method: invoice paid, period rolled, subscription stays active; nothing more on re-scan', async () => {
    const periodEnd = new Date(Date.now() + 30 * 60_000);
    const o = await paidOrg({ periodEnd, method: true });
    await renewals.renewalScan(new Date(), BATCH);
    await Promise.all([renewals.collectScan(new Date(), BATCH), renewals.collectScan(new Date(), BATCH)]);
    await renewals.collectScan(new Date(), BATCH);
    const [invoice] = await invoicesOf(o.orgId);
    expect(invoice).toMatchObject({ status: 'PAID' });
    const pays = await prisma.payment.findMany({ where: { organizationId: o.orgId } });
    expect(pays).toHaveLength(1);
    expect(pays[0]).toMatchObject({ status: 'SUCCEEDED', idempotencyKey: `invoice:${invoice!.id}:attempt:1` });
    expect(stripe.charges.filter((c) => c.paymentId === pays[0]!.id)).toHaveLength(1);
    const sub = await subOf(o.subId);
    expect(sub.status).toBe('ACTIVE');
    expect(sub.currentPeriodStart).toEqual(periodEnd);
    expect(sub.currentPeriodEnd.getTime()).toBeGreaterThan(periodEnd.getTime() + 27 * DAY);
    await renewals.renewalScan(new Date(), BATCH);
    expect(await invoicesOf(o.orgId)).toHaveLength(1);
  });

  it('no saved method: invoice stays open, payment-due notification once, unpaid at period end → past_due, paying recovers', async () => {
    const periodEnd = new Date(Date.now() - 60_000); // already ended
    const o = await paidOrg({ periodEnd });
    await renewals.renewalScan(new Date(), BATCH);
    const first = await renewals.collectScan(new Date(), BATCH);
    await renewals.collectScan(new Date(), BATCH);
    expect(first.noMethod).toBeGreaterThanOrEqual(1);
    const [invoice] = await invoicesOf(o.orgId);
    expect(invoice).toMatchObject({ status: 'OPEN' });
    expect(await prisma.payment.count({ where: { organizationId: o.orgId } })).toBe(0);
    const due = await prisma.outboxEvent.findMany({
      where: { organizationId: o.orgId, type: 'notification.requested' },
    });
    expect(
      due.filter((e) => (e.payload as { payload?: { type?: string } }).payload?.type === 'billing.invoice_payment_due'),
    ).toHaveLength(1);

    expect((await lifecycle.periodEndScan(new Date())).failed).toBe(0);
    expect((await subOf(o.subId)).status).toBe('ACTIVE'); // paid renewals are not auto-renewed by the period-end scan
    await lifecycle.graceScan(new Date());
    expect((await subOf(o.subId)).status).toBe('PAST_DUE');

    // the customer adds a method → next collection attempt succeeds and reactivates the subscription
    await prisma.billingCustomer.create({
      data: { organizationId: o.orgId, provider: 'STRIPE', providerCustomerId: `cus_${o.orgId}` },
    });
    await prisma.paymentMethod.create({
      data: {
        organizationId: o.orgId,
        provider: 'STRIPE',
        providerPaymentMethodId: `pm_${o.orgId}`,
        type: 'CARD',
        isDefault: true,
      },
    });
    await renewals.collectScan(new Date(), BATCH);
    expect((await invoicesOf(o.orgId))[0]).toMatchObject({ status: 'PAID' });
    const sub = await subOf(o.subId);
    expect(sub.status).toBe('ACTIVE');
    expect(sub.currentPeriodStart).toEqual(periodEnd);
  });

  it('failed charges are retried on the schedule (issue, +1, +3, +5 days) and never beyond 4 attempts', async () => {
    const o = await paidOrg({ periodEnd: new Date(Date.now() + 30 * 60_000), method: true });
    stripe.nextChargeStatus = 'failed';
    await renewals.renewalScan(new Date(), BATCH);
    const [invoice] = await invoicesOf(o.orgId);
    const due = invoice!.dueAt!;
    const attempts = () =>
      prisma.payment.findMany({ where: { organizationId: o.orgId }, orderBy: { createdAt: 'asc' } });

    await renewals.collectScan(new Date(), BATCH);
    expect(await attempts()).toHaveLength(1);
    await renewals.collectScan(new Date(), BATCH); // same moment: retry not due yet
    expect(await attempts()).toHaveLength(1);
    await renewals.collectScan(new Date(due.getTime() + 1 * DAY), BATCH);
    await renewals.collectScan(new Date(due.getTime() + 3 * DAY), BATCH);
    await renewals.collectScan(new Date(due.getTime() + 5 * DAY), BATCH);
    await renewals.collectScan(new Date(due.getTime() + 20 * DAY), BATCH); // exhausted
    const all = await attempts();
    expect(all.map((p) => [p.idempotencyKey, p.status, p.failureCode])).toEqual(
      [1, 2, 3, 4].map((n) => [`invoice:${invoice!.id}:attempt:${n}`, 'FAILED', 'card_declined']),
    );
    expect((await invoicesOf(o.orgId))[0]).toMatchObject({ status: 'OPEN' });
    const failed = await prisma.outboxEvent.findMany({
      where: { organizationId: o.orgId, type: 'notification.requested' },
    });
    expect(
      failed.filter((e) => (e.payload as { payload?: { type?: string } }).payload?.type === 'billing.payment_failed'),
    ).toHaveLength(4);
  });

  it('a scheduled downgrade is billed and applied at renewal (not by the period-end scan)', async () => {
    const periodEnd = new Date(Date.now() + 30 * 60_000);
    const o = await paidOrg({ plan: 'business', periodEnd, method: true, scheduled: 'starter' });
    await renewals.renewalScan(new Date(), BATCH);
    const [invoice] = await invoicesOf(o.orgId);
    expect(Number(invoice!.totalMinor)).toBe(1900); // starter, not business
    expect(invoice!.metadata).toMatchObject({ intent: { kind: 'renewal', planPriceId: await priceOf('starter') } });
    // period end passed: the lifecycle scan must not switch the plan without payment
    await lifecycle.periodEndScan(new Date(periodEnd.getTime() + 1000));
    expect((await subOf(o.subId)).plan.key).toBe('business');
    await renewals.collectScan(new Date(), BATCH);
    const sub = await subOf(o.subId);
    expect(sub).toMatchObject({ status: 'ACTIVE', scheduledPlanPriceId: null, scheduledChangeAt: null });
    expect(sub.plan.key).toBe('starter');
    expect(sub.planPriceId).toBe(await priceOf('starter'));
    expect(sub.currentPeriodStart).toEqual(periodEnd);
    const events = await prisma.outboxEvent.findMany({
      where: { organizationId: o.orgId, type: 'subscription.plan_changed' },
    });
    expect(events).toHaveLength(1);
  });

  it('reconciliation completes a stuck pending payment once and retries after provider errors', async () => {
    const o = await paidOrg({ periodEnd: new Date(Date.now() + 30 * 60_000) });
    await renewals.renewalScan(new Date(), BATCH);
    const [invoice] = await invoicesOf(o.orgId);
    const checkout = await payments.pay(
      o.orgId,
      invoice!.id,
      { provider: 'stripe' },
      { actor: { type: 'system' }, userEmail: 'x@example.test' },
    );
    const old = new Date(Date.now() - 30 * 60_000);
    await prisma.payment.update({ where: { id: checkout.paymentId }, data: { createdAt: old } });

    // fresh payments are left alone
    const fresh = await paidOrg({ periodEnd: new Date(Date.now() + 30 * 60_000) });
    await renewals.renewalScan(new Date(), BATCH);
    const [freshInvoice] = await invoicesOf(fresh.orgId);
    const freshPay = await payments.pay(
      fresh.orgId,
      freshInvoice!.id,
      { provider: 'stripe' },
      { actor: { type: 'system' }, userEmail: 'x@example.test' },
    );

    const ref = (await prisma.payment.findUniqueOrThrow({ where: { id: checkout.paymentId } })).providerReference!;
    stripe.failVerifyFor.add(ref);
    const failed = await renewals.reconcileScan(new Date(), { ...BATCH, minAgeMinutes: 10 });
    expect(failed.failed).toBeGreaterThanOrEqual(1);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: checkout.paymentId } })).status).toBe('PENDING');

    stripe.failVerifyFor.delete(ref);
    // the failed claim was handed back, so the very next scan retries it
    const ok = await renewals.reconcileScan(new Date(), { ...BATCH, minAgeMinutes: 10 });
    expect(ok.applied).toBeGreaterThanOrEqual(1);
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: checkout.paymentId } })).toMatchObject({
      status: 'SUCCEEDED',
    });
    expect((await invoicesOf(o.orgId))[0]).toMatchObject({ status: 'PAID' });
    expect((await subOf(o.subId)).currentPeriodStart.getTime()).toBe(invoice!.periodStart!.getTime());
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: freshPay.paymentId } })).status).toBe('PENDING');

    await renewals.reconcileScan(new Date(), { ...BATCH, minAgeMinutes: 10 });
    const events = await prisma.outboxEvent.findMany({ where: { organizationId: o.orgId, type: 'payment.succeeded' } });
    expect(events).toHaveLength(1);
  });
});
