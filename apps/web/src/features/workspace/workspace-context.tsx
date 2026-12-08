'use client';

import type { MyOrganization } from '@nexuscore/contracts';
import { createContext, useContext } from 'react';

/** Active organization of the `/o/[orgSlug]` workspace (resolved from the caller's memberships). */
export const WorkspaceContext = createContext<MyOrganization | null>(null);

export function useWorkspaceOrganization(): MyOrganization {
  const organization = useContext(WorkspaceContext);
  if (!organization) throw new Error('useWorkspaceOrganization must be used inside the workspace layout');
  return organization;
}
