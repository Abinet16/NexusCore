'use client';

import type { UsageRecordView, UsageSummary as UsageSummaryView } from '@nexuscore/contracts';
import { Button, Card, Progress, Table } from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';
import { useState } from 'react';

import { formatDate } from '../authorization/format';
import { useUsage, useUsageRecords } from './api';
import { formatLimit } from './format';

const fmt = (n: number | null) => (n === null ? '—' : n.toLocaleString());

/** One meter: progress bar when both used and limit are known. */
export function UsageMeter({ item }: { item: UsageSummaryView }) {
  const { used, limit } = item;
  const percent = used !== null && limit !== null && limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div className="flex flex-col gap-1" data-testid={`usage-${item.featureKey}`}>
      <div className="flex justify-between text-sm">
        <span className="font-medium">{item.featureKey}</span>
        <span>
          {fmt(used)} / {formatLimit(limit)}
        </span>
      </div>
      <Progress
        percent={percent}
        showInfo={limit !== null && used !== null}
        status={limit !== null && used !== null && used >= limit ? 'exception' : 'normal'}
        aria-label={`${item.featureKey} usage`}
      />
      {item.periodStart && item.periodEnd ? (
        <span className="text-xs text-gray-500">
          {formatDate(item.periodStart)} – {formatDate(item.periodEnd)}
        </span>
      ) : null}
    </div>
  );
}

export function UsageSummary({ orgId }: { orgId: string }) {
  const usage = useUsage(orgId);
  return (
    <Card title="Usage">
      {usage.isPending ? <LoadingSkeleton /> : null}
      {usage.isError ? <QueryError error={usage.error} retry={() => void usage.refetch()} /> : null}
      {usage.data?.length === 0 ? <p>No usage to show.</p> : null}
      <div className="flex flex-col gap-4">
        {usage.data
          ?.filter((i) => i.enabled)
          .map((i) => (
            <UsageMeter key={i.featureKey} item={i} />
          ))}
      </div>
    </Card>
  );
}

/** Cursor-paginated usage records (previous/next over a cursor stack). */
export function UsageRecordsTable({ orgId }: { orgId: string }) {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors[cursors.length - 1] ?? null;
  const records = useUsageRecords(orgId, cursor);
  const next = records.data?.nextCursor ?? null;
  return (
    <Card title="Usage records">
      {records.isError ? <QueryError error={records.error} retry={() => void records.refetch()} /> : null}
      <Table<UsageRecordView>
        aria-label="Usage records"
        locale={{ emptyText: 'No usage recorded in this period.' }}
        scroll={{ x: 'max-content' }}
        rowKey="id"
        size="small"
        loading={records.isPending}
        dataSource={records.data?.items ?? []}
        pagination={false}
        columns={[
          { title: 'Feature', dataIndex: 'featureKey' },
          { title: 'Quantity', dataIndex: 'quantity', render: (q: number) => q.toLocaleString() },
          { title: 'Occurred', dataIndex: 'occurredAt', render: (d: string) => formatDate(d) },
          { title: 'Source', dataIndex: 'source', render: (s: string | null) => s ?? '—' },
        ]}
      />
      <div className="mt-3 flex justify-end gap-2">
        <Button size="small" disabled={cursors.length <= 1} onClick={() => setCursors((c) => c.slice(0, -1))}>
          Previous
        </Button>
        <Button size="small" disabled={!next} onClick={() => next && setCursors((c) => [...c, next])}>
          Next
        </Button>
      </div>
    </Card>
  );
}

export function UsageSection({ orgId }: { orgId: string }) {
  return (
    <div className="flex flex-col gap-4">
      <UsageSummary orgId={orgId} />
      <UsageRecordsTable orgId={orgId} />
    </div>
  );
}
