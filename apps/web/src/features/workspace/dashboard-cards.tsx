'use client';

import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import { Alert, Button, Card, Col, Empty, Row, Table, Tag, Typography } from 'antd';
import { LoadingSkeleton } from '@/components/query-state';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { errorMessage } from '@/lib/error-messages';

import { useAuditLogs } from '../audit/api';
import { formatDate } from '../authorization/format';
import { usePermission } from '../authorization/use-permission';
import { useInvoices, useSubscription, useUsage } from '../billing/api';
import { formatMoney } from '../billing/format';
import { INVOICE_STATUS_COLOR } from '../billing/invoices';
import { UsageMeter } from '../billing/usage-summary';
import { useMembers } from '../members/api';
import { workspacePath } from '../session/post-login';
import { useWorkspace } from './workspace-context';

const RECENT = 5;
const muted = { color: 'var(--color-text-muted)' } as const;

interface CardState {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
}

/** Shared loading / error shell; `children` render once data is there. */
function DashboardCard({
  title,
  testId,
  query,
  extra,
  children,
}: {
  title: string;
  testId: string;
  query: CardState;
  extra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card title={title} extra={extra} data-testid={testId} className="h-full">
      {query.isPending ? (
        <div data-testid={`${testId}-loading`}>
          <LoadingSkeleton paragraph={{ rows: 3 }} />
        </div>
      ) : null}
      {query.isError ? (
        <Alert
          type="error"
          showIcon
          role="alert"
          title={errorMessage(query.error)}
          action={
            <Button size="small" onClick={() => void query.refetch()}>
              Retry
            </Button>
          }
        />
      ) : null}
      {!query.isPending && !query.isError ? children : null}
    </Card>
  );
}

function SubscriptionCard({ orgId, base }: { orgId: string; base: string }) {
  const subscription = useSubscription(orgId);
  const sub = subscription.data;
  return (
    <DashboardCard
      title="Plan"
      testId="card-subscription"
      query={subscription}
      extra={<Link href={`${base}/billing`}>Billing</Link>}
    >
      {sub ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <Typography.Text strong>{sub.plan.name}</Typography.Text>
            <Tag data-testid="subscription-status">{sub.status}</Tag>
          </div>
          <span style={muted}>
            {sub.trialEndsAt && sub.status === 'trialing'
              ? `Trial ends ${formatDate(sub.trialEndsAt)}`
              : `Current period ends ${formatDate(sub.currentPeriodEnd)}`}
          </span>
          {sub.cancelAtPeriodEnd ? <Tag color="orange">Cancels at period end</Tag> : null}
        </div>
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No active subscription" />
      )}
    </DashboardCard>
  );
}

function UsageCard({ orgId, base }: { orgId: string; base: string }) {
  const usage = useUsage(orgId);
  const items = (usage.data ?? []).filter((i) => i.enabled && i.limit !== null).slice(0, 4);
  return (
    <DashboardCard
      title="Usage"
      testId="card-usage"
      query={usage}
      extra={<Link href={`${base}/billing`}>Details</Link>}
    >
      {items.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No limited features to track" />
      ) : (
        <div className="flex flex-col gap-3">
          {items.map((item) => (
            <UsageMeter key={item.featureKey} item={item} />
          ))}
        </div>
      )}
    </DashboardCard>
  );
}

