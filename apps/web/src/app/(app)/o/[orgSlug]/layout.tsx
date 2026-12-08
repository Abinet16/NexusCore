import { WorkspaceShell } from '@/features/workspace/workspace-shell';

/**
 * Organization workspace (`/o/:orgSlug/**`, tenant context in the URL — ADR-0003). The slug is resolved
 * client-side against `GET /api/v1/me/organizations`, then `GET /api/v1/orgs/:orgId/context` bootstraps the
 * workspace (membership + effective permissions for UI gating, P4-7/P4-8).
 */
export default async function OrganizationLayout({ children, params }: LayoutProps<'/o/[orgSlug]'>) {
  const { orgSlug } = await params;
  return <WorkspaceShell orgSlug={orgSlug}>{children}</WorkspaceShell>;
}
