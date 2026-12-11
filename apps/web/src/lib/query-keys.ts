/** TanStack Query key factory (one place for cache keys and invalidation). */
export const queryKeys = {
  system: {
    all: ['system'] as const,
    health: (service: 'core' | 'billing') => ['system', 'health', service] as const,
  },
  me: {
    all: ['me'] as const,
    profile: () => ['me', 'profile'] as const,
    organizations: () => ['me', 'organizations'] as const,
  },
  organizations: {
    all: ['organizations'] as const,
    detail: (orgId: string) => ['organizations', orgId] as const,
  },
  /**
   * Everything scoped to one organization (`/orgs/:orgId/**` except the profile above). RBAC mutations
   * invalidate the whole prefix: any of them can change the caller's own effective permissions.
   */
  tenant: {
    all: (orgId: string) => ['tenant', orgId] as const,
    context: (orgId: string) => ['tenant', orgId, 'context'] as const,
    members: (orgId: string) => ['tenant', orgId, 'members'] as const,
    memberList: (orgId: string, query: object) => ['tenant', orgId, 'members', 'list', query] as const,
    member: (orgId: string, membershipId: string) => ['tenant', orgId, 'members', 'detail', membershipId] as const,
    effectivePermissions: (orgId: string, membershipId: string) =>
      ['tenant', orgId, 'members', 'effective', membershipId] as const,
    invitations: (orgId: string, query: object) => ['tenant', orgId, 'invitations', query] as const,
    roles: (orgId: string, query: object) => ['tenant', orgId, 'roles', query] as const,
    billingPlans: (orgId: string) => ['tenant', orgId, 'billing', 'plans'] as const,
    subscription: (orgId: string) => ['tenant', orgId, 'billing', 'subscription'] as const,
    usage: (orgId: string) => ['tenant', orgId, 'billing', 'usage'] as const,
    usageRecords: (orgId: string, cursor: string | null) =>
      ['tenant', orgId, 'billing', 'usage-records', cursor] as const,
    permissionCatalog: (orgId: string) => ['tenant', orgId, 'permissions'] as const,
  },
  billing: {
    publicPlans: () => ['billing', 'public-plans'] as const,
  },
  invitations: {
    preview: (token: string) => ['invitations', 'preview', token] as const,
  },
} as const;
