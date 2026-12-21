import { Alert, Skeleton, Space, Statistic, Typography } from 'antd';

import { useSummary } from '../api';
import { modulePath } from '../hooks';

/** Dashboard overview widget: project and task figures. Props are supplied by the host's widget registry. */
export function ProjectsWidget({ orgId, orgSlug, moduleKey }: { orgId: string; orgSlug: string; moduleKey: string }) {
  const summary = useSummary(orgId);
  if (summary.isLoading) return <Skeleton active paragraph={{ rows: 1 }} title={false} aria-busy />;
  if (summary.isError || !summary.data)
    return <Alert type="warning" showIcon role="alert" title="Project figures are unavailable right now." />;
  const s = summary.data;
  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      <Space size={32} wrap>
        <Statistic
          title="Active projects"
          value={s.activeProjects}
          suffix={s.limit !== null ? `/ ${s.limit}` : undefined}
        />
        <Statistic title="Open tasks" value={s.openTasks} />
        <Statistic title="Completed tasks" value={s.completedTasks} />
      </Space>
      <Typography.Link href={modulePath(orgSlug, moduleKey, '/projects')}>View projects</Typography.Link>
    </Space>
  );
}

export default ProjectsWidget;
