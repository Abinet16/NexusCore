/** Billing intent stored in `invoices.metadata.intent` and applied when the invoice is paid (BILLING §5.1, §7). */
export type CheckoutIntent =
  | { kind: 'new_subscription'; planPriceId: string }
  | {
      kind: 'upgrade';
      planPriceId: string;
      /** The price the subscription was on when the proration was computed (stale-guard). */
      fromPlanPriceId: string;
      subscriptionId: string;
      /** Interval change: the new period starts when the payment succeeds. */
      restartPeriod: boolean;
    }
  | {
      /** Renewal of `subscriptionId` for [periodStart, periodEnd) on `planPriceId` (current or scheduled-downgrade price). */
      kind: 'renewal';
      planPriceId: string;
      subscriptionId: string;
      periodStart: string;
      periodEnd: string;
    };

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

export function parseIntent(metadata: unknown): CheckoutIntent | null {
  const raw = (metadata as { intent?: Record<string, unknown> } | null)?.intent;
  if (!raw || typeof raw !== 'object') return null;
  if (raw.kind === 'new_subscription' && isStr(raw.planPriceId))
    return { kind: 'new_subscription', planPriceId: raw.planPriceId };
  if (raw.kind === 'upgrade' && isStr(raw.planPriceId) && isStr(raw.fromPlanPriceId) && isStr(raw.subscriptionId)) {
    return {
      kind: 'upgrade',
      planPriceId: raw.planPriceId,
      fromPlanPriceId: raw.fromPlanPriceId,
      subscriptionId: raw.subscriptionId,
      restartPeriod: raw.restartPeriod === true,
    };
  }
  if (
    raw.kind === 'renewal' &&
    isStr(raw.planPriceId) &&
    isStr(raw.subscriptionId) &&
    isStr(raw.periodStart) &&
    isStr(raw.periodEnd)
  ) {
    return {
      kind: 'renewal',
      planPriceId: raw.planPriceId,
      subscriptionId: raw.subscriptionId,
      periodStart: raw.periodStart,
      periodEnd: raw.periodEnd,
    };
  }
  return null;
}
