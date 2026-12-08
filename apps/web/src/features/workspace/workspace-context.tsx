'use client';

import type { MyOrganization, OrganizationContext } from '@nexuscore/contracts';
import { createContext, useContext } from 'react';

/**
 * Active workspace of `/o/[orgSlug]`: the membership entry the slug resolved to (`GET /me/organizations`)
 * and the organization bootstrap (`GET /orgs/:orgId/context`: membership, effective permissions, …).
 */
export interface Workspace {
  organization: MyOrganization;
  context: OrganizationContext;
}

export const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspace(): Workspace;
export function useWorkspace(options: { optional: true }): Workspace | null;
export function useWorkspace(options?: { optional?: boolean }): Workspace | null {
  const workspace = useContext(WorkspaceContext);
  if (!workspace && !options?.optional) throw new Error('useWorkspace must be used inside the workspace layout');
  return workspace;
}

/** Organization id + the caller's own membership id (the API addresses tenants by id, ADR-0003). */
export function useWorkspaceIds() {
  const { organization, context } = useWorkspace();
  return { orgId: organization.id, membershipId: context.membership.id };
}
