'use client';

import type { AdminUserSummary, PlatformRole } from '@nexuscore/contracts';
import { PAGE_SIZE_DEFAULT } from '@nexuscore/contracts';
import { App, Button, Card, Descriptions, Drawer, Input, Select, Space, type TableProps, Tag, Typography } from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';
import { useState } from 'react';

import { errorMessage } from '@/lib/error-messages';

import { formatDateTime } from '../authorization/format';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { usePlatformAccess } from './access';
import { AdminPageHeader, AdminTable } from './admin-ui';
import { type AdminUsersQuery, useAdminUser, useAdminUsers, useDisableUser, useEnableUser } from './api';

const ROLE_LABEL: Record<PlatformRole, string> = {
  user: 'User',
  platform_support: 'Platform support',
  platform_admin: 'Platform admin',
};

function UserDrawer({ userId, onClose }: { userId: string | null; onClose: () => void }) {
  const { message, modal } = App.useApp();
  const { canManage } = usePlatformAccess();
  const detail = useAdminUser(userId);
  const disable = useDisableUser();
  const enable = useEnableUser();
  const user = detail.data;
  const fail = (error: unknown) => void message.error(errorMessage(error));

  const confirmDisable = () =>
    user &&
    modal.confirm({
      title: `Disable ${user.email}?`,
      content: 'The user cannot sign in and all of their sessions are revoked immediately.',
      okText: 'Disable user',
      okButtonProps: { danger: true },
      onOk: () => disable.mutateAsync(user.id).then(() => void message.success(`${user.email} was disabled.`), fail),
    });
  const confirmEnable = () =>
    user &&
    modal.confirm({
      title: `Enable ${user.email}?`,
      content: 'The user can sign in again.',
      okText: 'Enable user',
      onOk: () => enable.mutateAsync(user.id).then(() => void message.success(`${user.email} was enabled.`), fail),
    });

  return (
    <Drawer open={userId !== null} onClose={onClose} size={520} title={user?.name ?? 'User'} destroyOnHidden>
      {detail.isPending ? (
        <LoadingSkeleton />
      ) : detail.isError ? (
        <QueryError error={detail.error} retry={() => void detail.refetch()} />
      ) : user ? (
        <div className="flex flex-col gap-4">
          <Descriptions column={1} size="small" bordered>
            <Descriptions.Item label="Email">
              {user.email} {user.emailVerified ? <Tag color="green">verified</Tag> : <Tag>unverified</Tag>}
            </Descriptions.Item>
            <Descriptions.Item label="Platform role">{ROLE_LABEL[user.platformRole]}</Descriptions.Item>
            <Descriptions.Item label="Status">
              {user.disabledAt ? <Tag color="red">disabled</Tag> : <Tag color="green">active</Tag>}
            </Descriptions.Item>
            <Descriptions.Item label="Created">{formatDateTime(user.createdAt)}</Descriptions.Item>
          </Descriptions>
          <div>
            <Typography.Title level={3} className="!text-base">
              Memberships
            </Typography.Title>
            {user.memberships.length === 0 ? (
              <Typography.Text type="secondary">Not a member of any organization.</Typography.Text>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {user.memberships.map((m) => (
                  <li key={m.organizationId} className="flex items-center justify-between gap-2">
                    <span>
                      {m.organizationName}{' '}
                      <code className="text-xs text-[var(--color-text-muted)]">{m.organizationSlug}</code>
                    </span>
                    <Tag>{m.status}</Tag>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {canManage && !user.disabledAt ? (
            <Button danger className="self-start" loading={disable.isPending} onClick={confirmDisable}>
              Disable user
            </Button>
          ) : null}
          {canManage && user.disabledAt ? (
            <Button className="self-start" loading={enable.isPending} onClick={confirmEnable}>
              Enable user
            </Button>
          ) : null}
        </div>
      ) : null}
    </Drawer>
  );
}

/** `/admin/users` — search, status / platform-role filters, detail drawer with memberships. */
export function AdminUsersPage() {
  const [query, setQuery] = useState<AdminUsersQuery>({ page: 1, pageSize: PAGE_SIZE_DEFAULT });
  const [selected, setSelected] = useState<string | null>(null);
  const users = useAdminUsers(query);
  useRedirectWhenUnauthenticated(users.error);
  const update = (patch: AdminUsersQuery) => setQuery((prev) => ({ ...prev, page: 1, ...patch }));

  const columns: TableProps<AdminUserSummary>['columns'] = [
    {
      key: 'name',
      title: 'User',
      render: (_v, u) => (
        <div className="flex flex-col">
          <span className="font-medium">{u.name}</span>
          <span className="text-xs text-[var(--color-text-muted)]">{u.email}</span>
        </div>
      ),
    },
    { key: 'role', title: 'Platform role', render: (_v, u) => ROLE_LABEL[u.platformRole] },
    {
      key: 'status',
      title: 'Status',
      render: (_v, u) => (u.disabledAt ? <Tag color="red">disabled</Tag> : <Tag color="green">active</Tag>),
    },
    { key: 'created', title: 'Created', render: (_v, u) => formatDateTime(u.createdAt) },
    {
      key: 'actions',
      title: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (_v, u) => (
        <Button size="small" onClick={() => setSelected(u.id)} aria-label={`View ${u.email}`}>
          View
        </Button>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader title="Users" description="All user accounts on the platform." />
      <Card>
        <Space wrap className="!mb-4 w-full">
          <Input.Search
            allowClear
            placeholder="Search name or email"
            aria-label="Search users"
            className="md:w-72"
            onSearch={(value) => update({ q: value.trim() || undefined })}
          />
          <Select<'active' | 'disabled' | undefined>
            allowClear
            placeholder="Any status"
            aria-label="Filter by status"
            className="min-w-40"
            value={query.status}
            onChange={(status) => update({ status })}
            options={[
              { value: 'active', label: 'active' },
              { value: 'disabled', label: 'disabled' },
            ]}
          />
          <Select<PlatformRole | undefined>
            allowClear
            placeholder="Any platform role"
            aria-label="Filter by platform role"
            className="min-w-48"
            value={query.platformRole}
            onChange={(platformRole) => update({ platformRole })}
            options={(Object.keys(ROLE_LABEL) as PlatformRole[]).map((value) => ({ value, label: ROLE_LABEL[value] }))}
          />
        </Space>
        <AdminTable<AdminUserSummary>
          label="Users"
          query={users}
          rowKey="id"
          columns={columns}
          page={query.page ?? 1}
          pageSize={query.pageSize ?? PAGE_SIZE_DEFAULT}
          onPageChange={(page, pageSize) => setQuery((prev) => ({ ...prev, page, pageSize }))}
          emptyText="No users match these filters."
        />
      </Card>
      <UserDrawer userId={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
