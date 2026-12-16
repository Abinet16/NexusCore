/**
 * Integration events (ADR-0010, ADR-0015). Produced via each service's transactional outbox,
 * relayed by the worker to per-consumer BullMQ queues, consumed idempotently (inbox).
 * Naming: `<aggregate>.<past_tense_verb>`; module events `<moduleId>.<event>`.
 */
import type { PaymentProviderKey } from '../billing/payment-provider.js';
import type { SubscriptionStatus, SubscriptionTransitionReason } from '../billing/subscription.js';
import type { OrganizationStatus } from '../auth/context.js';
import type { ServiceName } from '../internal/service-auth.js';
import type { EmailRequest } from '../notifications/email.js';

export interface IntegrationEvent<TType extends string = string, TPayload = Record<string, unknown>> {
  /** = outbox_events.id of the producer (inbox dedupe key). */
  id: string;
  type: TType;
  /** Payload schema version; consumers ignore unknown fields. */
  version: 1;
  source: ServiceName;
  organizationId: string | null;
  occurredAt: string;
  traceparent: string | null;
  actor: { type: 'user' | 'platform_admin' | 'system' | 'webhook'; userId?: string };
  requestId?: string;
  payload: TPayload;
}

/** Back-compat alias used by in-process handlers. */
export type DomainEvent<TType extends string = string, TPayload = Record<string, unknown>> = IntegrationEvent<
  TType,
  TPayload
>;

export const EVENT_TYPES = {
  // core-api
  ORGANIZATION_CREATED: 'organization.created',
  ORGANIZATION_UPDATED: 'organization.updated',
  ORGANIZATION_STATUS_CHANGED: 'organization.status_changed',
  ORGANIZATION_DELETED: 'organization.deleted',
  MEMBERSHIP_CREATED: 'membership.created',
  MEMBERSHIP_REMOVED: 'membership.removed',
  INVITATION_CREATED: 'invitation.created',
  INVITATION_ACCEPTED: 'invitation.accepted',
  AUTHORIZATION_CHANGED: 'authorization.changed',
  USER_UPDATED: 'user.updated',
  MODULE_INSTALLING: 'module.installing',
  MODULE_INSTALLED: 'module.installed',
  MODULE_ACTIVATED: 'module.activated',
  MODULE_DEACTIVATED: 'module.deactivated',
  MODULE_UNINSTALLED: 'module.uninstalled',
  // billing-service
  SUBSCRIPTION_STATUS_CHANGED: 'subscription.status_changed',
  SUBSCRIPTION_PLAN_CHANGED: 'subscription.plan_changed',
  ENTITLEMENTS_CHANGED: 'entitlements.changed',
  INVOICE_FINALIZED: 'invoice.finalized',
  INVOICE_PAID: 'invoice.paid',
  INVOICE_OVERDUE: 'invoice.overdue',
  PAYMENT_SUCCEEDED: 'payment.succeeded',
  PAYMENT_FAILED: 'payment.failed',
  PAYMENT_REFUNDED: 'payment.refunded',
  AUDIT_RECORD_REQUESTED: 'audit.record_requested',
  NOTIFICATION_REQUESTED: 'notification.requested',
  // core-api → worker (transactional email delivery, P3-2)
  NOTIFICATION_EMAIL_REQUESTED: 'notification.email_requested',
} as const;

export type EventType = (typeof EVENT_TYPES)[keyof typeof EVENT_TYPES];

// ---- payloads -----------------------------------------------------------------

export type OrganizationCreatedEvent = IntegrationEvent<
  'organization.created',
  { organizationId: string; name: string; slug: string; ownerUserId: string; ownerEmail: string }
>;
export type OrganizationUpdatedEvent = IntegrationEvent<
  'organization.updated',
  { organizationId: string; name: string; slug: string }
>;
export type OrganizationStatusChangedEvent = IntegrationEvent<
  'organization.status_changed',
  { organizationId: string; from: OrganizationStatus; to: OrganizationStatus; reason?: string }
>;
export type OrganizationDeletedEvent = IntegrationEvent<
  'organization.deleted',
  { organizationId: string; deletedAt: string }
>;
export type MembershipCreatedEvent = IntegrationEvent<
  'membership.created',
  { membershipId: string; userId: string; invitationId: string | null; roleKeys: string[] }
>;
export type MembershipRemovedEvent = IntegrationEvent<
  'membership.removed',
  { membershipId: string; userId: string; reason: 'removed' | 'left' }
>;
export type InvitationCreatedEvent = IntegrationEvent<
  'invitation.created',
  { invitationId: string; email: string; roleKeys: string[]; expiresAt: string }
>;
export type InvitationAcceptedEvent = IntegrationEvent<
  'invitation.accepted',
  { invitationId: string; membershipId: string; userId: string }
>;
export type AuthorizationChangedEvent = IntegrationEvent<
  'authorization.changed',
  { organizationId: string; authzVersion: number }
