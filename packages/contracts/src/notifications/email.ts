/**
 * Transactional email delivery (P3-2, ARCHITECTURE §9 `notifications` jobs).
 *
 * Producers (core-api: Better Auth callbacks, invitations) write a `notification.email_requested`
 * outbox event in the same transaction as their state change; the worker relays it to the
 * `events.notifications` queue where the core-domain consumer `notification.deliver-email` renders
 * the template and sends it through the `Mailer` port (SMTP adapter). Delivery is at-least-once with
 * inbox dedupe per event; `data` may carry one-time links and is scrubbed from the outbox row after
 * a successful send.
 */
export const EMAIL_TEMPLATES = {
  VERIFY_EMAIL: 'auth.verify-email',
  RESET_PASSWORD: 'auth.reset-password',
  ORGANIZATION_INVITATION: 'organization.invitation',
  NOTIFICATION: 'notification.generic',
} as const;

export type EmailTemplateKey = (typeof EMAIL_TEMPLATES)[keyof typeof EMAIL_TEMPLATES];

export interface EmailTemplateData {
  'auth.verify-email': { name: string; url: string; expiresInMinutes: number };
  'auth.reset-password': { name: string; url: string; expiresInMinutes: number };
  'organization.invitation': {
    organizationName: string;
    inviterName: string;
    url: string;
    expiresAt: string;
    message?: string;
  };
  /** In-app notification mirrored to email (P7-3); `url` is an absolute link when the notification has an action. */
  'notification.generic': { title: string; body: string; url?: string };
}

export interface EmailRequest<K extends EmailTemplateKey = EmailTemplateKey> {
  /** Lower-cased recipient address. */
  to: string;
  template: K;
  data: EmailTemplateData[K];
  /** BCP-47 locale for the template (only `en` in MVP). */
  locale?: string;
  /** `notification_deliveries.id` to update after sending (P7-3 notification emails only). */
  deliveryId?: string;
}

/** Consumer name (inbox) and job name of the delivery step. */
export const DELIVER_EMAIL_CONSUMER = 'notification.deliver-email' as const;

/** Value written over `payload.data` of a delivered email event (one-time links must not linger). */
export const SCRUBBED_EMAIL_DATA = '[delivered]' as const;
