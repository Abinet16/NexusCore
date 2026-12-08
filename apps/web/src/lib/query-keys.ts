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
} as const;