>;
export type UserUpdatedEvent = IntegrationEvent<'user.updated', { userId: string; email: string; name: string }>;
export type ModuleLifecycleEvent = IntegrationEvent<
  'module.installing' | 'module.installed' | 'module.activated' | 'module.deactivated' | 'module.uninstalled',
  { installationId: string; moduleKey: string; version: string; reason?: string }
>;

export type SubscriptionStatusChangedEvent = IntegrationEvent<
  'subscription.status_changed',
  {
    subscriptionId: string;
    planKey: string;
    from: SubscriptionStatus | null;
    to: SubscriptionStatus;
    reason: SubscriptionTransitionReason;
  }
>;
export type SubscriptionPlanChangedEvent = IntegrationEvent<
  'subscription.plan_changed',
  { subscriptionId: string; fromPlanKey: string; toPlanKey: string; effective: 'immediate' | 'period_end' }
>;
export type EntitlementsChangedEvent = IntegrationEvent<
  'entitlements.changed',
  { organizationId: string; version: number; lostFeatures: string[]; gainedFeatures: string[] }
>;
export type InvoiceEvent = IntegrationEvent<
  'invoice.finalized' | 'invoice.paid' | 'invoice.overdue',
  {
    invoiceId: string;
    number: string | null;
    totalMinor: number;
    amountDueMinor: number;
    currency: string;
    dueAt: string | null;
  }
>;
export type PaymentEvent = IntegrationEvent<
  'payment.succeeded' | 'payment.failed' | 'payment.refunded',
  {
    paymentId: string;
    invoiceId: string | null;
    provider: PaymentProviderKey;
    amountMinor: number;
    currency: string;
    failureCode?: string;
    /** `payment.refunded`: this refund / cumulative refunded amount. */
    refundId?: string;
    refundedMinor?: number;
    amountRefundedMinor?: number;
  }
>;
/** Billing asks core to persist an audit entry (core owns audit_logs). */
export type AuditRecordRequestedEvent = IntegrationEvent<
  'audit.record_requested',
  {
    action: string; // "<domain>.<verb>", e.g. "billing.plan_changed"
    outcome: 'success' | 'denied' | 'failure';
    resourceType: string;
    resourceId: string;
    metadata: Record<string, unknown>;
    ipAddress?: string;
    userAgent?: string;
  }
>;
/** Billing asks core to notify users (core owns notifications + preferences). */
export type NotificationRequestedEvent = IntegrationEvent<
  'notification.requested',
  {
    recipients: { kind: 'billing_contacts' } | { kind: 'users'; userIds: string[] };
    type: string; // e.g. "billing.payment_failed"
    title: string;
    body: string;
    actionUrl?: string;
    data?: Record<string, unknown>;
    channels: ('in_app' | 'email')[];
  }
>;

/** core-api asks the worker to deliver one transactional email (docs: contracts notifications/email.ts). */
export type EmailRequestedEvent = IntegrationEvent<'notification.email_requested', EmailRequest>;

// ---- routing --------------------------------------------------------------------

export const EVENT_QUEUES = {
  CORE: 'events.core',
  BILLING: 'events.billing',
  /** Core-domain delivery consumers (email), run by the worker with the core DB role (ADR-0015). */
  NOTIFICATIONS: 'events.notifications',
} as const;
export type EventQueue = (typeof EVENT_QUEUES)[keyof typeof EVENT_QUEUES];

/**
 * Static subscription map used by the worker's outbox relays: event type → consumer queues.
 * Events without an entry are dispatched only to in-process handlers of the producing domain.
 */
export const EVENT_SUBSCRIPTIONS: Readonly<Partial<Record<EventType, readonly EventQueue[]>>> = {
  'organization.created': ['events.billing'],
  'organization.updated': ['events.billing'],
  'organization.status_changed': ['events.billing'],
  'organization.deleted': ['events.billing'],
  'user.updated': ['events.billing'],
  'membership.created': ['events.core'],
  'membership.removed': ['events.core'],
  'invitation.created': ['events.core'],
  'invitation.accepted': ['events.core'],
  // durable backup of the post-commit `authz:ver` Redis write (AUTHORIZATION §7)
  'authorization.changed': ['events.core'],
  'module.installing': ['events.core'],
  'module.installed': ['events.core'],
  'module.deactivated': ['events.core'],
  'module.uninstalled': ['events.core'],
  'subscription.status_changed': ['events.core'],
  'subscription.plan_changed': ['events.core'],
  'entitlements.changed': ['events.core'],
  'invoice.finalized': ['events.core', 'events.billing'], // billing: invoice.render-pdf
  'invoice.overdue': ['events.core'],
  'payment.succeeded': ['events.core'],
  'payment.failed': ['events.core'],
  'audit.record_requested': ['events.core'],
  'notification.requested': ['events.core'],
  'notification.email_requested': ['events.notifications'],
};
