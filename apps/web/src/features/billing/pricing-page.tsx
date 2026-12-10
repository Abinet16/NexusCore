'use client';

import { Alert, Empty, Skeleton } from 'antd';

import { errorMessage } from '@/lib/error-messages';

import { usePublicPlans } from './api';
import { PlanCard } from './plan-card';

/** Public pricing: active public plans from `GET /api/v1/public/plans`. */
export function PricingPage() {
  const plans = usePublicPlans();
  return (
    <section className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Pricing</h1>
        <p className="text-[var(--color-text-muted)]">Simple plans that grow with your organization.</p>
      </div>
      {plans.isPending ? <Skeleton active /> : null}
      {plans.isError ? <Alert type="error" showIcon title={errorMessage(plans.error)} /> : null}
      {plans.data && plans.data.length === 0 ? <Empty description="No plans are available yet." /> : null}
      {plans.data ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {[...plans.data]
            .sort((a, b) => a.sortOrder - b.sortOrder)
            .map((plan) => (
              <PlanCard key={plan.id} plan={plan} />
            ))}
        </div>
      ) : null}
    </section>
  );
}
