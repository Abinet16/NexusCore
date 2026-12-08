import { WorkspaceShell } from '@/features/workspace/workspace-shell';

/**
 * Organization workspace (`/o/:orgSlug/**`, tenant context in the URL — ADR-0003). The slug is resolved
 * client-side against `GET /api/v1/me/organizations`; `GET /api/v1/orgs/:orgId/context` becomes the
 * workspace bootstrap with Phase 4 (P4-7).
 */
export default async function OrganizationLayout({ children, params }: LayoutProps<'/o/[orgSlug]'>) {
  const { orgSlug } = await params;
  return <WorkspaceShell orgSlug={orgSlug}>{children}</WorkspaceShell>;
}
