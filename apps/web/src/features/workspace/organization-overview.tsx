'use client';

import { Alert, Button, Card, Descriptions, Skeleton, Tag, Typography } from 'antd';

import { errorMessage } from '@/lib/error-messages';

import { useOrganization } from '../organizations/api';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { useWorkspaceOrganization } from './workspace-context';

const STATUS_COLOR = { active: 'green', suspended: 'red', deleted: 'default' } as const;

const formatDate = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));

/** `/o/[orgSlug]` overview placeholder: organization details from `GET /api/v1/orgs/:orgId`. */
export function OrganizationOverview() {
  const membership = useWorkspaceOrganization();
  const organization = useOrganization(membership.id);
  useRedirectWhenUnauthenticated(organization.error);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Typography.Title level={2} className="!mb-1">
          {membership.name}
        </Typography.Title>
        <Typography.Text type="secondary">Workspace overview</Typography.Text>
      </div>

      <Card title="Organization">
        {organization.isPending ? <Skeleton active paragraph={{ rows: 4 }} /> : null}
        {organization.isError ? (
          <Alert
            type="error"
            showIcon
            role="alert"
            title={errorMessage(organization.error)}
            action={
              <Button size="small" onClick={() => void organization.refetch()}>
                Retry
              </Button>
            }
          />
        ) : null}
        {organization.data ? (
          <Descriptions
            column={{ xs: 1, md: 2 }}
            items={[
              { key: 'name', label: 'Name', children: organization.data.name },
              { key: 'slug', label: 'URL', children: `/o/${organization.data.slug}` },
              {
                key: 'status',
                label: 'Status',
                children: (
                  <Tag color={STATUS_COLOR[organization.data.status]} data-testid="organization-status">
                    {organization.data.status}
                  </Tag>
                ),
              },
              {
                key: 'roles',
                label: 'Your roles',
                children: membership.roles.length
                  ? membership.roles.map((role) => <Tag key={role.id}>{role.name}</Tag>)
                  : '—',
              },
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
            ]}
          />
        ) : null}
      </Card>

      <Card title="Getting started">
        <Typography.Paragraph type="secondary" className="!mb-0">
          Members, roles, billing and modules will appear here as they become available.
        </Typography.Paragraph>
      </Card>
    </div>
  );
}
