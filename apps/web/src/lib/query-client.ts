import { QueryClient } from '@tanstack/react-query';

import { ApiError } from './api-client';

/** Shared defaults: no retries for caller errors (4xx), short retry for transient failures. */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: (failureCount, error) => (error instanceof ApiError && !error.retryable ? false : failureCount < 2),
      },
      mutations: { retry: false },
    },
  });
}
