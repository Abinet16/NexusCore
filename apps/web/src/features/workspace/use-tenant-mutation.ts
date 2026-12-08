'use client';

import { type MutationFunction, useMutation, useQueryClient } from '@tanstack/react-query';

import { ApiError } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

/**
 * Mutation against `/orgs/:orgId/**`. Afterwards — success or authorization failure — every cached query
 * of the organization is invalidated, including the workspace context: RBAC changes can alter the caller's
 * own effective permissions, and a 403 means the UI's view of them is stale.
 */
export function useTenantMutation<TData, TVariables = void>(
  orgId: string,
  mutationFn: MutationFunction<TData, TVariables>,
) {
  const queryClient = useQueryClient();
  return useMutation<TData, unknown, TVariables>({
    mutationFn,
    onSettled: async (_data, error) => {
      const stale =
        !error ||
        (error instanceof ApiError && ['PERMISSION_DENIED', 'NOT_A_MEMBER', 'NOT_FOUND'].includes(error.code));
      if (stale) await queryClient.invalidateQueries({ queryKey: queryKeys.tenant.all(orgId) });
    },
  });
}
