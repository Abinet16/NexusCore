/**
 * Milestone M1 end-to-end over real processes (docs/DEVELOPMENT-ROADMAP.md §M1, ADR-0015):
 *   core-api (child process, dist) ── outbox ──▶ worker (in-process: relays + consumers) ──▶ Mailpit / billing
 *
 *   1. sign up → `notification.email_requested` relayed to `events.notifications` → `notification.deliver-email`
 *      → verification email in Mailpit (exactly one; outbox payload scrubbed)
 *   2. verify (link from the email) → session → POST /api/v1/orgs (owner membership + audit + outbox)
 *   3. `organization.created` relayed to `events.billing` → `billing.org-provisioning` creates the billing
 *      account + the free-plan subscription EXACTLY once, even when the event is delivered again.
 * Requires Compose Postgres (migrated + seeded), Redis, Mailpit and a built core-api (`pnpm build`).
 */
import { randomUUID } from 'node:crypto';

import { BILLING_DB, type BillingDbClient, ORG_PROVISIONING_CONSUMER } from '@nexuscore/billing-service/domain';
import type { IntegrationEvent } from '@nexuscore/contracts';
import { CORE_DB, type CoreDbClient } from '@nexuscore/core-api/domain';

import type { ConsumerOutcome } from '../events/domain-event-consumer.js';
import { QueueRegistry } from '../queues/queue-registry.js';
import { EVENT_JOB_OPTIONS, type EventJobData } from '../queues/queues.js';
import {
  Browser,
  type CoreApiProcess,
  firstUrl,
  mailsTo,
  startCoreApiProcess,
  startWorker,
  type TestWorker,
  waitFor,
} from './support/harness.js';

const PASSWORD = 'correct-horse-battery-staple';

describe('M1: sign up → verify → create org → billing account provisioned once (integration)', () => {
  let core: CoreApiProcess;
  let worker: TestWorker;
  let coreDb: CoreDbClient;
  let billingDb: BillingDbClient;
  let organizationId: string | undefined;

  beforeAll(async () => {
    [core, worker] = await Promise.all([startCoreApiProcess(), startWorker()]);
    coreDb = worker.app.get(CORE_DB);
    billingDb = worker.app.get(BILLING_DB);
  }, 60_000);

  afterAll(async () => {
    await Promise.all([core?.stop(), worker?.close()]);
  });

  it('runs the whole chain across core-api, the worker, Mailpit and the billing schema', async () => {
    const email = `m1-${randomUUID().slice(0, 8)}@example.test`;
    const browser = new Browser(core.base, core.appUrl);

    // 1. sign up → verification email delivered by the worker
    const signUp = await browser.request<{ user: { id: string } }>('POST', '/api/auth/sign-up/email', {
      email,
      password: PASSWORD,
      name: 'Milestone One',
      callbackURL: '/select-organization',
    });
    expect(signUp.status).toBe(200);
    const userId = signUp.body.user.id;
    const [mail] = await waitFor('verification email in Mailpit', async () => {
      const mails = await mailsTo(email);
      return mails.length ? mails : undefined;
    });
    expect(mail!.subject).toBe('Verify your email for NexusCore');
    const emailEvent = await coreDb.outboxEvent.findFirstOrThrow({
      where: { type: 'notification.email_requested', aggregateId: userId },
    });
    expect(emailEvent.status).toBe('DISPATCHED');
    expect((emailEvent.payload as { payload: { data: unknown } }).payload.data).toBe('[delivered]');
    expect(
      await coreDb.inboxEvent.count({ where: { eventId: emailEvent.id, consumer: 'notification.deliver-email' } }),
    ).toBe(1);

    // 2. verify → session → create organization
    const link = firstUrl(mail!.text);
    const verify = await browser.request('GET', `${link.pathname}${link.search}`);
    expect(verify.status).toBe(302);
    const me = await browser.request<{ data: { emailVerified: boolean } }>('GET', '/api/v1/me');
    expect(me.status).toBe(200);
    expect(me.body.data.emailVerified).toBe(true);

    const created = await browser.request<{ data: { id: string; name: string } }>('POST', '/api/v1/orgs', {
      name: `M1 Org ${randomUUID().slice(0, 6)}`,
    });
    expect(created.status).toBe(201);
    organizationId = created.body.data.id;
    const orgs = await browser.request<{ data: { id: string; roles: { key: string }[] }[] }>(
      'GET',
      '/api/v1/me/organizations',
    );
    expect(orgs.body.data).toEqual([
      expect.objectContaining({ id: organizationId, roles: [expect.objectContaining({ key: 'owner' })] }),
    ]);
    expect(await coreDb.auditLog.count({ where: { organizationId, action: 'organization.created' } })).toBe(1);

    // 3. organization.created → worker → billing account + free subscription
    const account = await waitFor(
      'billing account provisioned',
      async () => (await billingDb.billingAccount.findUnique({ where: { organizationId } })) ?? undefined,
    );
    expect(account.entitlementsVersion).toBe(1);
    expect(account.organizationName).toBe(created.body.data.name);
    const subscriptions = await billingDb.subscription.findMany({
      where: { organizationId },
      include: { plan: true, planPrice: true },
    });
    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0]).toMatchObject({ status: 'ACTIVE', currency: 'USD', cancelAtPeriodEnd: false });
    expect(subscriptions[0]!.plan.key).toBe('free');
    expect(subscriptions[0]!.planPrice.amountMinor).toBe(0n);
    expect(
      await billingDb.subscriptionEvent.count({ where: { organizationId, toStatus: 'ACTIVE', fromStatus: null } }),
    ).toBe(1);
    const billingEvents = await billingDb.outboxEvent.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'asc' },
    });
    expect(billingEvents.map((e) => e.type).sort()).toEqual([
      'audit.record_requested',
      'entitlements.changed',
      'subscription.status_changed',
    ]);

    // 4. redelivery of the same organization.created (replay as a new job) → inbox says duplicate, nothing new
    const orgEvent = await coreDb.outboxEvent.findFirstOrThrow({
      where: { organizationId, type: 'organization.created' },
    });
    await waitFor('organization.created dispatched', async () =>
      (await coreDb.outboxEvent.findUnique({ where: { id: orgEvent.id } }))?.status === 'DISPATCHED' ? true : undefined,
    );
    const event = orgEvent.payload as unknown as IntegrationEvent;
    const queue = worker.app.get(QueueRegistry).get('events.billing');
    const data: EventJobData = { event, traceparent: event.traceparent, organizationId: organizationId! };
    const dup = await queue.add(event.type, data, { ...EVENT_JOB_OPTIONS, jobId: `${event.id}-replay` });
    const outcome = await waitFor('replayed job completed', async () => {
      const job = await queue.getJob(dup.id!);
      return job && (await job.getState()) === 'completed' ? (job.returnvalue as ConsumerOutcome) : undefined;
    });
    expect(outcome).toEqual({ [ORG_PROVISIONING_CONSUMER]: 'duplicate' });
    expect(await billingDb.billingAccount.count({ where: { organizationId } })).toBe(1);
    expect(await billingDb.subscription.count({ where: { organizationId } })).toBe(1);
    expect(
      await billingDb.inboxEvent.count({ where: { eventId: event.id, consumer: ORG_PROVISIONING_CONSUMER } }),
    ).toBe(1);
  }, 90_000);
});
