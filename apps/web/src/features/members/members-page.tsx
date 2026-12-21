'use client';

import {
  CORE_PERMISSIONS,
  type MEMBER_SORT_FIELDS,
  type Member,
  MEMBERSHIP_STATUSES,
  type MembershipStatus,
  PAGE_SIZE_DEFAULT,
} from '@nexuscore/contracts';
import {
  Alert,
  App,
  Avatar,
  Button,
  Card,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  type TableProps,
  Tag,
  Typography,
} from 'antd';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { errorMessage } from '@/lib/error-messages';
import { forgetLastOrganization } from '@/lib/last-organization';

import { formatDate, hasOwnerRole, scopeLabel } from '../authorization/format';
import { usePermission } from '../authorization/use-permission';
import { useLeaveOrganization } from '../organizations/api';
import { useRoles } from '../roles/api';
import { ORGANIZATION_PICKER_PATH } from '../session/post-login';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { useWorkspace } from '../workspace/workspace-context';
import { type MembersQuery, useMembers, useReactivateMember, useRemoveMember, useSuspendMember } from './api';
import { MemberAccessDrawer } from './member-access-drawer';

type SortField = (typeof MEMBER_SORT_FIELDS)[number];

const STATUS_COLOR: Record<MembershipStatus, string> = { active: 'green', suspended: 'orange', removed: 'default' };

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('') || '?';

function SuspendModal({
  member,
  pending,
  onCancel,
  onSubmit,
}: {
  member: Member | null;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (reason: string | undefined) => void;
}) {
  const [form] = Form.useForm<{ reason?: string }>();
  return (
    <Modal
      open={Boolean(member)}
      title={member ? `Suspend ${member.user.name}?` : 'Suspend member'}
      okText="Suspend"
      okButtonProps={{ danger: true, loading: pending }}
      onCancel={onCancel}
      onOk={() => form.submit()}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">
        A suspended member keeps their roles but cannot access the organization until reactivated.
      </Typography.Paragraph>
      <Form
        form={form}
        layout="vertical"
        preserve={false}
        onFinish={({ reason }) => onSubmit(reason?.trim() || undefined)}
      >
        <Form.Item name="reason" label="Reason (optional)" rules={[{ max: 500 }]}>
          <Input.TextArea rows={3} maxLength={500} showCount />
        </Form.Item>
      </Form>
    </Modal>
  );
}

