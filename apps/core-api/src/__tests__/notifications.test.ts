import { EVENT_TYPES, type IntegrationEvent, updateNotificationPreferencesSchema } from '@nexuscore/contracts';

import { mapEventToNotification } from '../modules/notifications/domain/event-mapping.js';
import { isChannelEnabled, supportsChannel } from '../modules/notifications/domain/preferences.js';
import { renderEmail } from '../modules/notifications/domain/email-templates.js';

const ev = (
  type: string,
  payload: Record<string, unknown>,
  organizationId: string | null = 'o1',
): IntegrationEvent => ({
  id: 'e1',
  type,
  version: 1,
  source: 'core-api',
  organizationId,
  occurredAt: '',
  traceparent: null,
  actor: { type: 'system' },
  payload,
});

describe('event → notification mapping (P7-3)', () => {
  it('maps billing notification.requested, dropping external action urls and unknown channels', () => {
    const d = mapEventToNotification(
      ev(EVENT_TYPES.NOTIFICATION_REQUESTED, {
        recipients: { kind: 'billing_contacts' },
        type: 'billing.payment_failed',
        title: 'T',
        body: 'B',
        actionUrl: 'https://evil.test',
        channels: ['in_app', 'sms', 'email'],
      }),
    );
    expect(d).toMatchObject({
      type: 'billing.payment_failed',
      actionUrl: null,
      channels: ['in_app', 'email'],
      recipients: { kind: 'billing_contacts' },
    });
    expect(mapEventToNotification(ev(EVENT_TYPES.NOTIFICATION_REQUESTED, { type: 'x' }))).toBeNull();
    expect(
      mapEventToNotification(
        ev(EVENT_TYPES.NOTIFICATION_REQUESTED, {
          recipients: { kind: 'billing_contacts' },
          type: 't',
          title: 'T',
          body: '',
          channels: [],
        }),
      ),
    ).toBeNull();
  });

  it('maps membership.removed (not "left") and invitation.created', () => {
    const removed = mapEventToNotification(
      ev(EVENT_TYPES.MEMBERSHIP_REMOVED, { membershipId: 'm', userId: 'u1', reason: 'removed' }),
      { organizationName: 'Acme' },
    );
    expect(removed).toMatchObject({
      type: 'membership.removed',
      recipients: { kind: 'users', userIds: ['u1'], activeMembersOnly: false },
    });
    expect(removed!.title).toContain('Acme');
    expect(
      mapEventToNotification(ev(EVENT_TYPES.MEMBERSHIP_REMOVED, { membershipId: 'm', userId: 'u1', reason: 'left' })),
    ).toBeNull();
    const invited = mapEventToNotification(
      ev(EVENT_TYPES.INVITATION_CREATED, { invitationId: 'i', email: 'A@X.test' }),
    );
    expect(invited).toMatchObject({
      type: 'invitation.received',
      channels: ['in_app'],
      recipients: { kind: 'emails', emails: ['a@x.test'] },
    });
    expect(mapEventToNotification(ev(EVENT_TYPES.USER_UPDATED, {}))).toBeNull();
  });
});

describe('preferences resolution', () => {
  it('exact row beats channel default beats enabled', () => {
    expect(isChannelEnabled('t', 'email', [])).toBe(true);
    expect(isChannelEnabled('t', 'email', [{ type: '*', channel: 'email', enabled: false }])).toBe(false);
    expect(
      isChannelEnabled('t', 'email', [
        { type: '*', channel: 'email', enabled: false },
        { type: 't', channel: 'email', enabled: true },
      ]),
    ).toBe(true);
    expect(isChannelEnabled('t', 'in_app', [{ type: 't', channel: 'email', enabled: false }])).toBe(true);
  });

  it('catalog channel support; invalid preference rejected', () => {
    expect(supportsChannel('invitation.received', 'email')).toBe(false);
    expect(supportsChannel('billing.payment_failed', 'email')).toBe(true);
    expect(supportsChannel('unknown.type', 'email')).toBe(true);
    const ok = updateNotificationPreferencesSchema.safeParse({
      preferences: [{ type: 'billing.payment_failed', channel: 'email', enabled: false }],
    });
    expect(ok.success).toBe(true);
    for (const preferences of [
      [{ type: 'invitation.received', channel: 'email', enabled: false }],
      [{ type: 'nope', channel: 'email', enabled: false }],
      [],
    ])
      expect(updateNotificationPreferencesSchema.safeParse({ preferences }).success).toBe(false);
  });

  it('renders the generic notification email (escaped, optional link)', () => {
    const withLink = renderEmail('notification.generic', {
      title: 'Hi',
      body: '<b>x</b>',
      url: 'https://x.test/billing',
    });
    expect(withLink.subject).toBe('Hi');
    expect(withLink.html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(withLink.text).toContain('https://x.test/billing');
    expect(renderEmail('notification.generic', { title: 'Hi', body: 'b' }).html).not.toContain('<a href');
  });
});
