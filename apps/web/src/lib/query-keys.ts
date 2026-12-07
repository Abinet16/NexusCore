/** TanStack Query key factory (one place for cache keys and invalidation). */
export const queryKeys = {
  system: {
    all: ['system'] as const,
    health: (service: 'core' | 'billing') => ['system', 'health', service] as const,
  },
} as const;
