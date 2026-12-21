'use client';

import { CORE_PERMISSIONS, type Role } from '@nexuscore/contracts';
import {
  Alert,
  App,
  Button,
  Card,
  Empty,
  Form,
  Modal,
  Select,
  Space,
  Table,
  type TableProps,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';

import { errorMessage } from '@/lib/error-messages';

import { PermissionGate } from '../authorization/permission-gate';
import { usePermission } from '../authorization/use-permission';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { useWorkspace } from '../workspace/workspace-context';
import { useDeleteRole, usePermissionCatalog, useRoles } from './api';
import { RoleEditor } from './role-editor';

type EditorState = { mode: 'create'; role: null } | { mode: 'edit'; role: Role } | null;

function DeleteRoleModal({ role, roles, onClose }: { role: Role | null; roles: Role[]; onClose: () => void }) {
  const { message } = App.useApp();
  const { organization } = useWorkspace();
  const remove = useDeleteRole(organization.id);
  const [form] = Form.useForm<{ reassignToRoleId?: string }>();

  return (
    <Modal
      open={Boolean(role)}
      title={role ? `Delete role “${role.name}”?` : 'Delete role'}
      okText="Delete role"
      okButtonProps={{ danger: true, loading: remove.isPending }}
      onCancel={onClose}
      onOk={() => form.submit()}
      destroyOnHidden
    >
      {remove.isError ? (
        <Alert type="error" showIcon role="alert" className="!mb-3" title={errorMessage(remove.error)} />
      ) : null}
      <Typography.Paragraph>
        {role?.memberCount
          ? `${role.memberCount} member assignment${role.memberCount === 1 ? '' : 's'} use this role. They are removed, or moved to the role you choose below.`
          : 'No members currently have this role.'}
      </Typography.Paragraph>
      <Form
        form={form}
        layout="vertical"
        preserve={false}
        onFinish={({ reassignToRoleId }) => {
          if (!role) return;
          remove.mutate(
            { roleId: role.id, ...(reassignToRoleId ? { reassignToRoleId } : {}) },
            {
              onSuccess: () => {
                void message.success(`Role “${role.name}” deleted.`);
                onClose();
              },
            },
          );
        }}
      >
        <Form.Item name="reassignToRoleId" label="Move assignments to (optional)">
          <Select
            allowClear
            placeholder="Do not reassign"
            options={roles
              .filter((r) => r.id !== role?.id && !(r.isSystem && r.key === 'owner'))
              .map((r) => ({ value: r.id, label: r.name }))}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}

/** `/o/[orgSlug]/roles` — system roles (read-only) and custom roles with the permission matrix editor. */
export function RolesPage() {
  const { organization } = useWorkspace();
  const canManage = usePermission(CORE_PERMISSIONS.ROLES_MANAGE);
  const roles = useRoles(organization.id);
  const catalog = usePermissionCatalog(organization.id);
  useRedirectWhenUnauthenticated(roles.error ?? catalog.error);

  const [editor, setEditor] = useState<EditorState>(null);
  const [deleting, setDeleting] = useState<Role | null>(null);

  const columns: TableProps<Role>['columns'] = [
    {
      key: 'name',
      title: 'Role',
      render: (_v, role) => (
        <div className="flex flex-col">
          <span className="font-medium">{role.name}</span>
          <code className="text-xs text-[var(--color-text-muted)]">{role.key}</code>
        </div>
      ),
    },
    {
      key: 'type',
      title: 'Type',
      render: (_v, role) => (role.isSystem ? <Tag>System</Tag> : <Tag color="purple">Custom</Tag>),
    },
    {
      key: 'description',
      title: 'Description',
      responsive: ['lg'],
      render: (_v, role) => role.description ?? <Typography.Text type="secondary">—</Typography.Text>,
    },
    { key: 'permissions', title: 'Permissions', render: (_v, role) => role.permissionKeys.length },
    { key: 'members', title: 'Members', dataIndex: 'memberCount', responsive: ['md'] },
    {
      key: 'actions',
      title: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (_v, role) => (
        <Space size="small" wrap className="justify-end">
          <Button
            size="small"
            onClick={() => setEditor({ mode: 'edit', role })}
            aria-label={`${role.isSystem || !canManage ? 'View' : 'Edit'} role ${role.name}`}
          >
            {role.isSystem || !canManage ? 'View' : 'Edit'}
          </Button>
          {!role.isSystem && canManage ? (
            <Button size="small" danger onClick={() => setDeleting(role)} aria-label={`Delete role ${role.name}`}>
              Delete
            </Button>
          ) : null}
        </Space>
      ),
    },
  ];

  const error = roles.error ?? catalog.error;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Typography.Title level={1} className="!mb-1 !text-2xl">
            Roles & permissions
          </Typography.Title>
          <Typography.Text type="secondary">
            Roles bundle permissions. System roles are built in; custom roles are yours to define.
          </Typography.Text>
        </div>
        <PermissionGate permission={CORE_PERMISSIONS.ROLES_MANAGE}>
          <Button type="primary" disabled={!catalog.data} onClick={() => setEditor({ mode: 'create', role: null })}>
            Create role
          </Button>
        </PermissionGate>
      </div>

      <Card>
        {error ? (
          <Alert
            type="error"
            showIcon
            role="alert"
            className="!mb-4"
            title={errorMessage(error)}
            action={
              <Button
                size="small"
                onClick={() => {
                  void roles.refetch();
                  void catalog.refetch();
                }}
              >
                Retry
              </Button>
            }
          />
        ) : null}
        <Table<Role>
          rowKey="id"
          columns={columns}
          dataSource={roles.data ?? []}
          loading={roles.isPending && !roles.isError}
          pagination={false}
          scroll={{ x: 'max-content' }}
          aria-label="Roles"
          locale={{ emptyText: <Empty description="No roles" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
        />
      </Card>

      {editor && catalog.data ? (
        <RoleEditor
          key={editor.role?.id ?? 'new'}
          open
          mode={editor.mode}
          role={editor.role}
          catalog={catalog.data}
          canManage={canManage}
          onClose={() => setEditor(null)}
        />
      ) : null}
      {deleting ? (
        <DeleteRoleModal key={deleting.id} role={deleting} roles={roles.data ?? []} onClose={() => setDeleting(null)} />
      ) : null}
    </div>
  );
}
