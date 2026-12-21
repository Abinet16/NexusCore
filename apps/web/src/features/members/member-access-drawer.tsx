'use client';

import {
  CORE_PERMISSIONS,
  type EffectivePermissions,
  type MemberDetail,
  ORGANIZATION_SCOPE_TYPE,
  type PermissionDefinition,
  type PermissionOverride,
  type Role,
  SYSTEM_ROLES,
} from '@nexuscore/contracts';
import {
  Alert,
  App,
  Button,
  Drawer,
  Empty,
  Form,
  Input,
  Popconfirm,
  Radio,
  Select,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';
import { useMemo } from 'react';

import { errorMessage } from '@/lib/error-messages';

import { formatDateTime, hasOwnerRole, scopeLabel } from '../authorization/format';
import { usePermission } from '../authorization/use-permission';
import { usePermissionCatalog, useRoles } from '../roles/api';
import { useWorkspace } from '../workspace/workspace-context';
import {
  useAssignRole,
  useDeleteOverride,
  useEffectivePermissions,
  useMemberDetail,
  useUnassignRole,
  useUpsertOverride,
} from './api';

interface ScopeValues {
  scopeType?: string;
  scopeId?: string;
}

/** `{ type, id }` for a resource scope; `undefined` = organization-wide. */
const scopeFrom = ({ scopeType, scopeId }: ScopeValues) =>
  scopeType && scopeType !== ORGANIZATION_SCOPE_TYPE && scopeId?.trim()
    ? { type: scopeType, id: scopeId.trim() }
    : undefined;

/** Scope picker: organization-wide, or one of the resource types the permission(s) can be scoped to. */
function ScopeFields({ types, disabled = false }: { types: string[]; disabled?: boolean }) {
  if (types.length === 0) {
    return (
      <Typography.Paragraph type="secondary" className="!mb-4 text-xs">
        Applies to the entire organization (these permissions cannot be limited to a resource).
      </Typography.Paragraph>
    );
  }
  return (
    <div className="grid gap-x-3 sm:grid-cols-2">
      <Form.Item name="scopeType" label="Scope" initialValue={ORGANIZATION_SCOPE_TYPE}>
        <Select
          disabled={disabled}
          options={[
            { value: ORGANIZATION_SCOPE_TYPE, label: 'Entire organization' },
            ...types.map((type) => ({ value: type, label: type })),
          ]}
        />
      </Form.Item>
      <Form.Item noStyle dependencies={['scopeType']}>
        {({ getFieldValue }) =>
          getFieldValue('scopeType') && getFieldValue('scopeType') !== ORGANIZATION_SCOPE_TYPE ? (
            <Form.Item
              name="scopeId"
              label="Resource ID"
              rules={[{ required: true, whitespace: true, message: 'Enter the resource ID' }]}
            >
              <Input disabled={disabled} maxLength={200} />
            </Form.Item>
          ) : null
        }
      </Form.Item>
    </div>
  );
}

function RolesTab({
  orgId,
  member,
  roles,
  catalog,
  readOnlyReason,
}: {
  orgId: string;
  member: MemberDetail;
  roles: Role[];
  catalog: PermissionDefinition[];
  readOnlyReason: string | null;
}) {
  const { message } = App.useApp();
  const { context } = useWorkspace();
  const actorIsOwner = hasOwnerRole(context.membership.roles);
  const [form] = Form.useForm<{ roleId: string } & ScopeValues>();
  const assign = useAssignRole(orgId, member.id);
  const unassign = useUnassignRole(orgId, member.id);
  const selectedRoleId = Form.useWatch('roleId', form);

  const scopableTypes = useMemo(() => {
    const role = roles.find((r) => r.id === selectedRoleId);
    if (!role || role.key === SYSTEM_ROLES.OWNER) return [];
    const byKey = new Map(catalog.map((p) => [p.key, p]));
    return [...new Set(role.permissionKeys.flatMap((key) => byKey.get(key)?.scopableResourceTypes ?? []))].sort();
  }, [roles, selectedRoleId, catalog]);

  const assignable = roles.filter((role) => actorIsOwner || !(role.isSystem && role.key === SYSTEM_ROLES.OWNER));

  return (
    <div className="flex flex-col gap-4">
      {member.roles.length === 0 ? (
        <Empty description="No roles assigned" image={Empty.PRESENTED_IMAGE_SIMPLE} />
      ) : (
        <ul aria-label="Role assignments" className="m-0 flex list-none flex-col p-0">
          {member.roles.map((assignment) => {
            const scope = scopeLabel(assignment.scope);
            return (
              <li
                key={assignment.id}
                className="flex items-center justify-between gap-3 border-b border-[var(--color-border)] py-3 last:border-b-0"
              >
                <div className="min-w-0">
                  <div className="font-medium">
                    {assignment.role.name}{' '}
                    {assignment.role.isSystem ? <Tag>System</Tag> : <Tag color="purple">Custom</Tag>}
                  </div>
                  <Typography.Text type="secondary">
                    {scope ? `Scope: ${scope}` : 'Entire organization'}
                  </Typography.Text>
                </div>
                {readOnlyReason ? null : (
                  <Popconfirm
                    title={`Remove the ${assignment.role.name} role?`}
                    okText="Remove"
                    okButtonProps={{ danger: true }}
                    onConfirm={() =>
                      unassign.mutateAsync(assignment.id).then(
                        () => void message.success('Role removed.'),
                        (error: unknown) => void message.error(errorMessage(error)),
                      )
                    }
                  >
                    <Button size="small" type="link" danger aria-label={`Remove role ${assignment.role.name}`}>
                      Remove
                    </Button>
                  </Popconfirm>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {readOnlyReason ? null : (
        <Form
          form={form}
          layout="vertical"
          aria-label="Assign role"
          disabled={assign.isPending}
          onFinish={(values) => {
            const scope = scopeFrom(values);
            assign.mutate(
              { roleId: values.roleId, ...(scope ? { scope } : {}) },
              {
                onSuccess: () => {
                  form.resetFields();
                  void message.success('Role assigned.');
                },
                onError: (error) =>
                  void message.error(errorMessage(error, { CONFLICT: 'This role is already assigned at this scope.' })),
              },
            );
          }}
        >
          <Typography.Title level={3} className="!text-base">
            Assign a role
          </Typography.Title>
          <Form.Item name="roleId" label="Role" rules={[{ required: true, message: 'Choose a role' }]}>
            <Select
              showSearch={{ optionFilterProp: 'label' }}
              placeholder="Choose a role"
              options={assignable.map((role) => ({ value: role.id, label: role.name }))}
            />
          </Form.Item>
          <ScopeFields types={scopableTypes} />
          <Button type="primary" htmlType="submit" loading={assign.isPending}>
            Assign role
          </Button>
        </Form>
      )}
    </div>
  );
}

function OverridesTab({
  orgId,
  member,
  catalog,
  readOnlyReason,
}: {
  orgId: string;
  member: MemberDetail;
  catalog: PermissionDefinition[];
  readOnlyReason: string | null;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<
    { permissionKey: string; effect: 'allow' | 'deny'; reason?: string; expiresAt?: string } & ScopeValues
  >();
  const upsert = useUpsertOverride(orgId, member.id);
  const remove = useDeleteOverride(orgId, member.id);
  const permissionKey = Form.useWatch('permissionKey', form);
  const scopableTypes = catalog.find((p) => p.key === permissionKey)?.scopableResourceTypes ?? [];
  const now = new Date();
  const minLocal = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

  const columns = [
    {
      key: 'permission',
      title: 'Permission',
      render: (_: unknown, o: PermissionOverride) => <code>{o.permissionKey}</code>,
    },
    {
      key: 'effect',
      title: 'Effect',
      render: (_: unknown, o: PermissionOverride) => (
        <Tag color={o.effect === 'deny' ? 'red' : 'green'}>{o.effect === 'deny' ? 'Deny' : 'Allow'}</Tag>
      ),
    },
    {
      key: 'scope',
      title: 'Scope',
      render: (_: unknown, o: PermissionOverride) => scopeLabel(o.scope) ?? 'Organization',
    },
    {
      key: 'expires',
      title: 'Expires',
      render: (_: unknown, o: PermissionOverride) => (o.expiresAt ? formatDateTime(o.expiresAt) : 'Never'),
    },
    { key: 'reason', title: 'Reason', render: (_: unknown, o: PermissionOverride) => o.reason ?? '—' },
    ...(readOnlyReason
      ? []
      : [
          {
            key: 'actions',
            title: <span className="sr-only">Actions</span>,
            render: (_: unknown, o: PermissionOverride) => (
              <Popconfirm
                title="Delete this override?"
                okText="Delete"
                okButtonProps={{ danger: true }}
                onConfirm={() =>
                  remove.mutateAsync(o.id).then(
                    () => void message.success('Override deleted.'),
                    (error: unknown) => void message.error(errorMessage(error)),
                  )
                }
              >
                <Button size="small" type="link" danger aria-label={`Delete override ${o.permissionKey}`}>
                  Delete
                </Button>
              </Popconfirm>
            ),
          },
        ]),
  ];

  return (
    <div className="flex flex-col gap-4">
      <Typography.Paragraph type="secondary" className="!mb-0">
        Overrides grant (allow) or block (deny) a single permission for this member on top of their roles. A deny always
        wins.
      </Typography.Paragraph>
      <Table<PermissionOverride>
        rowKey="id"
        size="small"
        columns={columns}
        dataSource={member.overrides}
        pagination={false}
        scroll={{ x: 'max-content' }}
        aria-label="Permission overrides"
        locale={{ emptyText: <Empty description="No overrides" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
      />
      {readOnlyReason ? null : (
        <Form
          form={form}
          layout="vertical"
          aria-label="Add override"
          initialValues={{ effect: 'deny' }}
          disabled={upsert.isPending}
          onFinish={({ permissionKey: key, effect, reason, expiresAt, ...scopeValues }) => {
            const scope = scopeFrom(scopeValues);
            upsert.mutate(
              {
                permissionKey: key,
                effect,
                ...(scope ? { scope } : {}),
                ...(reason?.trim() ? { reason: reason.trim() } : {}),
                ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
              },
              {
                onSuccess: () => {
                  form.resetFields();
                  void message.success('Override saved.');
                },
                onError: (error) => void message.error(errorMessage(error)),
              },
            );
          }}
        >
          <Typography.Title level={3} className="!text-base">
            Add or replace an override
          </Typography.Title>
          <Form.Item
            name="permissionKey"
            label="Permission"
            rules={[{ required: true, message: 'Choose a permission' }]}
          >
            <Select
              showSearch={{ optionFilterProp: 'label' }}
              placeholder="Choose a permission"
              options={catalog.map((p) => ({ value: p.key, label: `${p.key} — ${p.description}` }))}
            />
          </Form.Item>
          <Form.Item name="effect" label="Effect">
            <Radio.Group
              optionType="button"
              options={[
                { value: 'allow', label: 'Allow' },
                { value: 'deny', label: 'Deny' },
              ]}
            />
          </Form.Item>
          <ScopeFields types={scopableTypes} />
          <div className="grid gap-x-3 sm:grid-cols-2">
            <Form.Item name="expiresAt" label="Expires (optional)">
              <Input type="datetime-local" min={minLocal} />
            </Form.Item>
            <Form.Item name="reason" label="Reason (optional)" rules={[{ max: 500 }]}>
              <Input maxLength={500} />
            </Form.Item>
          </div>
          <Button type="primary" htmlType="submit" loading={upsert.isPending}>
            Save override
          </Button>
        </Form>
      )}
    </div>
  );
}

/** Explain view (`GET …/effective-permissions`): effective keys and every grant / deny with its source. */
export function EffectivePermissionsView({ data }: { data: EffectivePermissions }) {
  const sources = data.sources ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div>
        <Typography.Title level={3} className="!text-base">
          Effective organization-wide permissions ({data.permissions.length})
        </Typography.Title>
        {data.permissions.length ? (
          <div className="flex flex-wrap gap-1" data-testid="effective-permissions">
            {[...data.permissions].sort().map((key) => (
              <Tag key={key}>{key}</Tag>
            ))}
          </div>
        ) : (
          <Typography.Text type="secondary">No permissions.</Typography.Text>
        )}
      </div>
      {data.scopedGrants.length || data.scopedDenies.length ? (
        <div>
          <Typography.Title level={3} className="!text-base">
            Resource-scoped
          </Typography.Title>
          <div className="flex flex-wrap gap-1">
            {data.scopedGrants.map((g) => (
              <Tag key={`g:${g.permission}:${g.scope.type}:${g.scope.id}`} color="green">
                {g.permission} · {scopeLabel(g.scope)}
              </Tag>
            ))}
            {data.scopedDenies.map((g) => (
              <Tag key={`d:${g.permission}:${g.scope.type}:${g.scope.id}`} color="red">
                deny {g.permission} · {scopeLabel(g.scope)}
              </Tag>
            ))}
          </div>
        </div>
      ) : null}
      <div>
        <Typography.Title level={3} className="!text-base">
          Why
        </Typography.Title>
        <Table
          rowKey={(row) => `${row.kind}:${row.sourceId}:${row.permission}:${row.scope.type}:${row.scope.id}`}
          size="small"
          dataSource={sources}
          pagination={false}
          scroll={{ x: 'max-content' }}
          aria-label="Permission sources"
          locale={{ emptyText: <Empty description="No grants" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
          columns={[
            { key: 'permission', title: 'Permission', render: (_, row) => <code>{row.permission}</code> },
            {
              key: 'effect',
              title: 'Effect',
              render: (_, row) => <Tag color={row.effect === 'deny' ? 'red' : 'green'}>{row.effect}</Tag>,
            },
            {
              key: 'source',
              title: 'Source',
              render: (_, row) => `${row.kind === 'role' ? 'Role' : 'Override'}: ${row.sourceName}`,
            },
            { key: 'scope', title: 'Scope', render: (_, row) => scopeLabel(row.scope) ?? 'Organization' },
            {
              key: 'expires',
              title: 'Expires',
              render: (_, row) => (row.expiresAt ? formatDateTime(row.expiresAt) : '—'),
            },
          ]}
        />
      </div>
    </div>
  );
}

function EffectiveTab({ orgId, membershipId }: { orgId: string; membershipId: string }) {
  const effective = useEffectivePermissions(orgId, membershipId);
  if (effective.isPending) return <LoadingSkeleton />;
  if (effective.isError) return <QueryError error={effective.error} retry={() => void effective.refetch()} />;
  return <EffectivePermissionsView data={effective.data} />;
}

/**
 * Access management of one member (roles.read to open): role assignments (incl. resource scopes where the
 * role's permissions allow them), direct ALLOW / DENY overrides with scope and expiry, and the explain view.
 * Write controls need `roles.assign`; they are hidden for the caller's own membership (self-modification is
 * refused by the API) and overrides are not offered for owners.
 */
export function MemberAccessDrawer({ membershipId, onClose }: { membershipId: string | null; onClose: () => void }) {
  const { organization, context } = useWorkspace();
  const orgId = organization.id;
  const canAssign = usePermission(CORE_PERMISSIONS.ROLES_ASSIGN);
  const detail = useMemberDetail(orgId, membershipId);
  const roles = useRoles(orgId, Boolean(membershipId));
  const catalog = usePermissionCatalog(orgId, Boolean(membershipId));

  const member = detail.data;
  const self = member?.id === context.membership.id;
  const targetIsOwner = member ? hasOwnerRole(member.roles.map((r) => r.role)) : false;
  const actorIsOwner = hasOwnerRole(context.membership.roles);
  const readOnlyReason = !canAssign
    ? 'You can view access but not change it (requires the roles.assign permission).'
    : self
      ? 'You cannot change your own access.'
      : member?.status === 'removed'
        ? 'This member has been removed.'
        : targetIsOwner && !actorIsOwner
          ? 'Only an owner can change the access of another owner.'
          : null;

  const loading = detail.isPending || roles.isPending || catalog.isPending;
  const error = detail.error ?? roles.error ?? catalog.error;

  return (
    <Drawer
      open={Boolean(membershipId)}
      onClose={onClose}
      size="min(720px, 100vw)"
      title={member ? `Access · ${member.user.name}` : 'Access'}
      destroyOnHidden
    >
      {membershipId && loading && !error ? <LoadingSkeleton paragraph={{ rows: 8 }} /> : null}
      {error ? <Alert type="error" showIcon role="alert" title={errorMessage(error)} /> : null}
      {member && roles.data && catalog.data ? (
        <div className="flex flex-col gap-4">
          <Typography.Text type="secondary">{member.user.email}</Typography.Text>
          {readOnlyReason ? <Alert type="info" showIcon title={readOnlyReason} /> : null}
          <Tabs
            items={[
              {
                key: 'roles',
                label: 'Roles',
                children: (
                  <RolesTab
                    orgId={orgId}
                    member={member}
                    roles={roles.data}
                    catalog={catalog.data}
                    readOnlyReason={readOnlyReason}
                  />
                ),
              },
              {
                key: 'overrides',
                label: 'Overrides',
                children: targetIsOwner ? (
                  <Alert
                    type="info"
                    showIcon
                    title="Owners always have every permission; overrides cannot be applied to them."
                  />
                ) : (
                  <OverridesTab orgId={orgId} member={member} catalog={catalog.data} readOnlyReason={readOnlyReason} />
                ),
              },
              {
                key: 'effective',
                label: 'Effective permissions',
                children: <EffectiveTab orgId={orgId} membershipId={member.id} />,
              },
            ]}
          />
        </div>
      ) : null}
    </Drawer>
  );
}
