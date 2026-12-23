/**
 * Notification catalog (P7-3): the notification types the system emits, the channels each supports and the
 * request/view shapes of `/me/notifications*`. A type's default is "enabled" on every supported channel;
 * users override per (type, channel) in `notification_preferences`. No type is marked security-critical in
 * the docs, so every supported channel can be disabled.
 */
import { z } from 'zod';

import { CURSOR_LIMIT_DEFAULT, CURSOR_LIMIT_MAX } from '../api/pagination.js';

export const NOTIFICATION_CHANNELS = ['in_app', 'email'] as const;
export type NotificationChannelKey = (typeof NOTIFICATION_CHANNELS)[number];

export interface NotificationTypeDefinition {
  key: string;
  label: string;
  description: string;
  /** Channels this type can be delivered on (others are not offered nor accepted in preferences). */
  channels: readonly NotificationChannelKey[];
}

const BOTH = NOTIFICATION_CHANNELS;

export const NOTIFICATION_TYPES: readonly NotificationTypeDefinition[] = [
  {
    key: 'billing.invoice_payment_due',
    label: 'Invoice payment due',
    description: 'An invoice is about to fall due.',
    channels: BOTH,
  },
  {
    key: 'billing.payment_failed',
    label: 'Payment failed',
    description: 'A payment for your organization failed.',
    channels: BOTH,
  },
  {
    key: 'billing.payment_overdue',
    label: 'Payment overdue',
    description: 'A subscription payment is overdue.',
    channels: BOTH,
  },
  {
    key: 'billing.subscription_suspended',
    label: 'Subscription suspended',
    description: 'A subscription was suspended for non-payment.',
    channels: BOTH,
  },
  { key: 'billing.trial_ended', label: 'Trial ended', description: 'A subscription trial ended.', channels: BOTH },
  {
    key: 'membership.removed',
    label: 'Removed from an organization',
    description: 'You were removed from an organization.',
    channels: BOTH,
  },
  // the invitation email itself is always sent by the invitation flow; only the in-app entry is optional
  {
    key: 'invitation.received',
    label: 'Invitation received',
    description: 'You were invited to an organization.',
    channels: ['in_app'],
  },
];

const BY_KEY = new Map(NOTIFICATION_TYPES.map((t) => [t.key, t]));
export const getNotificationType = (key: string): NotificationTypeDefinition | undefined => BY_KEY.get(key);

export const notificationTypeKeySchema = z.enum(NOTIFICATION_TYPES.map((t) => t.key) as [string, ...string[]]);

export const notificationPreferenceSchema = z
  .strictObject({
    type: notificationTypeKeySchema,
    channel: z.enum(NOTIFICATION_CHANNELS),
    enabled: z.boolean(),
  })
  .refine((p) => getNotificationType(p.type)?.channels.includes(p.channel), {
    message: 'channel is not supported by this notification type',
    path: ['channel'],
  });

/** PUT /me/notification-preferences */
export const updateNotificationPreferencesSchema = z.strictObject({
  preferences: z.array(notificationPreferenceSchema).min(1).max(50),
});
export type UpdateNotificationPreferences = z.infer<typeof updateNotificationPreferencesSchema>;

/** GET /me/notifications [cursor] */
export const listNotificationsQuerySchema = z.strictObject({
  unread: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  organizationId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(CURSOR_LIMIT_MAX).default(CURSOR_LIMIT_DEFAULT),
  cursor: z.string().min(1).max(512).optional(),
});
export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;

/** GET unread-count */
export const unreadCountQuerySchema = z.strictObject({ organizationId: z.uuid().optional() });
/** POST read-all */
export const readAllBodySchema = z.strictObject({ organizationId: z.uuid().optional() });

export interface NotificationView {
  id: string;
  organizationId: string | null;
  type: string;
  title: string;
  body: string;
  actionUrl: string | null;
  data: Record<string, unknown> | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationPreferenceView {
  type: string;
  channel: NotificationChannelKey;
  enabled: boolean;
  label: string;
}
