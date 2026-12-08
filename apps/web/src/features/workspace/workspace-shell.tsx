'use client';

import { Alert, Button, Result, Spin } from 'antd';
import { type ReactNode, useEffect } from 'react';

import { DashboardShell } from '@/components/shells/dashboard-shell';
import { errorMessage } from '@/lib/error-messages';
import { rememberLastOrganization } from '@/lib/last-organization';

import { findOrganizationBySlug, useMyOrganizations } from '../organizations/api';
import { OrganizationSwitcher } from '../organizations/organization-switcher';
import { ORGANIZATION_PICKER_PATH } from '../session/post-login';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { UserMenu } from '../session/user-menu';
import { WorkspaceContext } from './workspace-context';

function FullPage({ children }: { children: ReactNode }) {
  return <div className="flex min-h-screen items-center justify-center p-6">{children}</div>;
}

/**
 * Workspace layout for `/o/[orgSlug]`: resolves the slug against the caller's ACTIVE memberships
 * (UX only — every tenant API call is re-authorized by core-api), renders header (organization switcher +
 * user menu) and the sider placeholder (real navigation: Phase 9).
 */
export function WorkspaceShell({ orgSlug, children }: { orgSlug: string; children: ReactNode }) {
  const organizations = useMyOrganizations();
  const redirecting = useRedirectWhenUnauthenticated(organizations.error);
  const current = findOrganizationBySlug(organizations.data, orgSlug);

  useEffect(() => {
    if (current) rememberLastOrganization(current.slug);
  }, [current]);

  if (organizations.isPending || redirecting) {
    return (
      <FullPage>
        <Spin size="large" description="Loading workspace…" />
      </FullPage>
    );
  }

  if (organizations.isError) {
    return (
      <FullPage>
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
      </FullPage>
    );
  }

  if (!current) {
    return (
      <FullPage>
        <Result
          status="404"
          title="Organization not found"
          subTitle="This organization does not exist or you are not a member of it."
          extra={
            <Button type="primary" href={ORGANIZATION_PICKER_PATH}>
              Choose an organization
            </Button>
          }
        />
      </FullPage>
    );
  }

  return (
    <WorkspaceContext.Provider value={current}>
      <DashboardShell
        headerStart={<OrganizationSwitcher current={current} organizations={organizations.data} />}
        headerEnd={<UserMenu />}
        sider={
          <p className="px-3 text-xs text-[var(--color-text-muted)]">
            Navigation appears here as modules and permissions are configured.
          </p>
        }
      >
        {children}
      </DashboardShell>
    </WorkspaceContext.Provider>
  );
}
