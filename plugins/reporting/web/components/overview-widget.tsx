import { Alert, Skeleton, Space, Statistic, Typography } from 'antd';

import { useOverview } from '../api';
import { modulePath } from '../hooks';

/** Dashboard overview widget: 7-day activity and member headcount. Props are supplied by the host's widget registry. */
export function ReportingWidget({ orgId, orgSlug, moduleKey }: { orgId: string; orgSlug: string; moduleKey: string }) {
  const overview = useOverview(orgId, 7);
  if (overview.isLoading) return <Skeleton active paragraph={{ rows: 1 }} title={false} aria-busy />;
  if (overview.isError || !overview.data)
    return <Alert type="warning" showIcon role="alert" title="Report figures are unavailable right now." />;
  const o = overview.data;
  const joined = o.members.growth.reduce((n, p) => n + p.joined, 0);
  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      <Space size={32} wrap>
        <Statistic title="Members" value={o.members.total} />
        <Statistic title="Joined (7 days)" value={joined} />
        <Statistic title="Activity (7 days)" value={o.activity.total} />
      </Space>
      <Typography.Link href={modulePath(orgSlug, moduleKey, '/dashboards')}>Open reports</Typography.Link>
    </Space>
  );
}

export default ReportingWidget;
