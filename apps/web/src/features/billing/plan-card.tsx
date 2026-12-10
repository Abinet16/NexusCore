'use client';

import type { PlanPriceView, PublicPlan } from '@nexuscore/contracts';
import { Card, Tag, Typography } from 'antd';
import type { ReactNode } from 'react';

import { formatLimit, formatPrice } from './format';

/** Default price shown for a plan: first active price. */
export const activePrices = (plan: PublicPlan): PlanPriceView[] => plan.prices.filter((price) => price.isActive);

/** One plan: name, description, prices, entitlements. `actions` renders per-price controls (org page). */
export function PlanCard({
  plan,
  current = false,
  actions,
}: {
  plan: PublicPlan;
  current?: boolean;
  actions?: (price: PlanPriceView) => ReactNode;
}) {
  const prices = activePrices(plan);
  return (
    <Card
      title={
        <span>
          {plan.name} {current ? <Tag color="blue">Current plan</Tag> : null}
        </span>
      }
      data-testid={`plan-${plan.key}`}
    >
      {plan.description ? <Typography.Paragraph type="secondary">{plan.description}</Typography.Paragraph> : null}
      {plan.trialDays > 0 ? <Tag color="green">{plan.trialDays}-day trial</Tag> : null}
      <ul className="my-3 flex list-none flex-col gap-1 p-0">
        {prices.length === 0 ? <li>No active price</li> : null}
        {prices.map((price) => (
          <li key={price.id} className="flex items-center justify-between gap-3">
            <strong>{formatPrice(price)}</strong>
            {actions ? actions(price) : null}
          </li>
        ))}
      </ul>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-[var(--color-text-muted)]">
        {plan.entitlements
          .filter((entitlement) => entitlement.enabled)
          .map((entitlement) => (
            <li key={entitlement.featureKey}>
              {entitlement.featureName}
              {entitlement.type === 'boolean' ? '' : `: ${formatLimit(entitlement.limit)}`}
            </li>
          ))}
      </ul>
    </Card>
  );
}
