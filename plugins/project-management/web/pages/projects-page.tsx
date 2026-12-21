import { Alert, Button, Empty, Flex, Input, Popconfirm, Segmented, Space, Table, Tag, Typography, App } from 'antd';
import { useState } from 'react';

import type { ModulePageProps } from '@nexuscore/plugin-sdk/web';

import type { ProjectStatus, ProjectView } from '../../shared/types';
import { pmErrorMessage, useDeleteProject, useProjectAction, useProjects } from '../api';
import { ProjectFormModal } from '../components/project-form-modal';
import { modulePath, permissionChecker } from '../hooks';

type Filter = ProjectStatus | 'ALL';
const PAGE_SIZE = 20;

/** `/projects` — list, create, edit, archive/restore and delete projects. */
export function ProjectsPage({ organizationId, orgSlug, moduleKey, permissions }: ModulePageProps) {
  const can = permissionChecker(permissions);
  const { message } = App.useApp();
  const [filter, setFilter] = useState<Filter>('ACTIVE');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<ProjectView | 'new' | null>(null);

  const projects = useProjects(organizationId, {
    page,
    pageSize: PAGE_SIZE,
    ...(filter === 'ALL' ? {} : { status: filter }),
    ...(search ? { q: search } : {}),
  });
  const action = useProjectAction(organizationId);
  const remove = useDeleteProject(organizationId);

  const run = (promise: Promise<unknown>, success: string) =>
    promise.then(
      () => void message.success(success),
      (error: unknown) => void message.error(pmErrorMessage(error)),
    );

  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="center" wrap gap={12}>
        <Space wrap>
          <Segmented<Filter>
            aria-label="Project status"
            value={filter}
            onChange={(v) => {
              setFilter(v);
              setPage(1);
            }}
            options={[
              { value: 'ACTIVE', label: 'Active' },
              { value: 'ARCHIVED', label: 'Archived' },
              { value: 'ALL', label: 'All' },
            ]}
          />
          <Input.Search
            allowClear
            placeholder="Search projects"
            aria-label="Search projects"
            onSearch={(v) => {
              setSearch(v.trim());
              setPage(1);
            }}
            style={{ width: 240 }}
          />
        </Space>
        {can.canCreateProject ? (
          <Button type="primary" onClick={() => setEditing('new')}>
            New project
          </Button>
        ) : null}
      </Flex>

      {projects.isError ? (
        <Alert
          type="error"
          showIcon
          role="alert"
          title={pmErrorMessage(projects.error)}
          action={
            <Button size="small" onClick={() => void projects.refetch()}>
              Retry
            </Button>
          }
        />
      ) : null}

      <Table<ProjectView>
        aria-label="Projects"
        rowKey="id"
        loading={projects.isLoading}
        dataSource={projects.data?.items ?? []}
        scroll={{ x: 'max-content' }}
        locale={{
          emptyText: projects.isLoading ? (
            ' '
          ) : (
            <Empty description={filter === 'ARCHIVED' ? 'No archived projects' : 'No projects yet'} />
          ),
        }}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total: projects.data?.totalItems ?? 0,
          showSizeChanger: false,
          onChange: setPage,
          hideOnSinglePage: true,
        }}
        columns={[
          {
            title: 'Name',
            dataIndex: 'name',
            render: (name: string, p) => (
              <div>
                <a href={modulePath(orgSlug, moduleKey, `/projects/${p.id}`)}>{name}</a>
                {p.description ? (
                  <Typography.Paragraph type="secondary" ellipsis style={{ margin: 0, maxWidth: 420 }}>
                    {p.description}
                  </Typography.Paragraph>
                ) : null}
              </div>
            ),
          },
          {
            title: 'Status',
            dataIndex: 'status',
            render: (s: ProjectStatus) => (
              <Tag color={s === 'ACTIVE' ? 'green' : 'default'}>{s === 'ACTIVE' ? 'Active' : 'Archived'}</Tag>
            ),
          },
          { title: 'Tasks', dataIndex: 'taskCount', align: 'right' },
          {
            title: 'Actions',
            key: 'actions',
            render: (_: unknown, p) => (
              <Space>
                {can.canUpdateProject ? (
                  <>
                    <Button size="small" onClick={() => setEditing(p)}>
                      Edit
                    </Button>
                    {p.status === 'ACTIVE' ? (
                      <Button
                        size="small"
                        loading={action.isPending && action.variables?.id === p.id}
                        onClick={() =>
                          void run(action.mutateAsync({ id: p.id, action: 'archive' }), 'Project archived')
                        }
                      >
                        Archive
                      </Button>
                    ) : (
                      <Button
                        size="small"
                        loading={action.isPending && action.variables?.id === p.id}
                        onClick={() =>
                          void run(action.mutateAsync({ id: p.id, action: 'restore' }), 'Project restored')
                        }
                      >
                        Restore
                      </Button>
                    )}
                  </>
                ) : null}
                {can.canDeleteProject ? (
                  <Popconfirm
                    title="Delete this project?"
                    description="Its tasks are deleted too. This cannot be undone."
                    okText="Delete"
                    okButtonProps={{ danger: true }}
                    onConfirm={() => run(remove.mutateAsync(p.id), 'Project deleted')}
                  >
                    <Button size="small" danger>
                      Delete
                    </Button>
                  </Popconfirm>
                ) : null}
              </Space>
            ),
          },
        ]}
      />

      <ProjectFormModal
        orgId={organizationId}
        open={editing !== null}
        project={editing && editing !== 'new' ? editing : undefined}
        onClose={() => setEditing(null)}
      />
    </Flex>
  );
}

export default ProjectsPage;
