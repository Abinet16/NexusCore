'use client';

import type { AdminOrganizationSummary, OrganizationStatus } from '@nexuscore/contracts';
import { PAGE_SIZE_DEFAULT } from '@nexuscore/contracts';
import { App, Button, Card, Descriptions, Drawer, Input, Select, Space, type TableProps, Tag, Typography } from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';
import { useState } from 'react';

import { errorMessage } from '@/lib/error-messages';

import { formatDateTime } from '../authorization/format';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { usePlatformAccess } from './access';
import { AdminPageHeader, AdminTable, ReasonModal } from './admin-ui';
import {
  type AdminOrganizationsQuery,
  useAdminOrganization,
  useAdminOrganizations,
  useReactivateOrganization,
  useSuspendOrganization,
} from './api';

const STATUS_COLOR: Record<OrganizationStatus, string> = { active: 'green', suspended: 'orange', deleted: 'default' };
const STATUS_OPTIONS = (['active', 'suspended', 'deleted'] as const).map((value) => ({ value, label: value }));

function OrganizationDrawer({ organizationId, onClose }: { organizationId: string | null; onClose: () => void }) {
  const { message, modal } = App.useApp();
  const { canManage } = usePlatformAccess();
  const detail = useAdminOrganization(organizationId);
  const suspend = useSuspendOrganization();
  const reactivate = useReactivateOrganization();
  const [suspending, setSuspending] = useState(false);
  const org = detail.data;

  const confirmReactivate = () =>
    org &&
    modal.confirm({
      title: `Reactivate ${org.name}?`,
      content: 'Members regain access to the organization immediately.',
      okText: 'Reactivate',
      onOk: () =>
        reactivate.mutateAsync(org.id).then(
          () => void message.success(`${org.name} was reactivated.`),
          (error: unknown) => void message.error(errorMessage(error)),
        ),
    });

  return (
    <Drawer
      open={organizationId !== null}
      onClose={onClose}
      size={560}
      title={org?.name ?? 'Organization'}
      destroyOnHidden
    >
      {detail.isPending ? (
        <LoadingSkeleton />
      ) : detail.isError ? (
        <QueryError error={detail.error} retry={() => void detail.refetch()} />
      ) : org ? (
        <div className="flex flex-col gap-4">
          <Descriptions column={1} size="small" bordered>
            <Descriptions.Item label="Slug">{org.slug}</Descriptions.Item>
            <Descriptions.Item label="Status">
              <Tag color={STATUS_COLOR[org.status]}>{org.status}</Tag>
            </Descriptions.Item>
            <Descriptions.Item label="Members">{org.memberCount}</Descriptions.Item>
            <Descriptions.Item label="Created">{formatDateTime(org.createdAt)}</Descriptions.Item>
            {org.suspendedAt ? (
              <Descriptions.Item label="Suspended">
                {formatDateTime(org.suspendedAt)}
                {org.suspendedReason ? ` — ${org.suspendedReason}` : ''}
              </Descriptions.Item>
            ) : null}
          </Descriptions>

          <div>
            <Typography.Title level={3} className="!text-base">
              Installed modules
            </Typography.Title>
            {org.modules.length === 0 ? (
              <Typography.Text type="secondary">No modules installed.</Typography.Text>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {org.modules.map((m) => (
                  <li key={m.key} className="flex items-center justify-between gap-2">
                    <span>
                      {m.name} <code className="text-xs text-[var(--color-text-muted)]">{m.version}</code>
                    </span>
                    <Tag>{m.status}</Tag>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {canManage && org.status === 'active' ? (
            <Button danger onClick={() => setSuspending(true)} className="self-start">
              Suspend organization
            </Button>
          ) : null}
          {canManage && org.status === 'suspended' ? (
            <Button onClick={confirmReactivate} loading={reactivate.isPending} className="self-start">
              Reactivate organization
            </Button>
          ) : null}

          <ReasonModal
            open={suspending}
            title={`Suspend ${org.name}?`}
            description="Members lose access to the organization immediately. The reason is recorded in the audit log."
            okText="Suspend organization"
            pending={suspend.isPending}
            error={suspend.error}
            onCancel={() => setSuspending(false)}
            onSubmit={(reason) =>
              suspend.mutate(
                { organizationId: org.id, reason },
                {
                  onSuccess: () => {
                    setSuspending(false);
                    void message.success(`${org.name} was suspended.`);
                  },
                },
              )
            }
          />
        </div>
      ) : null}
    </Drawer>
  );
}

/** `/admin/organizations` — search / status filter, paged table, detail drawer (suspend / reactivate). */
export function AdminOrganizationsPage() {
  const [query, setQuery] = useState<AdminOrganizationsQuery>({ page: 1, pageSize: PAGE_SIZE_DEFAULT });
  const [selected, setSelected] = useState<string | null>(null);
  const orgs = useAdminOrganizations(query);
  useRedirectWhenUnauthenticated(orgs.error);
  const update = (patch: AdminOrganizationsQuery) => setQuery((prev) => ({ ...prev, page: 1, ...patch }));

  const columns: TableProps<AdminOrganizationSummary>['columns'] = [
    {
      key: 'name',
      title: 'Organization',
      render: (_v, o) => (
        <div className="flex flex-col">
          <span className="font-medium">{o.name}</span>
          <code className="text-xs text-[var(--color-text-muted)]">{o.slug}</code>
        </div>
      ),
    },
    { key: 'status', title: 'Status', render: (_v, o) => <Tag color={STATUS_COLOR[o.status]}>{o.status}</Tag> },
    { key: 'members', title: 'Members', dataIndex: 'memberCount' },
    { key: 'created', title: 'Created', render: (_v, o) => formatDateTime(o.createdAt) },
    {
      key: 'actions',
      title: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (_v, o) => (
        <Button size="small" onClick={() => setSelected(o.id)} aria-label={`View ${o.name}`}>
          View
        </Button>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader title="Organizations" description="All tenant organizations on the platform." />
      <Card>
        <Space wrap className="!mb-4 w-full">
          <Input.Search
            allowClear
            placeholder="Search name or slug"
            aria-label="Search organizations"
            className="md:w-72"
            onSearch={(value) => update({ q: value.trim() || undefined })}
          />
          <Select<OrganizationStatus | undefined>
            allowClear
            placeholder="Any status"
            aria-label="Filter by status"
            className="min-w-40"
            value={query.status}
            onChange={(status) => update({ status })}
            options={STATUS_OPTIONS}
          />
        </Space>
        <AdminTable<AdminOrganizationSummary>
          label="Organizations"
          query={orgs}
          rowKey="id"
          columns={columns}
          page={query.page ?? 1}
          pageSize={query.pageSize ?? PAGE_SIZE_DEFAULT}
          onPageChange={(page, pageSize) => setQuery((prev) => ({ ...prev, page, pageSize }))}
          emptyText="No organizations match these filters."
        />
      </Card>
      <OrganizationDrawer organizationId={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
