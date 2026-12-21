'use client';

import { useQuery } from '@tanstack/react-query';
import { Alert, Card, Descriptions, Tag } from 'antd';
import { LoadingSkeleton } from '@/components/query-state';

import { queryKeys } from '@/lib/query-keys';

import { fetchReadiness, HEALTH_TARGETS, type HealthTarget, type ReadinessReport } from './health';

const STATUS_COLOR: Record<ReadinessReport['status'], string> = { ok: 'green', degraded: 'gold', down: 'red' };

function ServiceCard({ target, label }: { target: HealthTarget; label: string }) {
  const query = useQuery({
    queryKey: queryKeys.system.health(target),
    queryFn: ({ signal }) => fetchReadiness(target, { signal }),
    refetchInterval: 10_000,
    retry: false,
  });

  return (
    <Card
      title={label}
      extra={
        query.data ? (
          <Tag color={STATUS_COLOR[query.data.status]} data-testid={`status-${target}`}>
            {query.data.status}
          </Tag>
        ) : query.isError ? (
          <Tag color="red" data-testid={`status-${target}`}>
            unreachable
          </Tag>
        ) : null
      }
    >
      {query.isPending ? <LoadingSkeleton paragraph={{ rows: 2 }} /> : null}
      {query.isError ? <Alert type="error" showIcon title={query.error.message} role="alert" /> : null}
      {query.data ? (
        <Descriptions
          size="small"
          column={1}
          items={Object.entries(query.data.checks).map(([name, check]) => ({
            key: name,
            label: name,
            children: (
              <span>
                <Tag color={check.status === 'up' ? 'green' : 'red'}>{check.status}</Tag>
                {check.latencyMs !== undefined ? `${check.latencyMs} ms` : null}
                {check.error ? ` — ${check.error}` : null}
              </span>
            ),
          }))}
        />
      ) : null}
    </Card>
  );
}

/** Readiness of core-api and billing-service through the web rewrites (refreshes every 10 s). */
export function SystemStatus() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {HEALTH_TARGETS.map((t) => (
        <ServiceCard key={t.target} {...t} />
      ))}
    </div>
  );
}
