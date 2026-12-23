/**
 * Event → notification mapping (P7-3) — the single place that decides which integration events notify whom.
 * Pure: no I/O; the ingest consumer resolves recipients and applies preferences.
 *
 *   notification.requested (billing)  → as requested by billing (type/title/body/recipients/channels)
 *   membership.removed (reason=removed) → `membership.removed` to the removed user (in-app + email)
 *   invitation.created                → `invitation.received` (in-app only) to the invitee if they already have
 *                                       an account; the invitation email itself is sent by the invitation flow
 * Not mapped: role changes (core emits only the org-wide `authorization.changed`, which names no user).
 */
import {
  EVENT_TYPES,
  type IntegrationEvent,
  type InvitationCreatedEvent,
  type MembershipRemovedEvent,
  type NotificationChannelKey,
  NOTIFICATION_CHANNELS,
  type NotificationRequestedEvent,
} from '@nexuscore/contracts';

export type NotificationRecipients =
  | { kind: 'billing_contacts' }
  /** Explicit users; `activeMembersOnly` restricts to active members of the event's organization. */
  | { kind: 'users'; userIds: string[]; activeMembersOnly: boolean }
  /** Existing accounts by (lower-cased) email, regardless of membership (invitees). */
  | { kind: 'emails'; emails: string[] };

export interface NotificationDraft {
  type: string;
  title: string;
  body: string;
  /** Relative in-app path (`/…`), never an absolute URL. */
  actionUrl: string | null;
  data: Record<string, unknown> | null;
  channels: NotificationChannelKey[];
  recipients: NotificationRecipients;
}

export interface MappingContext {
  organizationName?: string | null;
}

/** Events the ingest consumer subscribes to. */
export const NOTIFYING_EVENT_TYPES = [
  EVENT_TYPES.NOTIFICATION_REQUESTED,
  EVENT_TYPES.MEMBERSHIP_REMOVED,
  EVENT_TYPES.INVITATION_CREATED,
] as const;

const safeActionUrl = (value: unknown): string | null =>
  typeof value === 'string' && /^\/(?!\/)/.test(value) ? value.slice(0, 500) : null;

export function mapEventToNotification(
  event: IntegrationEvent,
  context: MappingContext = {},
): NotificationDraft | null {
  const org = context.organizationName?.trim() || 'an organization';
  switch (event.type) {
    case EVENT_TYPES.NOTIFICATION_REQUESTED: {
      const p = event.payload as Partial<NotificationRequestedEvent['payload']>;
      if (!event.organizationId || !p?.recipients || typeof p.type !== 'string' || typeof p.title !== 'string')
        return null;
      const channels = (Array.isArray(p.channels) ? p.channels : []).filter((c): c is NotificationChannelKey =>
        (NOTIFICATION_CHANNELS as readonly string[]).includes(c),
      );
      if (channels.length === 0) return null;
      const recipients: NotificationRecipients | null =
        p.recipients.kind === 'billing_contacts'
          ? { kind: 'billing_contacts' }
          : p.recipients.kind === 'users' && Array.isArray(p.recipients.userIds)
            ? { kind: 'users', userIds: p.recipients.userIds, activeMembersOnly: true }
            : null;
      if (!recipients) return null;
      return {
        type: p.type.slice(0, 100),
        title: p.title.slice(0, 200),
        body: String(p.body ?? '').slice(0, 2000),
        actionUrl: safeActionUrl(p.actionUrl),
        data: p.data ?? null,
        channels: [...new Set(channels)],
        recipients,
      };
    }
    case EVENT_TYPES.MEMBERSHIP_REMOVED: {
      const p = event.payload as Partial<MembershipRemovedEvent['payload']>;
      if (!event.organizationId || p?.reason !== 'removed' || typeof p.userId !== 'string') return null;
      return {
        type: 'membership.removed',
        title: `You were removed from ${org}`,
        body: `Your access to ${org} has been removed.`,
        actionUrl: null,
        data: { membershipId: p.membershipId ?? null },
        channels: ['in_app', 'email'],
        recipients: { kind: 'users', userIds: [p.userId], activeMembersOnly: false },
      };
    }
    case EVENT_TYPES.INVITATION_CREATED: {
      const p = event.payload as Partial<InvitationCreatedEvent['payload']>;
      if (!event.organizationId || typeof p?.email !== 'string' || typeof p.invitationId !== 'string') return null;
      return {
        type: 'invitation.received',
        title: `You were invited to join ${org}`,
        body: `You have a pending invitation to ${org}. Use the link in the invitation email to accept it.`,
        actionUrl: null,
        data: { invitationId: p.invitationId },
        channels: ['in_app'],
        recipients: { kind: 'emails', emails: [p.email.toLowerCase()] },
      };
    }
    default:
      return null;
  }
}