/** `/o/[orgSlug]/members` — members table (paged, filters, sort) with status and access management. */
export function MembersPage() {
  const { message } = App.useApp();
  const router = useRouter();
  const { organization, context } = useWorkspace();
  const orgId = organization.id;
  const selfId = context.membership.id;
  const actorIsOwner = hasOwnerRole(context.membership.roles);

  const canUpdate = usePermission(CORE_PERMISSIONS.MEMBERS_UPDATE);
  const canDelete = usePermission(CORE_PERMISSIONS.MEMBERS_DELETE);
  const canReadRoles = usePermission(CORE_PERMISSIONS.ROLES_READ);

  const [query, setQuery] = useState<MembersQuery>({ page: 1, pageSize: PAGE_SIZE_DEFAULT, sort: 'joinedAt' });
  const members = useMembers(orgId, query);
  const roles = useRoles(orgId, canReadRoles);
  useRedirectWhenUnauthenticated(members.error);

  const [suspending, setSuspending] = useState<Member | null>(null);
  const [managing, setManaging] = useState<string | null>(null);

  const suspend = useSuspendMember(orgId);
  const reactivate = useReactivateMember(orgId);
  const remove = useRemoveMember(orgId);
  const leave = useLeaveOrganization(orgId);

  const fail = (error: unknown) => void message.error(errorMessage(error));
  const update = (patch: MembersQuery) => setQuery((prev) => ({ ...prev, page: 1, ...patch }));

  const onTableChange: TableProps<Member>['onChange'] = (pagination, _filters, sorter) => {
    const single = Array.isArray(sorter) ? sorter[0] : sorter;
    const field = typeof single?.field === 'string' ? single.field : null;
    const sort: SortField =
      field && single?.order ? ((single.order === 'descend' ? `-${field}` : field) as SortField) : 'joinedAt';
    setQuery((prev) => ({
      ...prev,
      page: pagination.current ?? 1,
      pageSize: pagination.pageSize ?? PAGE_SIZE_DEFAULT,
      sort,
    }));
  };

  const sortOrder = (field: string) =>
    query.sort === field ? ('ascend' as const) : query.sort === `-${field}` ? ('descend' as const) : null;

  const columns: TableProps<Member>['columns'] = [
    {
      key: 'name',
      dataIndex: 'name',
      title: 'Member',
      sorter: true,
      sortOrder: sortOrder('name'),
      render: (_value, member) => (
        <div className="flex min-w-0 items-center gap-3">
          <Avatar src={member.user.image ?? undefined} alt="" className="shrink-0 !bg-[var(--color-brand)]">
            {initials(member.user.name)}
          </Avatar>
          <div className="flex min-w-0 flex-col">
            <span className="truncate font-medium">
              {member.user.name}
              {member.id === selfId ? (
                <Tag className="!ms-2" color="blue">
                  You
                </Tag>
              ) : null}
            </span>
            <span className="truncate text-xs text-[var(--color-text-muted)]">{member.user.email}</span>
          </div>
        </div>
      ),
    },
    {
      key: 'roles',
      title: 'Roles',
      render: (_value, member) =>
        member.roles.length ? (
          <span className="flex flex-wrap gap-1">
            {member.roles.map((assignment) => {
              const scope = scopeLabel(assignment.scope);
              return (
                <Tag key={assignment.id} color={assignment.role.isSystem ? 'default' : 'purple'}>
                  {assignment.role.name}
                  {scope ? ` · ${scope}` : ''}
                </Tag>
              );
            })}
          </span>
        ) : (
          <Typography.Text type="secondary">No roles</Typography.Text>
        ),
    },
    {
      key: 'status',
      dataIndex: 'status',
      title: 'Status',
      render: (status: MembershipStatus) => <Tag color={STATUS_COLOR[status]}>{status}</Tag>,
    },
    {
      key: 'joinedAt',
      dataIndex: 'joinedAt',
      title: 'Joined',
      sorter: true,
      sortOrder: sortOrder('joinedAt'),
      responsive: ['md'],
      render: (iso: string) => formatDate(iso),
    },
    {
      key: 'actions',
      title: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (_value, member) => {
        const self = member.id === selfId;
        const protectedOwner = hasOwnerRole(member.roles.map((r) => r.role)) && !actorIsOwner;
        const mutable = !self && !protectedOwner && member.status !== 'removed';
        const name = member.user.name;
        return (
          <Space size="small" wrap className="justify-end">
            {canReadRoles ? (
              <Button size="small" onClick={() => setManaging(member.id)} aria-label={`Manage access of ${name}`}>
                Access
              </Button>
            ) : null}
            {canUpdate && mutable && member.status === 'active' ? (
              <Button size="small" onClick={() => setSuspending(member)} aria-label={`Suspend ${name}`}>
                Suspend
              </Button>
            ) : null}
            {canUpdate && mutable && member.status === 'suspended' ? (
              <Button
                size="small"
                loading={reactivate.isPending && reactivate.variables === member.id}
                aria-label={`Reactivate ${name}`}
                onClick={() =>
                  reactivate.mutate(member.id, {
                    onSuccess: () => void message.success(`${name} was reactivated.`),
                    onError: fail,
                  })
                }
              >
                Reactivate
              </Button>
            ) : null}
            {canDelete && mutable ? (
              <Popconfirm
                title={`Remove ${name}?`}
                description="They lose access immediately. Their role assignments and overrides are deleted."
                okText="Remove"
                okButtonProps={{ danger: true }}
                onConfirm={() =>
                  remove
                    .mutateAsync(member.id)
                    .then(() => void message.success(`${name} was removed from the organization.`), fail)
                }
              >
                <Button size="small" danger aria-label={`Remove ${name}`}>
                  Remove
                </Button>
              </Popconfirm>
            ) : null}
          </Space>
        );
      },
    },
  ];

  const pagination = members.data?.pagination;
  const filtered = Boolean(query.q || query.status || query.roleId);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Typography.Title level={1} className="!mb-1 !text-2xl">
            Members
          </Typography.Title>
          <Typography.Text type="secondary">People with access to {organization.name}.</Typography.Text>
        </div>
        <Popconfirm
          title="Leave this organization?"
          description="You lose access immediately. You need a new invitation to come back."
          okText="Leave"
          okButtonProps={{ danger: true }}
          onConfirm={() =>
            leave.mutateAsync().then(() => {
              forgetLastOrganization();
              void message.success(`You left ${organization.name}.`);
              router.replace(ORGANIZATION_PICKER_PATH);
            }, fail)
          }
        >
          <Button danger loading={leave.isPending}>
            Leave organization
          </Button>
        </Popconfirm>
      </div>

      <Card>
        <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center">
          <Input.Search
            allowClear
            placeholder="Search name or email"
            aria-label="Search members"
            className="md:max-w-xs"
            onSearch={(value) => update({ q: value.trim() || undefined })}
          />
          <Select<MembershipStatus | undefined>
            allowClear
            placeholder="Active and suspended"
            aria-label="Filter by status"
            className="md:w-48"
            value={query.status}
            onChange={(status) => update({ status })}
            options={MEMBERSHIP_STATUSES.map((status) => ({ value: status, label: status }))}
          />
          {canReadRoles ? (
            <Select<string | undefined>
              allowClear
              placeholder="Any role"
              aria-label="Filter by role"
              className="md:w-56"
              value={query.roleId}
              loading={roles.isPending}
              onChange={(roleId) => update({ roleId })}
              options={(roles.data ?? []).map((role) => ({ value: role.id, label: role.name }))}
            />
          ) : null}
        </div>

        {members.isError ? (
          <Alert
            type="error"
            showIcon
            role="alert"
            className="!mb-4"
            title={errorMessage(members.error)}
            action={
              <Button size="small" onClick={() => void members.refetch()}>
                Retry
              </Button>
            }
          />
        ) : null}

        <Table<Member>
          rowKey="id"
          columns={columns}
          dataSource={members.data?.items ?? []}
          loading={members.isFetching}
          onChange={onTableChange}
          scroll={{ x: 'max-content' }}
          aria-label="Members"
          locale={{
            emptyText: (
              <Empty
                description={filtered ? 'No members match these filters.' : 'No members yet.'}
                image={Empty.PRESENTED_IMAGE_SIMPLE}
              />
            ),
          }}
          pagination={{
            current: pagination?.page ?? query.page ?? 1,
            pageSize: pagination?.pageSize ?? query.pageSize ?? PAGE_SIZE_DEFAULT,
            total: pagination?.totalItems ?? 0,
            showSizeChanger: true,
            hideOnSinglePage: false,
            showTotal: (total) => `${total} member${total === 1 ? '' : 's'}`,
          }}
        />
      </Card>

      <SuspendModal
        member={suspending}
        pending={suspend.isPending}
        onCancel={() => setSuspending(null)}
        onSubmit={(reason) => {
          const target = suspending;
          if (!target) return;
          suspend.mutate(
            { membershipId: target.id, ...(reason ? { reason } : {}) },
            {
              onSuccess: () => {
                setSuspending(null);
                void message.success(`${target.user.name} was suspended.`);
              },
              onError: fail,
            },
          );
        }}
      />

      <MemberAccessDrawer membershipId={managing} onClose={() => setManaging(null)} />
    </div>
  );
}
