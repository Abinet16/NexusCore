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
    settings: () => ['me', 'settings'] as const,
    notificationPreferences: () => ['me', 'notification-preferences'] as const,
    notifications: () => ['me', 'notifications'] as const,
    notificationList: () => ['me', 'notifications', 'list'] as const,
    unreadCount: () => ['me', 'notifications', 'unread-count'] as const,
    sessions: () => ['me', 'sessions'] as const,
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
    invoices: (orgId: string, page: number) => ['tenant', orgId, 'billing', 'invoices', 'list', page] as const,
    invoice: (orgId: string, invoiceId: string) =>
      ['tenant', orgId, 'billing', 'invoices', 'detail', invoiceId] as const,
    payments: (orgId: string, page: number) => ['tenant', orgId, 'billing', 'payments', page] as const,
    paymentMethods: (orgId: string) => ['tenant', orgId, 'billing', 'payment-methods'] as const,
    billingProfile: (orgId: string) => ['tenant', orgId, 'billing', 'profile'] as const,
    auditLogs: (orgId: string, filters: object) => ['tenant', orgId, 'audit-logs', 'list', filters] as const,
    auditExport: (orgId: string, exportId: string) => ['tenant', orgId, 'audit-logs', 'export', exportId] as const,
    moduleCatalog: (orgId: string) => ['tenant', orgId, 'modules', 'catalog'] as const,
    installedModules: (orgId: string) => ['tenant', orgId, 'modules', 'installed'] as const,
    moduleConfiguration: (orgId: string, moduleKey: string) =>
      ['tenant', orgId, 'modules', 'configuration', moduleKey] as const,
    settings: (orgId: string) => ['tenant', orgId, 'settings'] as const,
    permissionCatalog: (orgId: string) => ['tenant', orgId, 'permissions'] as const,
  },
  /** Platform administration (`/admin/**`); every admin mutation invalidates the whole prefix. */
  admin: {
    all: ['admin'] as const,
    list: (area: string, query: object) => ['admin', area, 'list', query] as const,
    detail: (area: string, id: string) => ['admin', area, 'detail', id] as const,
    plans: (includeInactive: boolean) => ['admin', 'plans', 'list', includeInactive] as const,
    modules: () => ['admin', 'modules', 'list'] as const,
    settings: () => ['admin', 'settings'] as const,
    auditLogs: (filters: object) => ['admin', 'audit-logs', 'list', filters] as const,
  },
  billing: {
    publicPlans: () => ['billing', 'public-plans'] as const,
  },
  invitations: {
    preview: (token: string) => ['invitations', 'preview', token] as const,
  },
} as const;
