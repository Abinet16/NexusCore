'use client';

import {
  type AdminSubscriptionView,
  PAGE_SIZE_DEFAULT,
  SUBSCRIPTION_STATUSES,
  type SubscriptionStatus,
} from '@nexuscore/contracts';
import { Card, Input, Select, Space, type TableProps, Tag } from 'antd';
import { useState } from 'react';

import { formatDate } from '../authorization/format';
import { formatPrice } from '../billing/format';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { AdminPageHeader, AdminTable } from './admin-ui';
import { type AdminSubscriptionsQuery, useAdminSubscriptions } from './api';

const STATUS_COLOR: Record<SubscriptionStatus, string> = {
  trialing: 'blue',
  active: 'green',
  past_due: 'orange',
  suspended: 'red',
  cancelled: 'default',
  expired: 'default',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `/admin/subscriptions` — all subscriptions, filtered by status, plan key or organization id. */
export function AdminSubscriptionsPage() {
  const [query, setQuery] = useState<AdminSubscriptionsQuery>({ page: 1, pageSize: PAGE_SIZE_DEFAULT });
  const [orgError, setOrgError] = useState(false);
  const subs = useAdminSubscriptions(query);
  useRedirectWhenUnauthenticated(subs.error);
  const update = (patch: AdminSubscriptionsQuery) => setQuery((prev) => ({ ...prev, page: 1, ...patch }));

  const columns: TableProps<AdminSubscriptionView>['columns'] = [
    {
      key: 'org',
      title: 'Organization',
      render: (_v, s) => (
        <div className="flex flex-col">
          <span className="font-medium">{s.organizationName}</span>
          <code className="text-xs text-[var(--color-text-muted)]">{s.organizationId}</code>
        </div>
      ),
    },
    { key: 'plan', title: 'Plan', render: (_v, s) => s.plan.name },
    { key: 'price', title: 'Price', render: (_v, s) => formatPrice(s.price) },
    {
      key: 'status',
      title: 'Status',
      render: (_v, s) => (
        <Space size={4} wrap>
          <Tag color={STATUS_COLOR[s.status]}>{s.status.replace('_', ' ')}</Tag>
          {s.cancelAtPeriodEnd ? <Tag>cancels at period end</Tag> : null}
        </Space>
      ),
    },
    { key: 'period', title: 'Current period ends', render: (_v, s) => formatDate(s.currentPeriodEnd) },
  ];

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader title="Subscriptions" description="Subscriptions of all organizations." />
      <Card>
        <Space wrap className="!mb-4 w-full" align="start">
          <Select<SubscriptionStatus | undefined>
            allowClear
            placeholder="Any status"
            aria-label="Filter by status"
            className="min-w-44"
            value={query.status}
            onChange={(status) => update({ status })}
            options={SUBSCRIPTION_STATUSES.map((value) => ({ value, label: value.replace('_', ' ') }))}
          />
          <Input.Search
            allowClear
            placeholder="Plan key"
            aria-label="Filter by plan key"
            className="md:w-48"
            onSearch={(value) => update({ planKey: value.trim() || undefined })}
          />
          <Input.Search
            allowClear
            placeholder="Organization id"
            aria-label="Filter by organization id"
            className="md:w-80"
            status={orgError ? 'error' : ''}
            onSearch={(value) => {
              const v = value.trim();
              if (v && !UUID.test(v)) return setOrgError(true);
              setOrgError(false);
              update({ organizationId: v || undefined });
            }}
          />
        </Space>
        {orgError ? (
          <p role="alert" className="text-[var(--color-error)]">
            Enter an organization id (UUID).
          </p>
        ) : null}
        <AdminTable<AdminSubscriptionView>
          label="Subscriptions"
          query={subs}
          rowKey="id"
          columns={columns}
          page={query.page ?? 1}
          pageSize={query.pageSize ?? PAGE_SIZE_DEFAULT}
          onPageChange={(page, pageSize) => setQuery((prev) => ({ ...prev, page, pageSize }))}
          emptyText="No subscriptions match these filters."
        />
      </Card>
    </div>
  );
}
