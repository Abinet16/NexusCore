/** Workspace fixtures: a membership + `/context` bootstrap with chosen permissions, and a render helper. */
import type { MyOrganization, OrganizationContext, RoleSummary } from '@nexuscore/contracts';
import type { RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';

import { WorkspaceContext } from '@/features/workspace/workspace-context';

import { createTestQueryClient, renderWithProviders } from './render';

export const ORG_ID = '11111111-1111-4111-8111-111111111111';
export const SELF_MEMBERSHIP_ID = '22222222-2222-4222-8222-222222222222';

export const ownerRole: RoleSummary = { id: 'r-owner', key: 'owner', name: 'Owner', isSystem: true };
export const memberRole: RoleSummary = { id: 'r-member', key: 'member', name: 'Member', isSystem: true };

export const ALL_CORE = [
  'organization.read',
  'organization.update',
  'organization.transfer',
  'organization.delete',
  'members.read',
  'members.create',
  'members.update',
  'members.delete',
  'roles.read',
  'roles.manage',
  'roles.assign',
  'billing.read',
  'billing.manage',
  'modules.read',
  'modules.install',
  'modules.manage',
  'audit.read',
  'settings.read',
  'settings.manage',
] as const;

export function myOrganization(roles: RoleSummary[] = [ownerRole]): MyOrganization {
  return {
    id: ORG_ID,
    name: 'Acme',
    slug: 'acme',
    logoUrl: null,
    status: 'active',
    membershipId: SELF_MEMBERSHIP_ID,
    roles,
  };
}

export function organizationContext(
  permissions: readonly string[],
  roles: RoleSummary[] = [ownerRole],
  scopedPermissions: OrganizationContext['scopedPermissions'] = [],
): OrganizationContext {
  return {
    organization: { id: ORG_ID, name: 'Acme', slug: 'acme', logoUrl: null, status: 'active' },
    membership: { id: SELF_MEMBERSHIP_ID, status: 'active', roles },
    permissions: [...permissions] as OrganizationContext['permissions'],
    scopedPermissions,
    entitlements: null,
    subscription: null,
    modules: [],
    navigation: [],
    entitlementsDegraded: false,
  };
}

export function renderInWorkspace(
  ui: ReactElement,
  {
    permissions = ALL_CORE,
    roles = [ownerRole],
    scopedPermissions = [],
    queryClient = createTestQueryClient(),
  }: {
    permissions?: readonly string[];
    roles?: RoleSummary[];
    scopedPermissions?: OrganizationContext['scopedPermissions'];
    queryClient?: ReturnType<typeof createTestQueryClient>;
  } = {},
): RenderResult & { queryClient: ReturnType<typeof createTestQueryClient> } {
  const value = {
    organization: myOrganization(roles),
    context: organizationContext(permissions, roles, scopedPermissions),
  };
  return renderWithProviders(<WorkspaceContext.Provider value={value}>{ui}</WorkspaceContext.Provider>, {
    queryClient,
  });
}

/** `{ error }` envelope body. */
export const apiError = (code: string, meta: Record<string, unknown> = {}, message = 'error') => ({
  error: { code, message, meta, requestId: 'req-test' },
});

/** `{ data, meta.pagination }` [page] list body. */
export const pageOf = <T,>(items: T[], page = 1, pageSize = 20) => ({
  data: items,
  meta: { pagination: { type: 'page', page, pageSize, totalItems: items.length, totalPages: 1 } },
});
