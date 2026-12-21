'use client';

import { AUDIT_OUTCOMES, type AuditLogEntry } from '@nexuscore/contracts';
import { Button, Card, DatePicker, Drawer, Form, Input, Select, Table, type TableProps, Tag } from 'antd';
import { useMemo, useState } from 'react';

import { formatDateTime } from '../authorization/format';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { AdminPageHeader, QueryError } from './admin-ui';
import { type AdminAuditFilters, useAdminAuditLogs } from './api';

const OUTCOME_COLOR: Record<(typeof AUDIT_OUTCOMES)[number], string> = {
  success: 'green',
  denied: 'orange',
  failure: 'red',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface FilterForm {
  action?: string;
  organizationId?: string;
  actorUserId?: string;
  resourceType?: string;
  outcome?: string;
  range?: [{ toISOString(): string }, { toISOString(): string }] | null;
}

function toFilters(v: FilterForm): AdminAuditFilters {
  const action = v.action?.trim();
  const org = v.organizationId?.trim();
  const actor = v.actorUserId?.trim();
  const type = v.resourceType?.trim();
  return {
    ...(action ? { action: action.endsWith('*') ? action : `${action}*` } : {}),
    ...(org ? { organizationId: org } : {}),
    ...(actor ? { actorUserId: actor } : {}),
    ...(type ? { resourceType: type } : {}),
    ...(v.outcome ? { outcome: v.outcome } : {}),
    ...(v.range ? { from: v.range[0].toISOString(), to: v.range[1].toISOString() } : {}),
  };
}

/** `/admin/activity` — platform-wide audit log (cursor pagination), filters and detail drawer. */
export function AdminActivityPage() {
  const [filters, setFilters] = useState<AdminAuditFilters>({});
  const [selected, setSelected] = useState<AuditLogEntry | null>(null);
  const logs = useAdminAuditLogs(filters);
  useRedirectWhenUnauthenticated(logs.error);
  const rows = useMemo(() => logs.data?.pages.flatMap((p) => p.items) ?? [], [logs.data]);

  const columns: TableProps<AuditLogEntry>['columns'] = [
    { title: 'Time', dataIndex: 'createdAt', render: (v: string) => formatDateTime(v) },
    { title: 'Actor', key: 'actor', render: (_v, e) => e.actorUserId ?? e.actorType },
    { title: 'Action', dataIndex: 'action' },
    { title: 'Organization', key: 'org', render: (_v, e) => e.organizationId ?? '—' },
    {
      title: 'Outcome',
      dataIndex: 'outcome',
      render: (v: AuditLogEntry['outcome']) => <Tag color={OUTCOME_COLOR[v]}>{v}</Tag>,
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader title="Activity" description="Platform-wide audit log." />
      <Card>
        <Form<FilterForm> layout="inline" onFinish={(v) => setFilters(toFilters(v))} className="gap-y-2">
          <Form.Item name="action" label="Action prefix">
            <Input placeholder="platform." allowClear />
          </Form.Item>
          <Form.Item
            name="organizationId"
            label="Organization"
            rules={[{ pattern: UUID, message: 'Enter an organization id (UUID).' }]}
          >
            <Input placeholder="Organization id" allowClear />
          </Form.Item>
          <Form.Item name="actorUserId" label="Actor" rules={[{ pattern: UUID, message: 'Enter a user id (UUID).' }]}>
            <Input placeholder="User id" allowClear />
          </Form.Item>
          <Form.Item name="resourceType" label="Resource type">
            <Input placeholder="organization" allowClear />
          </Form.Item>
          <Form.Item name="outcome" label="Outcome">
            <Select
              allowClear
              placeholder="Any"
              className="min-w-32"
              options={AUDIT_OUTCOMES.map((value) => ({ value, label: value }))}
            />
          </Form.Item>
          <Form.Item name="range" label="Date range">
            <DatePicker.RangePicker showTime />
          </Form.Item>
          <Button type="primary" htmlType="submit">
            Apply filters
          </Button>
        </Form>
      </Card>
      {logs.isError ? <QueryError error={logs.error} retry={() => void logs.refetch()} /> : null}
      <Table<AuditLogEntry>
        rowKey="id"
        size="small"
        aria-label="Platform activity"
        columns={columns}
        dataSource={rows}
        loading={logs.isPending}
        pagination={false}
        scroll={{ x: 'max-content' }}
        onRow={(entry) => ({ onClick: () => setSelected(entry), className: 'cursor-pointer' })}
        locale={{ emptyText: 'No activity matches these filters.' }}
      />
      {logs.hasNextPage ? (
        <Button className="self-center" loading={logs.isFetchingNextPage} onClick={() => void logs.fetchNextPage()}>
          Load more
        </Button>
      ) : null}
      <Drawer
        open={selected !== null}
        onClose={() => setSelected(null)}
        title={selected?.action ?? 'Entry'}
        size="large"
      >
        {selected ? (
          <pre data-testid="activity-detail" className="overflow-auto text-xs">
            {JSON.stringify(selected, null, 2)}
          </pre>
        ) : null}
      </Drawer>
    </div>
  );
}
