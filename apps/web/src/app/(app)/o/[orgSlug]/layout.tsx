import type { ReactNode } from 'react';

import { DashboardShell } from '@/components/shells/dashboard-shell';

/**
 * Organization workspace (`/o/:orgSlug/**`, tenant context in the URL — ADR-0003). Session, membership
 * and context bootstrap (`GET /api/v1/orgs/:orgId/context`) are wired in Phase 3/4.
 */
export default async function OrganizationLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ orgSlug: string }>;
}) {
  const { orgSlug } = await params;
  return (
    <DashboardShell title="Organization" subtitle={orgSlug}>
      {children}
    </DashboardShell>
  );
}
