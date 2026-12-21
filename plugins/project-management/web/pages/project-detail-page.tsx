import { Alert, Button, Empty, Flex, Popconfirm, Select, Skeleton, Space, Table, Tag, Typography, App } from 'antd';
import { useState } from 'react';

import type { ModulePageProps } from '@nexuscore/plugin-sdk/web';

import type { TaskView } from '../../shared/types';
import {
  pmErrorMessage,
  useAssignees,
  useDeleteTask,
  useProject,
  useTasks,
  useTaskStatuses,
  useUpdateTask,
} from '../api';
import { labelOf, TaskFormModal } from '../components/task-form-modal';
import { modulePath, permissionChecker } from '../hooks';

/** `/projects/:projectId` — project header and its tasks: add, change status, assign to a member, delete. */
export function ProjectDetailPage({ organizationId, orgSlug, moduleKey, params, permissions }: ModulePageProps) {
  const projectId = params.projectId ?? '';
  const can = permissionChecker(permissions);
  const { message } = App.useApp();
  const [adding, setAdding] = useState(false);

  const project = useProject(organizationId, projectId);
  const tasks = useTasks(organizationId, projectId);
  const statuses = useTaskStatuses(organizationId);
  const assignees = useAssignees(organizationId, can.canManageTasks && can.canListMembers);
  const update = useUpdateTask(organizationId, projectId);
  const remove = useDeleteTask(organizationId, projectId);

  const back = <a href={modulePath(orgSlug, moduleKey, '/projects')}>← All projects</a>;
  if (project.isLoading) return <Skeleton active aria-busy />;
  if (project.isError || !project.data)
    return (
      <Flex vertical gap={12}>
        {back}
        <Alert type="error" showIcon role="alert" title={pmErrorMessage(project.error)} />
      </Flex>
    );

  const archived = project.data.status === 'ARCHIVED';
  const readOnly = archived || !can.canManageTasks;
  const statusList = statuses.data?.statuses ?? [];
  const run = (promise: Promise<unknown>) =>
    promise.then(
      () => undefined,
      (error: unknown) => void message.error(pmErrorMessage(error)),
    );

  return (
    <Flex vertical gap={16}>
      {back}
      <div>
        <Space align="center">
          <Typography.Title level={2} style={{ margin: 0 }}>
            {project.data.name}
          </Typography.Title>
          <Tag color={archived ? 'default' : 'green'}>{archived ? 'Archived' : 'Active'}</Tag>
        </Space>
        {project.data.description ? (
          <Typography.Paragraph type="secondary">{project.data.description}</Typography.Paragraph>
        ) : null}
      </div>

      {archived ? (
        <Alert type="info" showIcon title="This project is archived. Restore it to change its tasks." />
      ) : null}

      <Flex justify="space-between" align="center">
        <Typography.Title level={3} style={{ margin: 0 }}>
          Tasks
        </Typography.Title>
        {!readOnly ? (
          <Button type="primary" onClick={() => setAdding(true)}>
            Add task
          </Button>
        ) : null}
      </Flex>

      {tasks.isError ? (
        <Alert
          type="error"
          showIcon
          role="alert"
          title={pmErrorMessage(tasks.error)}
          action={
            <Button size="small" onClick={() => void tasks.refetch()}>
              Retry
            </Button>
          }
        />
      ) : null}

      <Table<TaskView>
        aria-label="Tasks"
        rowKey="id"
        loading={tasks.isLoading}
        dataSource={tasks.data?.items ?? []}
        pagination={false}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: tasks.isLoading ? ' ' : <Empty description="No tasks yet" /> }}
        columns={[
          { title: 'Title', dataIndex: 'title' },
          {
            title: 'Status',
            dataIndex: 'status',
            render: (status: string, t) =>
              readOnly ? (
                <Tag>{labelOf(status)}</Tag>
              ) : (
                <Select
                  aria-label={`Status of ${t.title}`}
                  size="small"
                  value={status}
                  style={{ minWidth: 140 }}
                  options={[...new Set([...statusList, status])].map((s) => ({ value: s, label: labelOf(s) }))}
                  onChange={(next) => void run(update.mutateAsync({ id: t.id, status: next }))}
                />
              ),
          },
          {
            title: 'Assignee',
            key: 'assignee',
            render: (_: unknown, t) =>
              readOnly || !assignees.data ? (
                (t.assignee?.name ?? <Typography.Text type="secondary">Unassigned</Typography.Text>)
              ) : (
                <Select
                  aria-label={`Assignee of ${t.title}`}
                  size="small"
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder="Unassigned"
                  value={t.assigneeUserId ?? undefined}
                  style={{ minWidth: 180 }}
                  options={assignees.data.map((a) => ({ value: a.userId, label: a.name }))}
                  onChange={(next) => void run(update.mutateAsync({ id: t.id, assigneeUserId: next ?? null }))}
                />
              ),
          },
          {
            title: 'Due',
            dataIndex: 'dueAt',
            render: (d: string | null) => (d ? new Date(d).toLocaleDateString() : '—'),
          },
          {
            title: 'Actions',
            key: 'actions',
            render: (_: unknown, t) =>
              readOnly ? null : (
                <Popconfirm
                  title="Delete this task?"
                  okText="Delete"
                  okButtonProps={{ danger: true }}
                  onConfirm={() => run(remove.mutateAsync(t.id))}
                >
                  <Button size="small" danger aria-label={`Delete ${t.title}`}>
                    Delete
                  </Button>
                </Popconfirm>
              ),
          },
        ]}
      />

      <TaskFormModal
        orgId={organizationId}
        projectId={projectId}
        open={adding}
        statuses={statusList}
        assignees={assignees.data}
        onClose={() => setAdding(false)}
      />
    </Flex>
  );
}

export default ProjectDetailPage;
