'use client';

import { type AdminInvoiceSummaryView, type InvoiceStatus, PAGE_SIZE_DEFAULT } from '@nexuscore/contracts';
import { App, Button, Card, Descriptions, Drawer, Input, Select, Space, Table, type TableProps, Tag } from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';
import { useState } from 'react';

import { formatDate, formatDateTime } from '../authorization/format';
import { formatMoney } from '../billing/format';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { usePlatformAccess } from './access';
import { AdminPageHeader, AdminTable, ReasonModal } from './admin-ui';
import { type AdminInvoicesQuery, useAdminInvoice, useAdminInvoices, useVoidInvoice } from './api';

const STATUSES: readonly InvoiceStatus[] = ['draft', 'open', 'paid', 'void', 'uncollectible'];
const COLOR: Record<InvoiceStatus, string> = {
  draft: 'default',
  open: 'blue',
  paid: 'green',
  void: 'default',
  uncollectible: 'red',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function InvoiceDrawer({ invoiceId, onClose }: { invoiceId: string | null; onClose: () => void }) {
  const { message } = App.useApp();
  const { canManage } = usePlatformAccess();
  const detail = useAdminInvoice(invoiceId);
  const voidInvoice = useVoidInvoice();
  const [voiding, setVoiding] = useState(false);
  const inv = detail.data;
  // the API only voids OPEN invoices without any payment
  const voidable = inv?.status === 'open' && inv.amountPaidMinor === 0;

  return (
    <Drawer
      open={invoiceId !== null}
      onClose={onClose}
      size={600}
      title={inv ? `Invoice ${inv.number ?? inv.id.slice(0, 8)}` : 'Invoice'}
      destroyOnHidden
    >
      {detail.isPending ? (
        <LoadingSkeleton />
      ) : detail.isError ? (
        <QueryError error={detail.error} retry={() => void detail.refetch()} />
      ) : inv ? (
        <div className="flex flex-col gap-4">
          <Descriptions column={1} size="small" bordered>
            <Descriptions.Item label="Organization">{inv.organizationId}</Descriptions.Item>
            <Descriptions.Item label="Status">
              <Tag color={COLOR[inv.status]}>{inv.status}</Tag>
            </Descriptions.Item>
            <Descriptions.Item label="Subtotal">{formatMoney(inv.subtotalMinor, inv.currency)}</Descriptions.Item>
            <Descriptions.Item label="Tax">{formatMoney(inv.taxMinor, inv.currency)}</Descriptions.Item>
            <Descriptions.Item label="Total">{formatMoney(inv.totalMinor, inv.currency)}</Descriptions.Item>
            <Descriptions.Item label="Paid">{formatMoney(inv.amountPaidMinor, inv.currency)}</Descriptions.Item>
            <Descriptions.Item label="Due">{formatMoney(inv.amountDueMinor, inv.currency)}</Descriptions.Item>
            <Descriptions.Item label="Created">{formatDateTime(inv.createdAt)}</Descriptions.Item>
            {inv.voidedAt ? <Descriptions.Item label="Voided">{formatDateTime(inv.voidedAt)}</Descriptions.Item> : null}
          </Descriptions>
          <Table
            scroll={{ x: 'max-content' }}
            size="small"
            rowKey="id"
            aria-label="Invoice items"
            pagination={false}
            dataSource={inv.items}
            locale={{ emptyText: 'No line items.' }}
            columns={[
              { key: 'description', title: 'Description', dataIndex: 'description' },
              { key: 'quantity', title: 'Qty', dataIndex: 'quantity' },
              { key: 'amount', title: 'Amount', render: (_v, item) => formatMoney(item.amountMinor, inv.currency) },
            ]}
          />
          {canManage && voidable ? (
            <Button danger className="self-start" onClick={() => setVoiding(true)}>
              Void invoice
            </Button>
          ) : null}
          <ReasonModal
            open={voiding}
            title="Void this invoice?"
            description="A voided invoice can no longer be paid. This cannot be undone."
            okText="Void invoice"
            optional
            pending={voidInvoice.isPending}
            error={voidInvoice.error}
            onCancel={() => setVoiding(false)}
            onSubmit={(reason) =>
              voidInvoice.mutate(
                { invoiceId: inv.id, ...(reason ? { reason } : {}) },
                {
                  onSuccess: () => {
                    setVoiding(false);
                    void message.success('Invoice voided.');
                  },
                },
              )
            }
          />
        </div>
      ) : null}
    </Drawer>
  );
}

/** `/admin/invoices` — cross-tenant invoices: filters, detail with line items, void (platform admin). */
export function AdminInvoicesPage() {
  const [query, setQuery] = useState<AdminInvoicesQuery>({ page: 1, pageSize: PAGE_SIZE_DEFAULT });
  const [selected, setSelected] = useState<string | null>(null);
  const [orgError, setOrgError] = useState(false);
  const invoices = useAdminInvoices(query);
  useRedirectWhenUnauthenticated(invoices.error);
  const update = (patch: AdminInvoicesQuery) => setQuery((prev) => ({ ...prev, page: 1, ...patch }));

  const columns: TableProps<AdminInvoiceSummaryView>['columns'] = [
    { key: 'number', title: 'Invoice', render: (_v, i) => <code>{i.number ?? i.id.slice(0, 8)}</code> },
    { key: 'org', title: 'Organization', render: (_v, i) => <code className="text-xs">{i.organizationId}</code> },
    { key: 'status', title: 'Status', render: (_v, i) => <Tag color={COLOR[i.status]}>{i.status}</Tag> },
    { key: 'total', title: 'Total', render: (_v, i) => formatMoney(i.totalMinor, i.currency) },
    { key: 'due', title: 'Due', render: (_v, i) => formatMoney(i.amountDueMinor, i.currency) },
    { key: 'created', title: 'Created', render: (_v, i) => formatDate(i.createdAt) },
    {
      key: 'actions',
      title: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (_v, i) => (
        <Button
          size="small"
          onClick={() => setSelected(i.id)}
          aria-label={`View invoice ${i.number ?? i.id.slice(0, 8)}`}
        >
          View
        </Button>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader title="Invoices" description="Invoices of all organizations." />
      <Card>
        <Space wrap className="!mb-4 w-full" align="start">
          <Select<InvoiceStatus | undefined>
            allowClear
            placeholder="Any status"
            aria-label="Filter by status"
            className="min-w-44"
            value={query.status}
            onChange={(status) => update({ status })}
            options={STATUSES.map((value) => ({ value, label: value }))}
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
        <AdminTable<AdminInvoiceSummaryView>
          label="Invoices"
          query={invoices}
          rowKey="id"
          columns={columns}
          page={query.page ?? 1}
          pageSize={query.pageSize ?? PAGE_SIZE_DEFAULT}
          onPageChange={(page, pageSize) => setQuery((prev) => ({ ...prev, page, pageSize }))}
          onRowClick={(i) => setSelected(i.id)}
          emptyText="No invoices match these filters."
        />
      </Card>
      <InvoiceDrawer invoiceId={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
