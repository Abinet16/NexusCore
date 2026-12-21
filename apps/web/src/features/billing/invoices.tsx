'use client';

import { CORE_PERMISSIONS, type InvoiceStatus, type InvoiceSummaryView } from '@nexuscore/contracts';
import { App, Button, Card, Descriptions, Table, Tag } from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';
import Link from 'next/link';
import { useState } from 'react';

import { errorMessage } from '@/lib/error-messages';

import { formatDate } from '../authorization/format';
import { PermissionGate } from '../authorization/permission-gate';
import { workspacePath } from '../session/post-login';
import { useWorkspace } from '../workspace/workspace-context';
import { INVOICES_PAGE_SIZE, invoicePdfUrl, useInvoice, useInvoices, usePayInvoice } from './api';
import { formatMoney } from './format';
import { redirectTo, returnUrl } from './redirect';

export const INVOICE_STATUS_COLOR: Record<InvoiceStatus, string> = {
  draft: 'default',
  open: 'orange',
  paid: 'green',
  void: 'default',
  uncollectible: 'red',
};

/** "Pay" → pay endpoint → hosted checkout redirect. Rendered for `billing.manage` only. */
export function PayInvoiceButton({ invoiceId, size = 'small' }: { invoiceId: string; size?: 'small' | 'middle' }) {
  const { organization } = useWorkspace();
  const { message } = App.useApp();
  const pay = usePayInvoice(organization.id);
  return (
    <PermissionGate permission={CORE_PERMISSIONS.BILLING_MANAGE}>
      <Button
        size={size}
        type="primary"
        loading={pay.isPending}
        onClick={() =>
          pay
            .mutateAsync({
              invoiceId,
              input: {
                successUrl: returnUrl(organization.slug, 'success', invoiceId),
                cancelUrl: returnUrl(organization.slug, 'cancel', invoiceId),
              },
            })
            .then(
              (res) => redirectTo(res.checkoutUrl),
              (error: unknown) => void message.error(errorMessage(error)),
            )
        }
      >
        Pay
      </Button>
    </PermissionGate>
  );
}

export function InvoicesSection() {
  const { organization } = useWorkspace();
  const [page, setPage] = useState(1);
  const invoices = useInvoices(organization.id, page);
  const base = `${workspacePath(organization.slug)}/billing`;
  return (
    <Card title="Invoices">
      {invoices.isError ? <QueryError error={invoices.error} retry={() => void invoices.refetch()} /> : null}
      <Table<InvoiceSummaryView>
        aria-label="Invoices"
        locale={{ emptyText: 'No invoices yet. Invoices appear here after your first billing cycle.' }}
        scroll={{ x: 'max-content' }}
        rowKey="id"
        size="small"
        loading={invoices.isPending}
        dataSource={invoices.data?.items ?? []}
        pagination={{
          current: page,
          pageSize: INVOICES_PAGE_SIZE,
          total: invoices.data?.total ?? 0,
          showSizeChanger: false,
          onChange: setPage,
        }}
        columns={[
          {
            title: 'Number',
            dataIndex: 'number',
            render: (n: string | null, row) => <Link href={`${base}/invoices/${row.id}`}>{n ?? 'Draft'}</Link>,
          },
          { title: 'Date', dataIndex: 'createdAt', render: (d: string) => formatDate(d) },
          {
            title: 'Status',
            dataIndex: 'status',
            render: (s: InvoiceStatus) => <Tag color={INVOICE_STATUS_COLOR[s]}>{s}</Tag>,
          },
          {
            title: 'Total',
            dataIndex: 'totalMinor',
            align: 'right',
            render: (_: number, row) => formatMoney(row.totalMinor, row.currency),
          },
          {
            title: 'Actions',
            key: 'actions',
            render: (_: unknown, row) => (
              <div className="flex items-center gap-3">
                {row.status === 'open' ? <PayInvoiceButton invoiceId={row.id} /> : null}
                <a href={invoicePdfUrl(organization.id, row.id)} download>
                  PDF
                </a>
              </div>
            ),
          },
        ]}
      />
    </Card>
  );
}

export function InvoiceDetail({ invoiceId }: { invoiceId: string }) {
  const { organization } = useWorkspace();
  const invoice = useInvoice(organization.id, invoiceId);
  const inv = invoice.data;
  return (
    <section className="flex flex-col gap-4">
      <Link href={`${workspacePath(organization.slug)}/billing`}>&larr; Back to billing</Link>
      <h1 className="text-2xl font-semibold">Invoice {inv?.number ?? ''}</h1>
      {invoice.isPending ? <LoadingSkeleton /> : null}
      {invoice.isError ? <QueryError error={invoice.error} retry={() => void invoice.refetch()} /> : null}
      {inv ? (
        <>
          <Card
            extra={
              <div className="flex items-center gap-3">
                {inv.status === 'open' ? <PayInvoiceButton invoiceId={inv.id} size="middle" /> : null}
                <a href={invoicePdfUrl(organization.id, inv.id)} download>
                  Download PDF
                </a>
              </div>
            }
          >
            <Descriptions
              size="small"
              column={1}
              items={[
                {
                  key: 'status',
                  label: 'Status',
                  children: (
                    <Tag color={INVOICE_STATUS_COLOR[inv.status]} data-testid="invoice-status">
                      {inv.status}
                    </Tag>
                  ),
                },
                { key: 'issued', label: 'Issued', children: inv.issuedAt ? formatDate(inv.issuedAt) : '—' },
                { key: 'due', label: 'Due', children: inv.dueAt ? formatDate(inv.dueAt) : '—' },
                ...(inv.paidAt ? [{ key: 'paid', label: 'Paid', children: formatDate(inv.paidAt) }] : []),
              ]}
            />
          </Card>
          <Card title="Items">
            <Table
              aria-label="Invoice items"
              scroll={{ x: 'max-content' }}
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={inv.items}
              columns={[
                { title: 'Description', dataIndex: 'description' },
                { title: 'Qty', dataIndex: 'quantity', align: 'right' },
                {
                  title: 'Unit',
                  dataIndex: 'unitAmountMinor',
                  align: 'right',
                  render: (v: number) => formatMoney(v, inv.currency),
                },
                {
                  title: 'Amount',
                  dataIndex: 'amountMinor',
                  align: 'right',
                  render: (v: number) => formatMoney(v, inv.currency),
                },
              ]}
            />
            <Descriptions
              className="mt-4"
              size="small"
              column={1}
              items={[
                { key: 'sub', label: 'Subtotal', children: formatMoney(inv.subtotalMinor, inv.currency) },
                ...(inv.discountMinor
                  ? [{ key: 'disc', label: 'Discount', children: `-${formatMoney(inv.discountMinor, inv.currency)}` }]
                  : []),
                {
                  key: 'tax',
                  label: `Tax (${inv.taxRateBps / 100}%)`,
                  children: formatMoney(inv.taxMinor, inv.currency),
                },
                {
                  key: 'total',
                  label: 'Total',
                  children: <strong data-testid="invoice-total">{formatMoney(inv.totalMinor, inv.currency)}</strong>,
                },
                { key: 'paid', label: 'Paid', children: formatMoney(inv.amountPaidMinor, inv.currency) },
                { key: 'due', label: 'Amount due', children: formatMoney(inv.amountDueMinor, inv.currency) },
              ]}
            />
          </Card>
        </>
      ) : null}
    </section>
  );
}
