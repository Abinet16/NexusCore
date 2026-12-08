/** P5-2 pure SubscriptionStateMachine + entitlement resolver + period arithmetic (BILLING §3.1, §6.2). */
import { SUBSCRIPTION_STATUSES, SUBSCRIPTION_TRANSITIONS } from '@nexuscore/contracts';

import { diffFeatures, resolveEntitlements } from '../modules/entitlements/domain/entitlement-resolver.js';
import { addMonthsClamped } from '../modules/subscriptions/domain/periods.js';
import {
  allowedReasons,
  assertTransition,
  canTransition,
  InvalidStateTransitionError,
  transitionTimestamps,
} from '../modules/subscriptions/domain/subscription-state-machine.js';

describe('SubscriptionStateMachine', () => {
  it('matches the authoritative transition table for every (from, to) pair', () => {
    for (const from of SUBSCRIPTION_STATUSES)
      for (const to of SUBSCRIPTION_STATUSES) {
        const allowed = (SUBSCRIPTION_TRANSITIONS[from] as readonly string[]).includes(to);
        expect(canTransition(from, to)).toBe(allowed);
        expect(allowedReasons(from, to).length > 0).toBe(allowed);
      }
    expect(canTransition(null, 'trialing')).toBe(true);
    expect(canTransition(null, 'past_due')).toBe(false);
  });

  it('terminal states never reopen; reasons are checked', () => {
    expect(() => assertTransition('cancelled', 'active', 'payment_succeeded')).toThrow(InvalidStateTransitionError);
    expect(() => assertTransition('expired', 'active', 'admin_manual_transition')).toThrow(InvalidStateTransitionError);
    expect(() => assertTransition('past_due', 'suspended', 'grace_period_elapsed')).not.toThrow();
    expect(() => assertTransition('past_due', 'suspended', 'renewed')).toThrow(/reason/);
    expect(() => assertTransition('active', 'suspended', 'grace_period_elapsed')).toThrow(/cannot move/);
  });

  it('sets / clears timestamps on entry and exit', () => {
    const now = new Date('2026-12-08T00:00:00Z');
    expect(transitionTimestamps('active', 'past_due', now)).toEqual({ pastDueAt: now });
    expect(transitionTimestamps('suspended', 'active', now)).toEqual({ pastDueAt: null, suspendedAt: null });
    expect(transitionTimestamps('active', 'cancelled', now)).toMatchObject({ cancelledAt: now, endedAt: now });
    expect(transitionTimestamps('suspended', 'expired', now)).toMatchObject({ endedAt: now });
  });
});

describe('entitlement resolution', () => {
  const catalog = [
    { key: 'limit.members', type: 'limit' as const, resetPeriod: null },
    { key: 'flag.custom_roles', type: 'boolean' as const, resetPeriod: null },
    { key: 'meter.api_requests', type: 'metered' as const, resetPeriod: 'billing_period' as const },
  ];
  const plan = {
    key: 'free',
    hardMeters: ['meter.api_requests'],
    entitlements: new Map([
      ['limit.members', { enabled: true, limit: 3 }],
      ['meter.api_requests', { enabled: true, limit: 10 }],
    ]),
  };
  const now = new Date('2026-12-15T10:00:00Z');

  it('override (unexpired) beats plan, missing features are disabled, suspended → readOnly', () => {
    const s = resolveEntitlements({
      organizationId: 'o',
      version: 4,
      now,
      catalog,
      plan,
      source: 'subscription',
      subscription: { status: 'suspended', currentPeriodStart: new Date('2026-12-03T00:00:00Z') },
      overrides: [
        { featureKey: 'limit.members', enabled: true, limit: 10, expiresAt: null },
        { featureKey: 'flag.custom_roles', enabled: true, limit: null, expiresAt: new Date('2026-12-01T00:00:00Z') },
      ],
    });
    expect(s.features['limit.members']).toEqual({ type: 'limit', enabled: true, limit: 10 });
    expect(s.features['flag.custom_roles']).toEqual({ type: 'boolean', enabled: false, limit: null });
    expect(s.features['meter.api_requests']).toMatchObject({ enabled: true, limit: 10, hard: true });
    expect(s.meterPeriods['meter.api_requests']).toBe('2026-12-03T00:00:00.000Z');
    expect(s.readOnly).toBe(true);
    expect(diffFeatures(new Set(['a', 'b']), new Set(['b', 'c']))).toEqual({ lost: ['a'], gained: ['c'] });
  });

  it('fallback plan without subscription uses calendar-month meter periods', () => {
    const s = resolveEntitlements({
      organizationId: 'o',
      version: 0,
      now,
      catalog,
      plan,
      source: 'fallback_plan',
      subscription: null,
      overrides: [],
    });
    expect(s.meterPeriods['meter.api_requests']).toBe('2026-12-01T00:00:00.000Z');
    expect(s.readOnly).toBe(false);
  });

  it('month arithmetic clamps to the end of the month', () => {
    expect(addMonthsClamped(new Date('2026-01-31T12:00:00Z'), 1).toISOString()).toBe('2026-02-28T12:00:00.000Z');
  });
});
