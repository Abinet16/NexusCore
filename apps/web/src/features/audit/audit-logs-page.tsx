'use client';

import { CORE_FEATURES, type AuditLogEntry, type AUDIT_OUTCOMES } from '@nexuscore/contracts';
import { Alert, Button, Card, DatePicker, Drawer, Form, Input, Table, type TableProps, Tag, Typography } from 'antd';
import { useMemo, useState } from 'react';

import { ApiError } from '@/lib/api-client';
import { errorMessage } from '@/lib/error-messages';

import { formatDateTime } from '../authorization/format';
import { useEntitlement } from '../billing/use-entitlement';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { useWorkspaceIds } from '../workspace/workspace-context';
import { type AuditFilters, auditExportDownloadUrl, useAuditExport, useAuditLogs, useRequestAuditExport } from './api';

const OUTCOME_COLOR: Record<(typeof AUDIT_OUTCOMES)[number], string> = {
  success: 'green',
  denied: 'orange',
  failure: 'red',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface FilterForm {
  action?: string;
  actorUserId?: string;
  resourceType?: string;
  range?: [{ toISOString(): string }, { toISOString(): string }] | null;
}

function toFilters(values: FilterForm): AuditFilters {
  const action = values.action?.trim();
  const actor = values.actorUserId?.trim();
  const type = values.resourceType?.trim();
  return {
    ...(action ? { action: action.endsWith('*') ? action : `${action}*` } : {}),
    ...(actor ? { actorUserId: actor } : {}),
    ...(type ? { resourceType: type } : {}),
    ...(values.range ? { from: values.range[0].toISOString(), to: values.range[1].toISOString() } : {}),
  };
}

const actorLabel = (e: AuditLogEntry) => (e.actorUserId ? e.actorUserId : e.actorType);

function ExportButton({ filters }: { filters: AuditFilters }) {
  const { orgId } = useWorkspaceIds();
  const entitlement = useEntitlement(CORE_FEATURES.FLAG_AUDIT_EXPORT);
  const request = useRequestAuditExport(orgId);
  const [exportId, setExportId] = useState<string | null>(null);
  const status = useAuditExport(orgId, exportId);

  if (entitlement === 'disabled') return null;

  const notEntitled = request.error instanceof ApiError && request.error.code === 'ENTITLEMENT_REQUIRED';
  const view = status.data;
  const running = request.isPending || (exportId !== null && view?.status !== 'completed' && view?.status !== 'failed');

  return (
    <div className="flex flex-col items-end gap-2">
      <Button
        loading={running}
        onClick={() => {
          setExportId(null);
          request.mutate(filters, { onSuccess: (created) => setExportId(created.id) });
        }}
      >
        Export CSV
      </Button>
      {notEntitled ? (
        <Alert type="info" showIcon role="alert" title={errorMessage(request.error)} />
      ) : request.isError ? (
        <Alert type="error" showIcon role="alert" title={errorMessage(request.error)} />
      ) : null}
      {view?.status === 'completed' ? (
        <a href={auditExportDownloadUrl(orgId, view.id)} download>
          Download export ({view.rowCount ?? 0} rows)
        </a>
      ) : null}
      {view?.status === 'failed' ? <Alert type="error" showIcon role="alert" title="The export failed." /> : null}
      {status.isError ? <Alert type="error" showIcon role="alert" title={errorMessage(status.error)} /> : null}
    </div>
  );
}

/** Audit log viewer (audit.read): filters, cursor "Load more", detail drawer and CSV export. */
export function AuditLogsPage() {
  const { orgId } = useWorkspaceIds();
  const [filters, setFilters] = useState<AuditFilters>({});
  const [selected, setSelected] = useState<AuditLogEntry | null>(null);
  const logs = useAuditLogs(orgId, filters);
  useRedirectWhenUnauthenticated(logs.error);
  const rows = useMemo(() => logs.data?.pages.flatMap((p) => p.items) ?? [], [logs.data]);

  const columns: TableProps<AuditLogEntry>['columns'] = [
    { title: 'Time', dataIndex: 'createdAt', render: (v: string) => formatDateTime(v) },
    { title: 'Actor', key: 'actor', render: (_, e) => actorLabel(e) },
    { title: 'Action', dataIndex: 'action' },
    {
      title: 'Resource',
      key: 'resource',
      render: (_, e) => (e.resourceType ? `${e.resourceType}${e.resourceId ? ` ${e.resourceId}` : ''}` : '—'),
    },
    {
      title: 'Outcome',
      dataIndex: 'outcome',
      render: (v: AuditLogEntry['outcome']) => <Tag color={OUTCOME_COLOR[v]}>{v}</Tag>,
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <Typography.Title level={1} className="!mb-0 !text-2xl">
        Audit log
      </Typography.Title>
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <Form<FilterForm> layout="inline" onFinish={(values) => setFilters(toFilters(values))} className="gap-y-2">
            <Form.Item name="action" label="Action prefix">
              <Input placeholder="billing." allowClear />
            </Form.Item>
            <Form.Item name="actorUserId" label="Actor" rules={[{ pattern: UUID, message: 'Enter a user id (UUID).' }]}>
              <Input placeholder="User id" allowClear />
            </Form.Item>
            <Form.Item name="resourceType" label="Resource type">
              <Input placeholder="member" allowClear />
            </Form.Item>
            <Form.Item name="range" label="Date range">
              <DatePicker.RangePicker showTime />
            </Form.Item>
            <Button type="primary" htmlType="submit">
              Apply filters
            </Button>
          </Form>
          <ExportButton filters={filters} />
        </div>
      </Card>
      {logs.isError ? (
        <Alert
          type="error"
          showIcon
          role="alert"
          title={errorMessage(logs.error)}
          action={
            <Button size="small" onClick={() => void logs.refetch()}>
              Retry
            </Button>
          }
        />
      ) : null}
      <Table<AuditLogEntry>
        aria-label="Audit log entries"
        scroll={{ x: 'max-content' }}
        rowKey="id"
        size="small"
        columns={columns}
        dataSource={rows}
        loading={logs.isPending}
        pagination={false}
        onRow={(entry) => ({ onClick: () => setSelected(entry), className: 'cursor-pointer' })}
        locale={{ emptyText: 'No audit entries match these filters.' }}
      />
      {logs.hasNextPage ? (
        <Button className="self-center" loading={logs.isFetchingNextPage} onClick={() => void logs.fetchNextPage()}>
          Load more
        </Button>
      ) : null}
      <Drawer
        open={selected !== null}
        onClose={() => setSelected(null)}
        title={selected?.action ?? 'Audit entry'}
        size="large"
      >
        {selected ? (
          <pre data-testid="audit-detail" className="overflow-auto text-xs">
            {JSON.stringify(selected, null, 2)}
          </pre>
        ) : null}
      </Drawer>
    </div>
  );
}
