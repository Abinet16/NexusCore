/**
 * Domain event names (`<aggregate>.<past_tense_verb>`) and payloads (ADR-0010).
 * Module events are namespaced `<moduleId>.<event>`.
 */
import type { SubscriptionStatus, SubscriptionTransitionReason } from '../billing/subscription.js';
import type { PaymentProviderKey } from '../billing/payment-provider.js';

export const DOMAIN_EVENTS = {
  ORGANIZATION_CREATED: 'organization.created',
  ORGANIZATION_SUSPENDED: 'organization.suspended',
  ORGANIZATION_DELETED: 'organization.deleted',
  MEMBERSHIP_CREATED: 'membership.created',
  MEMBERSHIP_SUSPENDED: 'membership.suspended',
  MEMBERSHIP_REMOVED: 'membership.removed',
  INVITATION_CREATED: 'invitation.created',
  INVITATION_ACCEPTED: 'invitation.accepted',
  AUTHZ_CHANGED: 'authorization.changed',
  SUBSCRIPTION_STATUS_CHANGED: 'subscription.status_changed',
  SUBSCRIPTION_PLAN_CHANGED: 'subscription.plan_changed',
  INVOICE_FINALIZED: 'invoice.finalized',
  INVOICE_PAID: 'invoice.paid',
  PAYMENT_SUCCEEDED: 'payment.succeeded',
  PAYMENT_FAILED: 'payment.failed',
  PAYMENT_REFUNDED: 'payment.refunded',
  ENTITLEMENTS_CHANGED: 'entitlements.changed',
  MODULE_INSTALLING: 'module.installing',
  MODULE_INSTALLED: 'module.installed',
  MODULE_ACTIVATED: 'module.activated',
  MODULE_DEACTIVATED: 'module.deactivated',
  MODULE_UNINSTALLED: 'module.uninstalled',
} as const;

export type DomainEventName = (typeof DOMAIN_EVENTS)[keyof typeof DOMAIN_EVENTS];

export interface DomainEvent<TType extends string = string, TPayload = Record<string, unknown>> {
  id: string;
  type: TType;
  organizationId: string | null;
  occurredAt: string;
  actor: { type: 'user' | 'platform_admin' | 'system' | 'webhook'; userId?: string };
  requestId?: string;
  payload: TPayload;
}

export type SubscriptionStatusChangedEvent = DomainEvent<
  'subscription.status_changed',
  { subscriptionId: string; from: SubscriptionStatus | null; to: SubscriptionStatus; reason: SubscriptionTransitionReason }
>;

export type PaymentSucceededEvent = DomainEvent<
  'payment.succeeded',
  { paymentId: string; invoiceId: string | null; provider: PaymentProviderKey; amountMinor: number; currency: string }
>;

export type MembershipRemovedEvent = DomainEvent<'membership.removed', { membershipId: string; userId: string }>;

export type ModuleLifecycleEvent = DomainEvent<
  'module.installing' | 'module.installed' | 'module.activated' | 'module.deactivated' | 'module.uninstalled',
  { installationId: string; moduleKey: string; version: string; reason?: string }
>;
