'use client';

import { type AdminPaymentView, PAGE_SIZE_DEFAULT, type PaymentStatus } from '@nexuscore/contracts';
import { Button, Card, Descriptions, Drawer, Input, Select, Space, type TableProps, Tag } from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';
import { useState } from 'react';

import { formatDateTime } from '../authorization/format';
import { formatMoney } from '../billing/format';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { AdminPageHeader, AdminTable } from './admin-ui';
import { type AdminPaymentsQuery, useAdminPayment, useAdminPayments } from './api';

export const PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'pending',
  'requires_action',
  'processing',
  'succeeded',
  'failed',
  'cancelled',
  'expired',
  'refunded',
  'partially_refunded',
];
const PROVIDERS = ['stripe', 'chapa', 'arifpay', 'manual'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const PAYMENT_COLOR: Record<PaymentStatus, string> = {
  pending: 'default',
  requires_action: 'orange',
  processing: 'blue',
  succeeded: 'green',
  failed: 'red',
  cancelled: 'default',
  expired: 'default',
  refunded: 'purple',
  partially_refunded: 'purple',
};

const label = (value: string) => value.replace(/_/g, ' ');

function PaymentDrawer({ paymentId, onClose }: { paymentId: string | null; onClose: () => void }) {
  const detail = useAdminPayment(paymentId);
  const p = detail.data;
  return (
    <Drawer open={paymentId !== null} onClose={onClose} size={520} title="Payment" destroyOnHidden>
      {detail.isPending ? (
        <LoadingSkeleton />
      ) : detail.isError ? (
        <QueryError error={detail.error} retry={() => void detail.refetch()} />
      ) : p ? (
        <Descriptions column={1} size="small" bordered>
          <Descriptions.Item label="Payment id">{p.id}</Descriptions.Item>
          <Descriptions.Item label="Organization">{p.organizationId}</Descriptions.Item>
          <Descriptions.Item label="Invoice">{p.invoiceId ?? '—'}</Descriptions.Item>
          <Descriptions.Item label="Provider">{p.provider}</Descriptions.Item>
          <Descriptions.Item label="Status">
            <Tag color={PAYMENT_COLOR[p.status]}>{label(p.status)}</Tag>
          </Descriptions.Item>
          <Descriptions.Item label="Amount">{formatMoney(p.amountMinor, p.currency)}</Descriptions.Item>
          <Descriptions.Item label="Refunded">{formatMoney(p.amountRefundedMinor, p.currency)}</Descriptions.Item>
          <Descriptions.Item label="Created">{formatDateTime(p.createdAt)}</Descriptions.Item>
          <Descriptions.Item label="Paid">{p.paidAt ? formatDateTime(p.paidAt) : '—'}</Descriptions.Item>
          {p.failureCode || p.failureMessage ? (
            <Descriptions.Item label="Failure">
              {[p.failureCode, p.failureMessage].filter(Boolean).join(': ')}
            </Descriptions.Item>
          ) : null}
        </Descriptions>
      ) : null}
    </Drawer>
  );
}

/** `/admin/payments` — cross-tenant payments (read-only), filters and detail drawer. */
export function AdminPaymentsPage() {
  const [query, setQuery] = useState<AdminPaymentsQuery>({ page: 1, pageSize: PAGE_SIZE_DEFAULT });
  const [selected, setSelected] = useState<string | null>(null);
  const [orgError, setOrgError] = useState(false);
  const payments = useAdminPayments(query);
  useRedirectWhenUnauthenticated(payments.error);
  const update = (patch: AdminPaymentsQuery) => setQuery((prev) => ({ ...prev, page: 1, ...patch }));

  const columns: TableProps<AdminPaymentView>['columns'] = [
    { key: 'id', title: 'Payment', render: (_v, p) => <code>{p.id.slice(0, 8)}</code> },
    { key: 'org', title: 'Organization', render: (_v, p) => <code className="text-xs">{p.organizationId}</code> },
    { key: 'provider', title: 'Provider', dataIndex: 'provider' },
    { key: 'status', title: 'Status', render: (_v, p) => <Tag color={PAYMENT_COLOR[p.status]}>{label(p.status)}</Tag> },
    { key: 'amount', title: 'Amount', render: (_v, p) => formatMoney(p.amountMinor, p.currency) },
    { key: 'created', title: 'Created', render: (_v, p) => formatDateTime(p.createdAt) },
    {
      key: 'actions',
      title: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (_v, p) => (
        <Button size="small" onClick={() => setSelected(p.id)} aria-label={`View payment ${p.id.slice(0, 8)}`}>
          View
        </Button>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader title="Payments" description="Payments of all organizations." />
      <Card>
        <Space wrap className="!mb-4 w-full" align="start">
          <Select<PaymentStatus | undefined>
            allowClear
            placeholder="Any status"
            aria-label="Filter by status"
            className="min-w-44"
            value={query.status}
            onChange={(status) => update({ status })}
            options={PAYMENT_STATUSES.map((value) => ({ value, label: label(value) }))}
          />
          <Select<(typeof PROVIDERS)[number] | undefined>
            allowClear
            placeholder="Any provider"
            aria-label="Filter by provider"
            className="min-w-40"
            value={query.provider}
            onChange={(provider) => update({ provider })}
            options={PROVIDERS.map((value) => ({ value, label: value }))}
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
        <AdminTable<AdminPaymentView>
          label="Payments"
          query={payments}
          rowKey="id"
          columns={columns}
          page={query.page ?? 1}
          pageSize={query.pageSize ?? PAGE_SIZE_DEFAULT}
          onPageChange={(page, pageSize) => setQuery((prev) => ({ ...prev, page, pageSize }))}
          onRowClick={(p) => setSelected(p.id)}
          emptyText="No payments match these filters."
        />
      </Card>
      <PaymentDrawer paymentId={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
