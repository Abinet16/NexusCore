'use client';

import {
  CORE_PERMISSIONS,
  createInvitationRequestSchema,
  type Invitation,
  INVITATION_MAX_ROLES,
  INVITATION_MESSAGE_MAX_LENGTH,
  INVITATION_STATUSES,
  type InvitationStatus,
  PAGE_SIZE_DEFAULT,
  type Role,
  SYSTEM_ROLES,
} from '@nexuscore/contracts';
import {
  Alert,
  App,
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
  Tooltip,
  Typography,
} from 'antd';
import { useState } from 'react';

import { errorMessage, fieldErrorsFrom } from '@/lib/error-messages';
import { zodRule } from '@/lib/form-rules';

import { formatDate, formatDateTime, hasOwnerRole } from '../authorization/format';
import { usePermission } from '../authorization/use-permission';
import { useRoles } from '../roles/api';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { useWorkspace } from '../workspace/workspace-context';
import {
  type InvitationsQuery,
  useCreateInvitation,
  useInvitations,
  useResendInvitation,
  useRevokeInvitation,
} from './api';

const STATUS_COLOR: Record<InvitationStatus, string> = {
  pending: 'blue',
  accepted: 'green',
  revoked: 'default',
  expired: 'orange',
};

interface InviteValues {
  email: string;
  roleIds: string[];
  message?: string;
}

/**
 * Roles the caller may put on an invitation: `owner` only for owners; anything but `member` needs
 * `roles.assign` (API-CONTRACTS §6.7). The API enforces both (and the grant ceiling) regardless.
 */
export function invitableRoles(roles: readonly Role[], options: { isOwner: boolean; canAssign: boolean }) {
  return roles.map((role) => {
    const isMemberRole = role.isSystem && role.key === SYSTEM_ROLES.MEMBER;
    const ownerOnly = role.isSystem && role.key === SYSTEM_ROLES.OWNER && !options.isOwner;
    const disabled = ownerOnly || (!isMemberRole && !options.canAssign);
    return { value: role.id, label: role.name, disabled };
  });
}

function InviteModal({ open, roles, onClose }: { open: boolean; roles: Role[]; onClose: () => void }) {
  const { message } = App.useApp();
  const { organization, context } = useWorkspace();
  const canAssign = usePermission(CORE_PERMISSIONS.ROLES_ASSIGN);
  const create = useCreateInvitation(organization.id);
  const [form] = Form.useForm<InviteValues>();
  const memberRole = roles.find((r) => r.isSystem && r.key === SYSTEM_ROLES.MEMBER);
  const options = invitableRoles(roles, { isOwner: hasOwnerRole(context.membership.roles), canAssign });

  return (
    <Modal
      open={open}
      title="Invite a member"
      okText="Send invitation"
      okButtonProps={{ loading: create.isPending }}
      onCancel={onClose}
      onOk={() => form.submit()}
      destroyOnHidden
    >
      {create.isError ? (
        <Alert
          type="error"
          showIcon
          role="alert"
          className="!mb-3"
          title={errorMessage(create.error, { CONFLICT: 'A pending invitation for this email already exists.' })}
        />
      ) : null}
      <Form<InviteValues>
        form={form}
        layout="vertical"
        requiredMark={false}
        preserve={false}
        aria-label="Invite a member"
        initialValues={{ roleIds: memberRole ? [memberRole.id] : [] }}
        disabled={create.isPending}
        onFinish={({ email, roleIds, message: note }) =>
          create.mutate(
            { email: email.trim().toLowerCase(), roleIds, ...(note?.trim() ? { message: note.trim() } : {}) },
            {
              onSuccess: (invitation) => {
                void message.success(`Invitation sent to ${invitation.email}.`);
                onClose();
              },
              onError: (error) => form.setFields(fieldErrorsFrom(error, ['email', 'roleIds', 'message'] as const)),
            },
          )
        }
      >
        <Form.Item name="email" label="Email" rules={[zodRule(createInvitationRequestSchema.shape.email, 'Email')]}>
          <Input type="email" autoComplete="off" inputMode="email" autoFocus />
        </Form.Item>
        <Form.Item
          name="roleIds"
          label="Roles"
          extra={canAssign ? undefined : 'Roles other than Member require the roles.assign permission.'}
          rules={[
            { required: true, type: 'array', min: 1, message: 'Choose at least one role' },
            { type: 'array', max: INVITATION_MAX_ROLES, message: `At most ${INVITATION_MAX_ROLES} roles` },
          ]}
        >
          <Select
            mode="multiple"
            placeholder="Choose roles"
            options={options}
            showSearch={{ optionFilterProp: 'label' }}
          />
        </Form.Item>
        <Form.Item name="message" label="Personal message (optional)">
          <Input.TextArea rows={3} maxLength={INVITATION_MESSAGE_MAX_LENGTH} showCount />
        </Form.Item>
      </Form>
    </Modal>
  );
}

