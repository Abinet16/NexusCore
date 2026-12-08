/** Roles and the permission catalog (API-CONTRACTS §6.8). */
import type { CreateRoleRequest, PermissionDefinition, Role, UpdateRoleRequest } from '@nexuscore/contracts';
import { PAGE_SIZE_MAX } from '@nexuscore/contracts';
import { useQuery } from '@tanstack/react-query';

import { type ApiClient, apiClient } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { listPage } from '../members/api';
import { useTenantMutation } from '../workspace/use-tenant-mutation';

const roles = (orgId: string) => `/orgs/${encodeURIComponent(orgId)}/roles`;
const role = (orgId: string, roleId: string) => `${roles(orgId)}/${encodeURIComponent(roleId)}`;

export const rolesApi = (client: ApiClient = apiClient) => ({
  list: (
    orgId: string,
    query: { page?: number; pageSize?: number; type?: 'system' | 'custom' },
    signal?: AbortSignal,
  ) => listPage<Role>(client, roles(orgId), query, signal),
  catalog: (orgId: string, signal?: AbortSignal) =>
    client.get<PermissionDefinition[]>(`/orgs/${encodeURIComponent(orgId)}/permissions`, signal ? { signal } : {}),
  create: (orgId: string, input: CreateRoleRequest) => client.post<Role>(roles(orgId), input),
  update: (orgId: string, roleId: string, input: UpdateRoleRequest) => client.patch<Role>(role(orgId, roleId), input),
  setPermissions: (orgId: string, roleId: string, permissionKeys: string[]) =>
    client.put<Role>(`${role(orgId, roleId)}/permissions`, { permissionKeys }),
  remove: (orgId: string, roleId: string, reassignToRoleId?: string) =>
    client.delete(role(orgId, roleId), reassignToRoleId ? { query: { reassignToRoleId } } : {}),
});

const api = rolesApi();

/**
 * Every role of the organization (system + custom) in one page of {@link PAGE_SIZE_MAX} — enough for
 * selects and the roles table in MVP (custom roles per org are few).
 */
export const useRoles = (orgId: string, enabled = true) =>
  useQuery({
    queryKey: queryKeys.tenant.roles(orgId, { pageSize: PAGE_SIZE_MAX }),
    queryFn: ({ signal }) => api.list(orgId, { page: 1, pageSize: PAGE_SIZE_MAX }, signal),
    select: (page) => page.items,
    enabled,
  });

export const usePermissionCatalog = (orgId: string, enabled = true) =>
  useQuery({
    queryKey: queryKeys.tenant.permissionCatalog(orgId),
    queryFn: ({ signal }) => api.catalog(orgId, signal),
    staleTime: 5 * 60_000,
    enabled,
  });

export const useCreateRole = (orgId: string) =>
  useTenantMutation(orgId, (input: CreateRoleRequest) => api.create(orgId, input));

/** Rename / describe (PATCH) and replace permissions (PUT) — only the parts that changed are sent. */
export const useSaveRole = (orgId: string) =>
  useTenantMutation(
    orgId,
    async ({
      roleId,
      details,
      permissionKeys,
    }: {
      roleId: string;
      details?: UpdateRoleRequest;
      permissionKeys?: string[];
    }) => {
      if (details) await api.update(orgId, roleId, details);
      if (permissionKeys) await api.setPermissions(orgId, roleId, permissionKeys);
    },
  );

export const useDeleteRole = (orgId: string) =>
  useTenantMutation(orgId, ({ roleId, reassignToRoleId }: { roleId: string; reassignToRoleId?: string }) =>
    api.remove(orgId, roleId, reassignToRoleId),
  );
