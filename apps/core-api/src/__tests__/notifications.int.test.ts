/** P7-3 — notifications API, preferences, event → notification consumer and email delivery tracking; P7-2 signup gate. */
import { randomUUID } from 'node:crypto';

import { DELIVER_EMAIL_CONSUMER, EVENT_TYPES, type IntegrationEvent } from '@nexuscore/contracts';
import { consumeOnce } from '@nexuscore/service-kit';

import { createNotificationIngestHandler } from '../modules/notifications/events/notification-ingest.handler.js';
import { createDeliverEmailHandler } from '../modules/notifications/events/deliver-email.handler.js';
import type { Mailer } from '../modules/notifications/domain/mailer.js';
import { addMember, cleanupOrgs, createOrg, type TestOrg } from './support/rbac.js';
import {
  createVerifiedUser,
  deliverPendingEmails,
  HttpClient,
  PASSWORD,
  startCoreApi,
  type TestCoreApi,
  uniqueEmail,
  waitForEmail,
} from './support/test-app.js';

type List = {
  data: { id: string; type: string; readAt: string | null; title: string }[];
  meta: { pagination: { nextCursor: string | null } };
};

describe('notifications (P7-3)', () => {
  let api: TestCoreApi;
  const orgIds: string[] = [];
  const handler = createNotificationIngestHandler({ appUrl: 'http://app.test' });

  beforeAll(async () => {
    api = await startCoreApi();
  });
  afterAll(async () => {
    await cleanupOrgs(api, orgIds);
    await api.close();
  });

  async function newOrg(label: string): Promise<TestOrg> {
    const org = await createOrg(api, label);
    orgIds.push(org.orgId);
    return org;
  }
  const event = (
    orgId: string,
    type: string,
    payload: Record<string, unknown>,
    source = 'billing-service',
  ): IntegrationEvent => ({
    id: randomUUID(),
    type,
    version: 1,
    source: source as never,
    organizationId: orgId,
    occurredAt: new Date().toISOString(),
    traceparent: null,
    actor: { type: 'system' },
    payload,
  });
  const ingest = (e: IntegrationEvent) => consumeOnce(api.prisma, e, handler.consumer, (tx) => handler.handle(e, tx));
  const billingEvent = (orgId: string, userIds?: string[], title = 'Payment failed') =>
    event(orgId, EVENT_TYPES.NOTIFICATION_REQUESTED, {
      recipients: userIds ? { kind: 'users', userIds } : { kind: 'billing_contacts' },
      type: 'billing.payment_failed',
      title,
      body: 'Update your card.',
      actionUrl: '/billing',
      channels: ['in_app', 'email'],
    });

  it('list / unread filter / count / mark one / read-all, newest first with cursor', async () => {
    const org = await newOrg('n-list');
    for (let i = 0; i < 3; i++) await ingest(billingEvent(org.orgId, [org.owner.userId], `N${i}`));
    const owner = org.owner.client;

    const page1 = await owner.get<List>('/api/v1/me/notifications?limit=2');
    expect(page1.status).toBe(200);
    expect(page1.body.data.map((n) => n.title)).toEqual(['N2', 'N1']);
    const cursor = page1.body.meta.pagination.nextCursor!;
    expect(cursor).toBeTruthy();
    const page2 = await owner.get<List>(`/api/v1/me/notifications?limit=2&cursor=${cursor}`);
    expect(page2.body.data.map((n) => n.title)).toEqual(['N0']);
    expect(page2.body.meta.pagination.nextCursor).toBeNull();
    expect((await owner.get('/api/v1/me/notifications?cursor=garbage')).status).toBe(400);

    const count = async (q = '') =>
      (await owner.get<{ data: { count: number } }>(`/api/v1/me/notifications/unread-count${q}`)).body.data.count;
    expect(await count()).toBe(3);
    expect(await count(`?organizationId=${randomUUID()}`)).toBe(0);

    expect((await owner.post(`/api/v1/me/notifications/${page1.body.data[0]!.id}/read`)).status).toBe(204);
    expect(await count()).toBe(2);
    const unread = await owner.get<List>('/api/v1/me/notifications?unread=true');
    expect(unread.body.data).toHaveLength(2);
    expect((await owner.post(`/api/v1/me/notifications/${page1.body.data[0]!.id}/read`)).status).toBe(204); // idempotent
    expect((await owner.post(`/api/v1/me/notifications/${randomUUID()}/read`)).status).toBe(404);

    expect((await owner.post('/api/v1/me/notifications/read-all', { organizationId: org.orgId })).status).toBe(204);
    expect(await count()).toBe(0);
    expect((await new HttpClient(api.base, api.config.APP_URL).get('/api/v1/me/notifications')).status).toBe(401);
  });

  it('is isolated per user: lists, counts, read and read-all never touch another user', async () => {
    const org = await newOrg('n-iso');
    const member = await addMember(api, org, 'n-iso-m', ['member']);
    await ingest(billingEvent(org.orgId, [org.owner.userId, member.userId], 'Shared'));
    const ownerList = await org.owner.client.get<List>('/api/v1/me/notifications');
    const memberList = await member.client.get<List>('/api/v1/me/notifications');
    const ownerNotifId = ownerList.body.data[0]!.id;
    expect(memberList.body.data.map((n) => n.id)).not.toContain(ownerNotifId);

    expect((await member.client.post(`/api/v1/me/notifications/${ownerNotifId}/read`)).status).toBe(404);
    await member.client.post('/api/v1/me/notifications/read-all', {});
    expect(
      (await org.owner.client.get<{ data: { count: number } }>('/api/v1/me/notifications/unread-count')).body.data
        .count,
    ).toBe(1);
    expect((await api.prisma.notification.findUniqueOrThrow({ where: { id: ownerNotifId } })).readAt).toBeNull();
  });

  it('preferences: defaults, update, validation; disabled email is SKIPPED, enabled email is delivered and tracked', async () => {
    const org = await newOrg('n-pref');
    const member = await addMember(api, org, 'n-pref-m', ['billing_manager']);
    const prefs = await member.client.get<{ data: { type: string; channel: string; enabled: boolean }[] }>(
      '/api/v1/me/notification-preferences',
    );
    expect(prefs.status).toBe(200);
    expect(prefs.body.data.every((p) => p.enabled)).toBe(true);
    expect(prefs.body.data.find((p) => p.type === 'invitation.received' && p.channel === 'email')).toBeUndefined();

    const bad = await member.client.put('/api/v1/me/notification-preferences', {
      preferences: [{ type: 'invitation.received', channel: 'email', enabled: false }],
    });
    expect(bad.status).toBe(400);
    const put = await member.client.put<{ data: { type: string; channel: string; enabled: boolean }[] }>(
      '/api/v1/me/notification-preferences',
      {
        preferences: [{ type: 'billing.payment_failed', channel: 'email', enabled: false }],
      },
    );
    expect(put.status).toBe(200);
    expect(put.body.data.find((p) => p.type === 'billing.payment_failed' && p.channel === 'email')!.enabled).toBe(
      false,
    );
    expect(put.body.data.find((p) => p.type === 'billing.payment_failed' && p.channel === 'in_app')!.enabled).toBe(
      true,
    );

    const e = billingEvent(org.orgId, undefined, 'Pay now');
    expect((await ingest(e)).status).toBe('processed');
    expect((await ingest(e)).status).toBe('duplicate');

    const memberRow = await api.prisma.notification.findFirstOrThrow({
      where: { userId: member.userId, title: 'Pay now' },
      include: { deliveries: true },
    });
    expect(memberRow.archivedAt).toBeNull();
    expect(memberRow.deliveries.map((d) => `${d.channel}:${d.status}`).sort()).toEqual([
      'EMAIL:SKIPPED',
      'IN_APP:SENT',
    ]);
    const ownerRow = await api.prisma.notification.findFirstOrThrow({
      where: { userId: org.owner.userId, title: 'Pay now' },
      include: { deliveries: true },
    });
    expect(ownerRow.deliveries.map((d) => `${d.channel}:${d.status}`).sort()).toEqual(['EMAIL:PENDING', 'IN_APP:SENT']);
    expect(await api.prisma.notification.count({ where: { userId: member.userId, title: 'Pay now' } })).toBe(1);

    // only the owner's email was enqueued
    expect(
      await api.prisma.outboxEvent.count({
        where: {
          type: 'notification.email_requested',
          aggregateType: 'notification',
          payload: { path: ['payload', 'to'], equals: member.email },
        },
      }),
    ).toBe(0);
    expect(await deliverPendingEmails(api.prisma, org.owner.email)).toBe(1);
    const mail = await waitForEmail(org.owner.email, /Pay now/);
    expect(mail.text).toContain('http://app.test/billing');
    const delivery = await api.prisma.notificationDelivery.findFirstOrThrow({
      where: { notificationId: ownerRow.id, channel: 'EMAIL' },
    });
    expect(delivery).toMatchObject({ status: 'SENT', attempts: 1, lastError: null });
    expect(delivery.sentAt).not.toBeNull();
  });

  it('in-app disabled but email enabled: row is archived (not listed) and email still delivered; all disabled: nothing stored', async () => {
    const org = await newOrg('n-arch');
    const owner = org.owner;
    await owner.client.put('/api/v1/me/notification-preferences', {
      preferences: [{ type: 'billing.payment_failed', channel: 'in_app', enabled: false }],
    });
    await ingest(billingEvent(org.orgId, [owner.userId], 'Quiet'));
    const row = await api.prisma.notification.findFirstOrThrow({
      where: { userId: owner.userId, title: 'Quiet' },
      include: { deliveries: true },
    });
    expect(row.archivedAt).not.toBeNull();
    expect(row.deliveries.map((d) => `${d.channel}:${d.status}`).sort()).toEqual(['EMAIL:PENDING', 'IN_APP:SKIPPED']);
    expect((await owner.client.get<List>('/api/v1/me/notifications')).body.data).toHaveLength(0);

    await owner.client.put('/api/v1/me/notification-preferences', {
      preferences: [{ type: 'billing.payment_failed', channel: 'email', enabled: false }],
    });
    await ingest(billingEvent(org.orgId, [owner.userId], 'Nothing'));
    expect(await api.prisma.notification.count({ where: { userId: owner.userId, title: 'Nothing' } })).toBe(0);
  });

  it('email failure is recorded on the delivery row (FAILED, attempts, last error) and a retry marks it SENT', async () => {
    const org = await newOrg('n-fail');
    await ingest(billingEvent(org.orgId, [org.owner.userId], 'Flaky'));
    const notification = await api.prisma.notification.findFirstOrThrow({
      where: { userId: org.owner.userId, title: 'Flaky' },
    });
    const outbox = await api.prisma.outboxEvent.findFirstOrThrow({
      where: { type: 'notification.email_requested', aggregateId: notification.id },
    });
    const e = outbox.payload as unknown as IntegrationEvent;
    const failing: Mailer = { send: () => Promise.reject(new Error('smtp down')), close: () => Promise.resolve() };
    const failHandler = createDeliverEmailHandler(failing, api.prisma);
    await expect(consumeOnce(api.prisma, e, DELIVER_EMAIL_CONSUMER, (tx) => failHandler.handle(e, tx))).rejects.toThrow(
      'smtp down',
    );
    let d = await api.prisma.notificationDelivery.findFirstOrThrow({
      where: { notificationId: notification.id, channel: 'EMAIL' },
    });
    expect(d).toMatchObject({ status: 'FAILED', attempts: 1, lastError: 'smtp down' });

    const sent: string[] = [];
    const ok: Mailer = {
      send: (m) => (sent.push(m.subject), Promise.resolve({ messageId: 'x' })),
      close: () => Promise.resolve(),
    };
    const okHandler = createDeliverEmailHandler(ok, api.prisma);
    await consumeOnce(api.prisma, e, DELIVER_EMAIL_CONSUMER, (tx) => okHandler.handle(e, tx));
    d = await api.prisma.notificationDelivery.findFirstOrThrow({
      where: { notificationId: notification.id, channel: 'EMAIL' },
    });
    expect(d).toMatchObject({ status: 'SENT', attempts: 2, lastError: null });
    expect(sent).toEqual(['Flaky']);
  });

  it('core events: membership.removed notifies the removed user; invitation.created notifies an existing invitee in-app only', async () => {
    const org = await newOrg('n-core');
    const gone = await addMember(api, org, 'n-core-gone', ['member']);
    const removed = event(
      org.orgId,
      EVENT_TYPES.MEMBERSHIP_REMOVED,
      { membershipId: gone.membershipId, userId: gone.userId, reason: 'removed' },
      'core-api',
    );
    await ingest(removed);
    const list = await gone.client.get<List>('/api/v1/me/notifications');
    expect(list.body.data.map((n) => n.type)).toEqual(['membership.removed']);
    const left = event(
      org.orgId,
      EVENT_TYPES.MEMBERSHIP_REMOVED,
      { membershipId: gone.membershipId, userId: gone.userId, reason: 'left' },
      'core-api',
    );
    await ingest(left);
    expect(await api.prisma.notification.count({ where: { userId: gone.userId, type: 'membership.removed' } })).toBe(1);

    const invitee = await createVerifiedUser(api, 'n-core-invitee');
    const invited = event(
      org.orgId,
      EVENT_TYPES.INVITATION_CREATED,
      { invitationId: randomUUID(), email: invitee.email, roleKeys: ['member'], expiresAt: new Date().toISOString() },
      'core-api',
    );
    await ingest(invited);
    const row = await api.prisma.notification.findFirstOrThrow({
      where: { userId: invitee.userId },
      include: { deliveries: true },
    });
    expect(row.type).toBe('invitation.received');
    expect(row.deliveries.map((d) => `${d.channel}:${d.status}`)).toEqual(['IN_APP:SENT']);
    // unknown email: nothing happens
    await ingest(
      event(
        org.orgId,
        EVENT_TYPES.INVITATION_CREATED,
        { invitationId: randomUUID(), email: uniqueEmail('nobody'), roleKeys: [], expiresAt: '' },
        'core-api',
      ),
    );
  });

  describe('platform.signup_enabled', () => {
    let previous: { value: unknown } | null = null;
    beforeAll(async () => {
      previous = await api.prisma.platformSetting.findUnique({ where: { key: 'platform.signup_enabled' } });
    });
    afterAll(async () => {
      await api.prisma.platformSetting.deleteMany({ where: { key: 'platform.signup_enabled' } });
      if (previous)
        await api.prisma.platformSetting.create({
          data: { key: 'platform.signup_enabled', value: previous.value as never },
        });
    });
    const setSignup = (value: boolean) =>
      api.prisma.platformSetting.upsert({
        where: { key: 'platform.signup_enabled' },
        create: { key: 'platform.signup_enabled', value },
        update: { value },
      });
    const signUp = (email: string) =>
      new HttpClient(api.base, api.config.APP_URL).post<{ code?: string; user?: { id: string } }>(
        '/api/auth/sign-up/email',
        { email, password: PASSWORD, name: 'New User' },
      );

    it('disabled → 403 SIGNUP_DISABLED (nothing created); existing users sign in; invitees may register; enabled → works', async () => {
      const existing = await createVerifiedUser(api, 'signup-existing');
      const org = await newOrg('signup-inv');
      const inviteeEmail = uniqueEmail('invitee');
      const roleId = (await api.prisma.role.findFirstOrThrow({ where: { key: 'member', organizationId: null } })).id;
      expect(
        (await org.owner.client.post(`${org.base}/invitations`, { email: inviteeEmail, roleIds: [roleId] })).status,
      ).toBe(201);
      await setSignup(false);

      const blockedEmail = uniqueEmail('blocked');
      const blocked = await signUp(blockedEmail);
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe('SIGNUP_DISABLED');
      expect(await api.prisma.user.count({ where: { email: blockedEmail.toLowerCase() } })).toBe(0);

      const again = new HttpClient(api.base, api.config.APP_URL);
      expect((await again.post('/api/auth/sign-in/email', { email: existing.email, password: PASSWORD })).status).toBe(
        200,
      );

      expect((await signUp(inviteeEmail)).status).toBe(200);

      await setSignup(true);
      expect((await signUp(uniqueEmail('open'))).status).toBe(200);
    });
  });
});