function MembersCard({ orgId, base }: { orgId: string; base: string }) {
  const members = useMembers(orgId, { page: 1, pageSize: RECENT, sort: '-joinedAt' });
  const total = members.data?.pagination.totalItems ?? 0;
  const items = members.data?.items ?? [];
  return (
    <DashboardCard
      title="Members"
      testId="card-members"
      query={members}
      extra={<Link href={`${base}/members`}>View all</Link>}
    >
      {items.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No members yet" />
      ) : (
        <div className="flex flex-col gap-2">
          <Typography.Text strong data-testid="members-total">
            {total} member{total === 1 ? '' : 's'}
          </Typography.Text>
          <ul className="m-0 list-none p-0">
            {items.map((m) => (
              <li key={m.id} className="flex justify-between gap-2 py-1">
                <span className="truncate">{m.user.name}</span>
                <span style={muted}>{formatDate(m.joinedAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </DashboardCard>
  );
}

function InvoicesCard({ orgId, base }: { orgId: string; base: string }) {
  const invoices = useInvoices(orgId, 1);
  const items = (invoices.data?.items ?? []).slice(0, RECENT);
  return (
    <DashboardCard
      title="Latest invoices"
      testId="card-invoices"
      query={invoices}
      extra={<Link href={`${base}/billing`}>All invoices</Link>}
    >
      {items.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No invoices yet" />
      ) : (
        <Table
          aria-label="Latest invoices"
          rowKey="id"
          size="small"
          pagination={false}
          scroll={{ x: 'max-content' }}
          dataSource={items}
          columns={[
            { title: 'Number', dataIndex: 'number', render: (n: string | null) => n ?? '—' },
            { title: 'Total', render: (_: unknown, i) => formatMoney(i.totalMinor, i.currency) },
            {
              title: 'Status',
              dataIndex: 'status',
              render: (s: keyof typeof INVOICE_STATUS_COLOR) => <Tag color={INVOICE_STATUS_COLOR[s]}>{s}</Tag>,
            },
          ]}
        />
      )}
    </DashboardCard>
  );
}

function ModulesCard({ base }: { base: string }) {
  const { context } = useWorkspace();
  const installed = context.modules.filter((m) => m.status !== 'uninstalled');
  return (
    <Card
      title="Modules"
      data-testid="card-modules"
      className="h-full"
      extra={<Link href={`${base}/modules/installed`}>Manage</Link>}
    >
      {installed.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No modules installed" />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {installed.map((m) => (
            <li key={m.key} className="flex items-center justify-between gap-2">
              {m.status === 'active' ? <Link href={`${base}/m/${encodeURIComponent(m.key)}`}>{m.name}</Link> : m.name}
              <Tag color={m.status === 'active' ? 'green' : 'default'}>{m.status}</Tag>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function ActivityCard({ orgId, base }: { orgId: string; base: string }) {
  const logs = useAuditLogs(orgId, {});
  const items = (logs.data?.pages[0]?.items ?? []).slice(0, RECENT);
  return (
    <DashboardCard
      title="Recent activity"
      testId="card-activity"
      query={logs}
      extra={<Link href={`${base}/audit-logs`}>Audit log</Link>}
    >
      {items.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No recent activity" />
      ) : (
        <ul className="m-0 list-none p-0">
          {items.map((e) => (
            <li key={e.id} className="flex justify-between gap-2 py-1">
              <span className="truncate">{e.action}</span>
              <span style={muted}>{formatDate(e.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </DashboardCard>
  );
}

/** Overview cards, each shown only when the caller holds the permission its endpoint needs. */
export function DashboardCards() {
  const { organization } = useWorkspace();
  const canBilling = usePermission(CORE_PERMISSIONS.BILLING_READ);
  const canMembers = usePermission(CORE_PERMISSIONS.MEMBERS_READ);
  const canModules = usePermission(CORE_PERMISSIONS.MODULES_READ);
  const canAudit = usePermission(CORE_PERMISSIONS.AUDIT_READ);
  const orgId = organization.id;
  const base = workspacePath(organization.slug);

  const cards: { key: string; node: ReactNode }[] = [
    ...(canBilling
      ? [
          { key: 'subscription', node: <SubscriptionCard orgId={orgId} base={base} /> },
          { key: 'usage', node: <UsageCard orgId={orgId} base={base} /> },
        ]
      : []),
    ...(canMembers ? [{ key: 'members', node: <MembersCard orgId={orgId} base={base} /> }] : []),
    ...(canModules ? [{ key: 'modules', node: <ModulesCard base={base} /> }] : []),
    ...(canBilling ? [{ key: 'invoices', node: <InvoicesCard orgId={orgId} base={base} /> }] : []),
    ...(canAudit ? [{ key: 'activity', node: <ActivityCard orgId={orgId} base={base} /> }] : []),
  ];
  if (cards.length === 0) return null;

  return (
    <Row gutter={[16, 16]} data-testid="dashboard-cards">
      {cards.map((c) => (
        <Col key={c.key} xs={24} md={12} xl={8}>
          {c.node}
        </Col>
      ))}
    </Row>
  );
}
