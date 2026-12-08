/**
 * SubscriptionStateMachine (pure; BILLING §3.1–§3.2). The allowed (from → to) pairs are the contracts'
 * `SUBSCRIPTION_TRANSITIONS` (authoritative table, mirrored from BILLING §3.1); this module adds which
 * machine reasons may cause each transition and the timestamps a transition sets or clears.
 * No I/O, no framework: unit-tested exhaustively.
 */
import {
  INITIAL_SUBSCRIPTION_STATUSES,
  LIVE_SUBSCRIPTION_STATUSES,
  SUBSCRIPTION_TRANSITIONS,
  type SubscriptionStatus,
  type SubscriptionTransitionReason,
  TERMINAL_SUBSCRIPTION_STATUSES,
} from '@nexuscore/contracts';

export type FromStatus = SubscriptionStatus | null; // null = new subscription

const CANCEL_REASONS: readonly SubscriptionTransitionReason[] = [
  'cancelled_by_customer',
  'cancelled_by_admin',
  'cancelled_immediately',
  'period_end_with_cancel_at_period_end',
  /** the subscription is replaced by a new one (e.g. free → trial of a paid plan) */
  'plan_changed',
  'organization_deleted',
];
const ADMIN: SubscriptionTransitionReason = 'admin_manual_transition';

/** Reasons allowed per `${from}->${to}` (from `new` for a brand-new subscription). */
const REASONS: Readonly<Record<string, readonly SubscriptionTransitionReason[]>> = {
  'new->trialing': ['trial_started'],
  'new->active': ['free_plan_selected', 'payment_succeeded', ADMIN],
  'trialing->active': ['trial_converted', 'payment_succeeded', 'free_plan_selected', ADMIN],
  'trialing->past_due': ['trial_ended_payment_failed', ADMIN],
  'trialing->expired': ['trial_ended_without_payment', ADMIN],
  'trialing->cancelled': [...CANCEL_REASONS, ADMIN],
  'active->active': ['renewed', 'plan_changed', ADMIN],
  'active->past_due': ['renewal_payment_failed', 'invoice_overdue', ADMIN],
  'active->cancelled': [...CANCEL_REASONS, ADMIN],
  'past_due->active': ['payment_succeeded', ADMIN],
  'past_due->suspended': ['grace_period_elapsed', ADMIN],
  'past_due->cancelled': [...CANCEL_REASONS, ADMIN],
  'suspended->active': ['payment_succeeded', ADMIN],
  'suspended->expired': ['suspension_period_elapsed', ADMIN],
  'suspended->cancelled': [...CANCEL_REASONS, ADMIN],
};

export class InvalidStateTransitionError extends Error {
  constructor(
    readonly from: FromStatus,
    readonly to: SubscriptionStatus,
    readonly reason: string,
    readonly kind: 'transition' | 'reason',
  ) {
    super(
      kind === 'transition'
        ? `subscription cannot move from ${from ?? 'new'} to ${to}`
        : `reason "${reason}" cannot move a subscription from ${from ?? 'new'} to ${to}`,
    );
    this.name = 'InvalidStateTransitionError';
  }
}

export const isLive = (s: SubscriptionStatus): boolean => (LIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(s);
export const isTerminal = (s: SubscriptionStatus): boolean =>
  (TERMINAL_SUBSCRIPTION_STATUSES as readonly string[]).includes(s);

/** Is (from → to) in the transition table (ignoring the reason)? */
export function canTransition(from: FromStatus, to: SubscriptionStatus): boolean {
  if (from === null) return (INITIAL_SUBSCRIPTION_STATUSES as readonly string[]).includes(to);
  return (SUBSCRIPTION_TRANSITIONS[from] as readonly string[]).includes(to);
}

export function allowedReasons(from: FromStatus, to: SubscriptionStatus): readonly SubscriptionTransitionReason[] {
  return canTransition(from, to) ? (REASONS[`${from ?? 'new'}->${to}`] ?? []) : [];
}

/** Throws {@link InvalidStateTransitionError} unless (from, to, reason) is valid. */
export function assertTransition(from: FromStatus, to: SubscriptionStatus, reason: SubscriptionTransitionReason): void {
  if (!canTransition(from, to)) throw new InvalidStateTransitionError(from, to, reason, 'transition');
  if (!allowedReasons(from, to).includes(reason)) throw new InvalidStateTransitionError(from, to, reason, 'reason');
}

export interface TransitionTimestamps {
  pastDueAt?: Date | null;
  suspendedAt?: Date | null;
  cancelledAt?: Date | null;
  endedAt?: Date | null;
  cancelAtPeriodEnd?: boolean;
}

/** Timestamps set on entry / cleared on leaving (BILLING §3.2). */
export function transitionTimestamps(from: FromStatus, to: SubscriptionStatus, now: Date): TransitionTimestamps {
  const patch: TransitionTimestamps = {};
  if (to === 'past_due' && from !== 'past_due') patch.pastDueAt = now;
  if (to === 'suspended') patch.suspendedAt = now;
  if (to === 'active' && (from === 'past_due' || from === 'suspended')) {
    patch.pastDueAt = null;
    patch.suspendedAt = null;
  }
  if (to === 'cancelled') {
    patch.cancelledAt = now;
    patch.endedAt = now;
    patch.cancelAtPeriodEnd = false;
  }
  if (to === 'expired') {
    patch.endedAt = now;
    patch.cancelAtPeriodEnd = false;
  }
  return patch;
}
