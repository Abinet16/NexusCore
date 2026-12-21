'use client';

import { CORE_PERMISSIONS, type SubscriptionStatus } from '@nexuscore/contracts';
import { App, Button, Card, Descriptions, Popconfirm, Tabs, Tag } from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';

import { errorMessage } from '@/lib/error-messages';

import { formatDate } from '../authorization/format';
import { PermissionGate } from '../authorization/permission-gate';
import { useWorkspace } from '../workspace/workspace-context';
import { useChangePlan, useOrgPlans, useSubscription } from './api';
import { BillingProfileForm } from './billing-profile';
import { InvoicesSection } from './invoices';
import { PaymentMethodsSection } from './payment-methods';
import { PaymentsHistory } from './payments-history';
import { PlanCard } from './plan-card';
import { redirectTo, rememberPendingInvoice, returnUrl } from './redirect';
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

  const overview = (
    <div className="flex flex-col gap-6">
      <Card title="Subscription">
        {subscription.isPending ? <LoadingSkeleton paragraph={{ rows: 3 }} /> : null}
        {subscription.isError ? (
          <QueryError error={subscription.error} retry={() => void subscription.refetch()} />
        ) : null}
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
        {plans.isPending ? <LoadingSkeleton /> : null}
        {plans.isError ? <QueryError error={plans.error} retry={() => void plans.refetch()} /> : null}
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
                            changePlan
                              .mutateAsync({
                                planPriceId: price.id,
                                successUrl: returnUrl(organization.slug, 'success'),
                                cancelUrl: returnUrl(organization.slug, 'cancel'),
                              })
                              .then(
                                (res) => {
                                  if (res.checkout?.checkoutUrl) {
                                    if (res.invoice) rememberPendingInvoice(res.invoice.id);
                                    return redirectTo(res.checkout.checkoutUrl);
                                  }
                                  void message.success(
                                    res.effective === 'immediate'
                                      ? `Switched to ${plan.name}.`
                                      : `${plan.name} starts at the end of the current period.`,
                                  );
                                },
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
    </div>
  );

  return (
    <section className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">Billing</h1>
      <Tabs
        items={[
          { key: 'overview', label: 'Overview', children: overview },
          { key: 'invoices', label: 'Invoices', children: <InvoicesSection /> },
          {
            key: 'payment-methods',
            label: 'Payment methods',
            children: <PaymentMethodsSection />,
          },
          { key: 'payments', label: 'Payments', children: <PaymentsHistory /> },
          { key: 'profile', label: 'Billing profile', children: <BillingProfileForm /> },
        ]}
      />
    </section>
  );
}
