'use client';

import { CORE_PERMISSIONS, type SubscriptionStatus } from '@nexuscore/contracts';
import { Alert, App, Button, Card, Descriptions, Popconfirm, Skeleton, Tag } from 'antd';

import { errorMessage } from '@/lib/error-messages';

import { formatDate } from '../authorization/format';
import { PermissionGate } from '../authorization/permission-gate';
import { useWorkspace } from '../workspace/workspace-context';
import { useChangePlan, useOrgPlans, useSubscription } from './api';
import { PlanCard } from './plan-card';
import { UsageSection } from './usage-summary';

const STATUS_COLOR: Record<SubscriptionStatus, string> = {
  trialing: 'blue',
  active: 'green',
  past_due: 'orange',
  suspended: 'red',
  cancelled: 'default',
  expired: 'default',
};

/** Subscription overview + plan list with "Change plan" (no payment in Phase 5). */
export function BillingPage() {
  const { organization } = useWorkspace();
  const orgId = organization.id;
  const { message } = App.useApp();
  const subscription = useSubscription(orgId);
  const plans = useOrgPlans(orgId);
  const changePlan = useChangePlan(orgId);

  const sub = subscription.data;

  return (
    <section className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Billing</h1>

      <Card title="Subscription">
        {subscription.isPending ? <Skeleton active paragraph={{ rows: 3 }} /> : null}
        {subscription.isError ? <Alert type="error" showIcon title={errorMessage(subscription.error)} /> : null}
        {subscription.isSuccess && !sub ? <p>This organization has no subscription yet.</p> : null}
        {sub ? (
          <Descriptions
            size="small"
            column={1}
            items={[
              { key: 'plan', label: 'Plan', children: sub.plan.name },
              {
                key: 'status',
                label: 'Status',
                children: (
                  <Tag color={STATUS_COLOR[sub.status]} data-testid="subscription-status">
                    {sub.status}
                  </Tag>
                ),
              },
              ...(sub.trialEndsAt
                ? [{ key: 'trial', label: 'Trial ends', children: formatDate(sub.trialEndsAt) }]
                : []),
              {
                key: 'period',
                label: sub.cancelAtPeriodEnd ? 'Ends' : 'Current period ends',
                children: formatDate(sub.currentPeriodEnd),
              },
              ...(sub.scheduledChange
                ? [
                    {
                      key: 'scheduled',
                      label: 'Scheduled change',
                      children: `${sub.scheduledChange.planKey} on ${formatDate(sub.scheduledChange.effectiveAt)}`,
                    },
                  ]
                : []),
            ]}
          />
        ) : null}
      </Card>

      <PermissionGate permission={CORE_PERMISSIONS.BILLING_READ}>
        <UsageSection orgId={orgId} />
      </PermissionGate>

      <div className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Plans</h2>
        {plans.isPending ? <Skeleton active /> : null}
        {plans.isError ? <Alert type="error" showIcon title={errorMessage(plans.error)} /> : null}
        {plans.data ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {[...plans.data]
              .sort((a, b) => a.sortOrder - b.sortOrder)
              .map((plan) => (
                <PlanCard
                  key={plan.id}
                  plan={plan}
                  current={plan.isCurrent}
                  actions={(price) =>
                    plan.isCurrent && sub?.price.id === price.id ? null : (
                      <PermissionGate permission={CORE_PERMISSIONS.BILLING_MANAGE}>
                        <Popconfirm
                          title={`Change to ${plan.name}?`}
                          okText="Change plan"
                          onConfirm={() =>
                            changePlan.mutateAsync({ planPriceId: price.id }).then(
                              (res) =>
                                void message.success(
                                  res.effective === 'immediate'
                                    ? `Switched to ${plan.name}.`
                                    : `${plan.name} starts at the end of the current period.`,
                                ),
                              (error: unknown) => void message.error(errorMessage(error)),
                            )
                          }
                        >
                          <Button size="small" loading={changePlan.isPending}>
                            Change plan
                          </Button>
                        </Popconfirm>
                      </PermissionGate>
                    )
                  }
                />
              ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
