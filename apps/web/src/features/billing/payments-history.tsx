'use client';

import type { PaymentStatus, PaymentView } from '@nexuscore/contracts';
import { Card, Table, Tag } from 'antd';
import { QueryError } from '@/components/query-state';
import { useState } from 'react';

import { formatDateTime } from '../authorization/format';
import { useWorkspace } from '../workspace/workspace-context';
import { INVOICES_PAGE_SIZE, usePayments } from './api';
import { formatMoney } from './format';

const COLOR: Partial<Record<PaymentStatus, string>> = {
  succeeded: 'green',
  failed: 'red',
  pending: 'blue',
  processing: 'blue',
  requires_action: 'orange',
  refunded: 'purple',
  partially_refunded: 'purple',
};

export function PaymentsHistory() {
  const { organization } = useWorkspace();
  const [page, setPage] = useState(1);
  const payments = usePayments(organization.id, page);
  return (
    <Card title="Payment history">
      {payments.isError ? <QueryError error={payments.error} retry={() => void payments.refetch()} /> : null}
      <Table<PaymentView>
        aria-label="Payments"
        locale={{ emptyText: 'No payments yet.' }}
        scroll={{ x: 'max-content' }}
        rowKey="id"
        size="small"
        loading={payments.isPending}
        dataSource={payments.data?.items ?? []}
        pagination={{
          current: page,
          pageSize: INVOICES_PAGE_SIZE,
          total: payments.data?.total ?? 0,
          showSizeChanger: false,
          onChange: setPage,
        }}
        columns={[
          {
            title: 'Status',
            dataIndex: 'status',
            render: (s: PaymentStatus) => <Tag color={COLOR[s] ?? 'default'}>{s}</Tag>,
          },
          { title: 'Amount', key: 'amount', render: (_: unknown, p) => formatMoney(p.amountMinor, p.currency) },
          { title: 'Provider', dataIndex: 'provider' },
          { title: 'Date', dataIndex: 'createdAt', render: (d: string) => formatDateTime(d) },
        ]}
      />
    </Card>
  );
}
