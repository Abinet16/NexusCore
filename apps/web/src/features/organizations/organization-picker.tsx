'use client';

import type { MyOrganization } from '@nexuscore/contracts';
import { Alert, Button, Card, Empty, List, Skeleton, Tag, Typography } from 'antd';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { errorMessage } from '@/lib/error-messages';
import { rememberLastOrganization } from '@/lib/last-organization';

import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { workspacePath } from '../session/post-login';
import { useMyOrganizations } from './api';
import { CreateOrganizationForm } from './create-organization-form';
import { OrganizationAvatar } from './organization-avatar';

function OrganizationList({ organizations }: { organizations: MyOrganization[] }) {
  return (
    <List
      itemLayout="horizontal"
      dataSource={organizations}
      aria-label="Your organizations"
      renderItem={(org) => (
        <List.Item
          actions={[
            <Link
              key="open"
              href={workspacePath(org.slug)}
              onClick={() => rememberLastOrganization(org.slug)}
              className="text-[var(--color-brand)] hover:underline"
              aria-label={`Open ${org.name}`}
            >
              Open
            </Link>,
          ]}
        >
          <List.Item.Meta
            avatar={<OrganizationAvatar name={org.name} logoUrl={org.logoUrl} />}
            title={
              <Link href={workspacePath(org.slug)} onClick={() => rememberLastOrganization(org.slug)}>
                {org.name}
              </Link>
            }
            description={
              <span className="flex flex-wrap items-center gap-2">
                <span>/o/{org.slug}</span>
                {org.roles.map((role) => (
                  <Tag key={role.id}>{role.name}</Tag>
                ))}
                {org.status !== 'active' ? <Tag color="red">{org.status}</Tag> : null}
              </span>
            }
          />
        </List.Item>
      )}
    />
  );
}

/** `/select-organization`: the caller's ACTIVE memberships + "create organization". */
export function OrganizationPicker() {
  const router = useRouter();
  const organizations = useMyOrganizations();
  const redirecting = useRedirectWhenUnauthenticated(organizations.error);
  const hasOrganizations = (organizations.data?.length ?? 0) > 0;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Typography.Title level={2} className="!mb-1">
          Organizations
        </Typography.Title>
        <Typography.Text type="secondary">Choose a workspace or create a new organization.</Typography.Text>
      </div>

      <Card title="Your organizations">
        {organizations.isPending || redirecting ? <Skeleton active avatar paragraph={{ rows: 2 }} /> : null}
        {organizations.isError && !redirecting ? (
          <Alert
            type="error"
            showIcon
            role="alert"
            title={errorMessage(organizations.error)}
            action={
              <Button size="small" onClick={() => void organizations.refetch()}>
                Retry
              </Button>
            }
          />
        ) : null}
        {organizations.isSuccess && !hasOrganizations ? (
          <Empty description="You are not a member of any organization yet. Create one below to get started." />
        ) : null}
        {organizations.isSuccess && hasOrganizations ? <OrganizationList organizations={organizations.data} /> : null}
      </Card>

      <Card title="Create a new organization">
        <CreateOrganizationForm
          onCreated={(org) => {
            rememberLastOrganization(org.slug);
            router.push(workspacePath(org.slug));
          }}
        />
      </Card>
    </div>
  );
}