/** `/o/[orgSlug]/invitations` — invitation list (status filter, paged) with invite / resend / revoke. */
export function InvitationsPage() {
  const { message } = App.useApp();
  const { organization } = useWorkspace();
  const orgId = organization.id;
  const canInvite = usePermission(CORE_PERMISSIONS.MEMBERS_CREATE);
  const canReadRoles = usePermission(CORE_PERMISSIONS.ROLES_READ);
  const [query, setQuery] = useState<InvitationsQuery>({ page: 1, pageSize: PAGE_SIZE_DEFAULT, status: 'pending' });
  const invitations = useInvitations(orgId, query);
  const roles = useRoles(orgId, canInvite && canReadRoles);
  const resend = useResendInvitation(orgId);
  const revoke = useRevokeInvitation(orgId);
  const [inviting, setInviting] = useState(false);
  useRedirectWhenUnauthenticated(invitations.error);

  const fail = (error: unknown) => void message.error(errorMessage(error));

  const columns: TableProps<Invitation>['columns'] = [
    {
      key: 'email',
      title: 'Email',
      dataIndex: 'email',
      render: (email: string) => <span className="break-all">{email}</span>,
    },
    {
      key: 'roles',
      title: 'Roles',
      render: (_v, inv) => (
        <span className="flex flex-wrap gap-1">
          {inv.roles.map((role) => (
            <Tag key={role.id}>{role.name}</Tag>
          ))}
        </span>
      ),
    },
    {
      key: 'status',
      title: 'Status',
      dataIndex: 'status',
      render: (status: InvitationStatus) => <Tag color={STATUS_COLOR[status]}>{status}</Tag>,
    },
    {
      key: 'expiresAt',
      title: 'Expires',
      responsive: ['md'],
      render: (_v, inv) => (inv.status === 'pending' ? formatDateTime(inv.expiresAt) : '—'),
    },
    { key: 'createdAt', title: 'Sent', responsive: ['lg'], render: (_v, inv) => formatDate(inv.createdAt) },
    {
      key: 'actions',
      title: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (_v, inv) =>
        canInvite && inv.status === 'pending' ? (
          <Space size="small" wrap className="justify-end">
            <Button
              size="small"
              loading={resend.isPending && resend.variables === inv.id}
              aria-label={`Resend invitation to ${inv.email}`}
              onClick={() =>
                resend.mutate(inv.id, {
                  onSuccess: () =>
                    void message.success(`Invitation re-sent to ${inv.email}. The previous link no longer works.`),
                  onError: fail,
                })
              }
            >
              Resend
            </Button>
            <Popconfirm
              title="Revoke this invitation?"
              description="The invitation link stops working."
              okText="Revoke"
              okButtonProps={{ danger: true }}
              onConfirm={() => revoke.mutateAsync(inv.id).then(() => void message.success('Invitation revoked.'), fail)}
            >
              <Button size="small" danger aria-label={`Revoke invitation to ${inv.email}`}>
                Revoke
              </Button>
            </Popconfirm>
          </Space>
        ) : null,
    },
  ];

  const pagination = invitations.data?.pagination;
  const inviteButton = (
    <Button type="primary" disabled={!canReadRoles || !roles.data} onClick={() => setInviting(true)}>
      Invite member
    </Button>
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Typography.Title level={1} className="!mb-1 !text-2xl">
            Invitations
          </Typography.Title>
          <Typography.Text type="secondary">Invite people by email and track pending invitations.</Typography.Text>
        </div>
        {canInvite ? (
          canReadRoles ? (
            inviteButton
          ) : (
            <Tooltip title="Choosing roles requires the roles.read permission.">{inviteButton}</Tooltip>
          )
        ) : null}
      </div>

      <Card>
        <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center">
          <Select<InvitationStatus | 'all'>
            aria-label="Filter by status"
            className="md:w-48"
            value={query.status ?? 'all'}
            onChange={(status) =>
              setQuery((prev) => ({ ...prev, page: 1, status: status === 'all' ? undefined : status }))
            }
            options={[
              { value: 'all', label: 'All statuses' },
              ...INVITATION_STATUSES.map((status) => ({ value: status, label: status })),
            ]}
          />
        </div>
        {invitations.isError ? (
          <Alert
            type="error"
            showIcon
            role="alert"
            className="!mb-4"
            title={errorMessage(invitations.error)}
            action={
              <Button size="small" onClick={() => void invitations.refetch()}>
                Retry
              </Button>
            }
          />
        ) : null}
        <Table<Invitation>
          rowKey="id"
          columns={columns}
          dataSource={invitations.data?.items ?? []}
          loading={invitations.isFetching}
          scroll={{ x: 'max-content' }}
          aria-label="Invitations"
          onChange={(p) =>
            setQuery((prev) => ({ ...prev, page: p.current ?? 1, pageSize: p.pageSize ?? PAGE_SIZE_DEFAULT }))
          }
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={query.status === 'pending' ? 'No pending invitations.' : 'No invitations.'}
              />
            ),
          }}
          pagination={{
            current: pagination?.page ?? query.page,
            pageSize: pagination?.pageSize ?? query.pageSize,
            total: pagination?.totalItems ?? 0,
            showSizeChanger: true,
            showTotal: (total) => `${total} invitation${total === 1 ? '' : 's'}`,
          }}
        />
      </Card>

      {inviting && roles.data ? <InviteModal open roles={roles.data} onClose={() => setInviting(false)} /> : null}
    </div>
  );
}
