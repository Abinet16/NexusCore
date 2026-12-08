'use client';

import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import { Alert, Button, Card, Descriptions, type DescriptionsProps, Skeleton, Tag, Typography } from 'antd';

import { errorMessage } from '@/lib/error-messages';

import { usePermission } from '../authorization/use-permission';
import { useOrganization } from '../organizations/api';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { useWorkspace } from './workspace-context';

const STATUS_COLOR = { active: 'green', suspended: 'red', deleted: 'default' } as const;

const formatDate = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));

/**
 * `/o/[orgSlug]` overview: organization details from `GET /api/v1/orgs/:orgId` (needs `organization.read`;
 * otherwise the summary from the workspace context) and the caller's roles / effective permissions.
 */
export function OrganizationOverview() {
  const { organization: membership, context } = useWorkspace();
  const canRead = usePermission(CORE_PERMISSIONS.ORGANIZATION_READ);
  const organization = useOrganization(canRead ? membership.id : undefined);
  const roles = context.membership.roles;
  useRedirectWhenUnauthenticated(organization.error);

  const summary = organization.data ?? context.organization;
  const items: DescriptionsProps['items'] = [
    { key: 'name', label: 'Name', children: summary.name },
    { key: 'slug', label: 'URL', children: `/o/${summary.slug}` },
    {
      key: 'status',
      label: 'Status',
      children: (
        <Tag color={STATUS_COLOR[summary.status]} data-testid="organization-status">
          {summary.status}
        </Tag>
      ),
    },
    {
      key: 'roles',
      label: 'Your roles',
      children: roles.length ? roles.map((role) => <Tag key={role.id}>{role.name}</Tag>) : '—',
    },
    {
      key: 'permissions',
      label: 'Your permissions',
      children: (
        <span data-testid="permission-count">
          {context.permissions.length} permission{context.permissions.length === 1 ? '' : 's'}
        </span>
      ),
    },
    ...(organization.data
      ? [
          { key: 'created', label: 'Created', children: formatDate(organization.data.createdAt) },
          {
            key: 'id',
            label: 'Organization ID',
            children: (
              <Typography.Text code copyable>
                {organization.data.id}
              </Typography.Text>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Typography.Title level={2} className="!mb-1">
          {membership.name}
        </Typography.Title>
        <Typography.Text type="secondary">Workspace overview</Typography.Text>
      </div>

      <Card title="Organization">
        {canRead && organization.isPending ? <Skeleton active paragraph={{ rows: 4 }} /> : null}
        {organization.isError ? (
          <Alert
            type="error"
            showIcon
            role="alert"
            className="!mb-4"
            title={errorMessage(organization.error)}
            action={
              <Button size="small" onClick={() => void organization.refetch()}>
                Retry
              </Button>
            }
          />
        ) : null}
        {!canRead || !organization.isPending ? <Descriptions column={{ xs: 1, md: 2 }} items={items} /> : null}
      </Card>

      <Card title="Getting started">
        <Typography.Paragraph type="secondary" className="!mb-0">
          Members, invitations and roles are in the sidebar (shown according to your permissions). Billing and modules
          will appear here as they become available.
        </Typography.Paragraph>
      </Card>
    </div>
  );
}
