'use client';

import { Alert, Button, Result, Spin } from 'antd';
import { type ReactNode, useEffect, useMemo } from 'react';

import { DashboardShell } from '@/components/shells/dashboard-shell';
import { ApiError } from '@/lib/api-client';
import { errorMessage } from '@/lib/error-messages';
import { rememberLastOrganization } from '@/lib/last-organization';

import { TwoFactorRequired } from '../auth/two-factor-required';
import { findOrganizationBySlug, useMyOrganizations, useOrganizationContext } from '../organizations/api';
import { OrganizationSwitcher } from '../organizations/organization-switcher';
import { NotificationBell } from '../notifications/notification-bell';
import { ORGANIZATION_PICKER_PATH } from '../session/post-login';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { UserMenu } from '../session/user-menu';
import { type Workspace, WorkspaceContext } from './workspace-context';
import { WorkspaceNav } from './workspace-nav';

function FullPage({ children }: { children: ReactNode }) {
  return <div className="flex min-h-screen items-center justify-center p-6">{children}</div>;
}

function NotFound() {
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

function LoadError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <FullPage>
      <Alert
        type="error"
        showIcon
        role="alert"
        title={errorMessage(error)}
        action={
          <Button size="small" onClick={retry}>
            Retry
          </Button>
        }
      />
    </FullPage>
  );
}

/** The membership ended / never existed (403 NOT_A_MEMBER, 404) — same answer as an unknown slug. */
const lostAccess = (error: unknown) =>
  error instanceof ApiError && ['NOT_A_MEMBER', 'ORGANIZATION_NOT_FOUND', 'NOT_FOUND'].includes(error.code);

/**
 * Workspace layout for `/o/[orgSlug]`: resolves the slug to an organization id through the caller's ACTIVE
 * memberships (`GET /me/organizations`), then bootstraps the workspace with `GET /orgs/:orgId/context`
 * (membership + effective permissions for UI gating — every tenant API call is re-authorized by core-api).
 * Renders the header (organization switcher + user menu) and the permission-gated sider navigation.
 */
export function WorkspaceShell({ orgSlug, children }: { orgSlug: string; children: ReactNode }) {
  const organizations = useMyOrganizations();
  const current = findOrganizationBySlug(organizations.data, orgSlug);
  const context = useOrganizationContext(current?.id);
  const redirecting = useRedirectWhenUnauthenticated(organizations.error ?? context.error);

  useEffect(() => {
    if (current) rememberLastOrganization(current.slug);
  }, [current]);

  const workspace = useMemo<Workspace | null>(
    () => (current && context.data ? { organization: current, context: context.data } : null),
    [current, context.data],
  );

  if (organizations.isPending || redirecting || (current && context.isPending)) {
    return (
      <FullPage>
        <Spin size="large" description="Loading workspace…" />
      </FullPage>
    );
  }

  if (organizations.isError)
    return <LoadError error={organizations.error} retry={() => void organizations.refetch()} />;
  if (!current || lostAccess(context.error)) return <NotFound />;
  if (context.error instanceof ApiError && context.error.code === 'TWO_FACTOR_REQUIRED')
    return (
      <FullPage>
        <TwoFactorRequired reason="organization" onEnabled={() => void context.refetch()} />
      </FullPage>
    );
  if (!workspace) return <LoadError error={context.error} retry={() => void context.refetch()} />;

  return (
    <WorkspaceContext.Provider value={workspace}>
      <DashboardShell
        headerStart={<OrganizationSwitcher current={current} organizations={organizations.data} />}
        headerEnd={
          <>
            <NotificationBell />
            <UserMenu />
          </>
        }
        sider={<WorkspaceNav />}
      >
        {children}
      </DashboardShell>
    </WorkspaceContext.Provider>
  );
}
