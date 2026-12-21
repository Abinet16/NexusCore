'use client';

import type { MyOrganization } from '@nexuscore/contracts';
import { Alert, Button, Card, Empty, Listy, Tag, Typography } from 'antd';
import { LoadingSkeleton } from '@/components/query-state';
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
    <div role="list" aria-label="Your organizations">
      <Listy<MyOrganization>
        items={organizations}
        rowKey="id"
        virtual={false}
        itemRender={(org) => (
          <div
            role="listitem"
            className="flex items-center gap-4 border-b border-[var(--color-border)] py-3 last:border-b-0"
          >
            <OrganizationAvatar name={org.name} logoUrl={org.logoUrl} />
            <div className="min-w-0 flex-1">
              <Link
                href={workspacePath(org.slug)}
                onClick={() => rememberLastOrganization(org.slug)}
                className="font-medium"
              >
                {org.name}
              </Link>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-[var(--color-text-muted)]">
                <span>/o/{org.slug}</span>
                {org.roles.map((role) => (
                  <Tag key={role.id}>{role.name}</Tag>
                ))}
                {org.status !== 'active' ? <Tag color="red">{org.status}</Tag> : null}
              </div>
            </div>
            <Link
              href={workspacePath(org.slug)}
              onClick={() => rememberLastOrganization(org.slug)}
              className="text-[var(--color-brand)] hover:underline"
              aria-label={`Open ${org.name}`}
            >
              Open
            </Link>
          </div>
        )}
      />
    </div>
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
        <Typography.Title level={1} className="!mb-1 !text-2xl">
          Organizations
        </Typography.Title>
        <Typography.Text type="secondary">Choose a workspace or create a new organization.</Typography.Text>
      </div>

      <Card title="Your organizations">
        {organizations.isPending || redirecting ? <LoadingSkeleton avatar paragraph={{ rows: 2 }} /> : null}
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
