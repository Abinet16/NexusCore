/**
 * Members, role assignments, overrides and the effective-permissions explain view
 * (API-CONTRACTS §6.6, §6.8). Every mutation goes through {@link useTenantMutation} (invalidates the
 * organization's cached queries, including the caller's own workspace context).
 */
import type {
  AssignRoleRequest,
  EffectivePermissions,
  ListMembersQuery,
  Member,
  MemberDetail,
  MemberRoleAssignment,
  PagePagination,
  PermissionOverride,
  SuspendMemberRequest,
  UpsertOverrideRequest,
} from '@nexuscore/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { type ApiClient, apiClient, type QueryValue } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { useTenantMutation } from '../workspace/use-tenant-mutation';

export type MembersQuery = Partial<ListMembersQuery>;

export interface Page<T> {
  items: T[];
  pagination: PagePagination;
}

const org = (orgId: string) => `/orgs/${encodeURIComponent(orgId)}`;
const member = (orgId: string, membershipId: string) => `${org(orgId)}/members/${encodeURIComponent(membershipId)}`;

export async function listPage<T>(
  client: ApiClient,
  path: string,
  query: Record<string, QueryValue>,
  signal?: AbortSignal,
): Promise<Page<T>> {
  const res = await client.list<T>(path, { query, ...(signal ? { signal } : {}) });
  const pagination = res.meta.pagination;
  if (pagination.type !== 'page') throw new Error('expected page pagination');
  return { items: res.data, pagination };
}

export const membersApi = (client: ApiClient = apiClient) => ({
  list: (orgId: string, query: MembersQuery, signal?: AbortSignal) =>
    listPage<Member>(client, `${org(orgId)}/members`, query, signal),
  detail: (orgId: string, membershipId: string, signal?: AbortSignal) =>
    client.get<MemberDetail>(member(orgId, membershipId), signal ? { signal } : {}),
  effectivePermissions: (orgId: string, membershipId: string, signal?: AbortSignal) =>
    client.get<EffectivePermissions>(`${member(orgId, membershipId)}/effective-permissions`, signal ? { signal } : {}),
  suspend: (orgId: string, membershipId: string, input: SuspendMemberRequest) =>
    client.post<Member>(`${member(orgId, membershipId)}/suspend`, input),
  reactivate: (orgId: string, membershipId: string) =>
    client.post<Member>(`${member(orgId, membershipId)}/reactivate`, {}),
  remove: (orgId: string, membershipId: string) => client.delete(member(orgId, membershipId)),
  assignRole: (orgId: string, membershipId: string, input: AssignRoleRequest) =>
    client.post<MemberRoleAssignment>(`${member(orgId, membershipId)}/roles`, input),
  unassignRole: (orgId: string, membershipId: string, assignmentId: string) =>
    client.delete(`${member(orgId, membershipId)}/roles/${encodeURIComponent(assignmentId)}`),
  upsertOverride: (orgId: string, membershipId: string, input: UpsertOverrideRequest) =>
    client.put<PermissionOverride>(`${member(orgId, membershipId)}/overrides`, input),
  deleteOverride: (orgId: string, membershipId: string, overrideId: string) =>
    client.delete(`${member(orgId, membershipId)}/overrides/${encodeURIComponent(overrideId)}`),
});

const api = membersApi();

export const useMembers = (orgId: string, query: MembersQuery) =>
  useQuery({
    queryKey: queryKeys.tenant.memberList(orgId, query),
    queryFn: ({ signal }) => api.list(orgId, query, signal),
    placeholderData: keepPreviousData,
  });

export const useMemberDetail = (orgId: string, membershipId: string | null) =>
  useQuery({
    queryKey: queryKeys.tenant.member(orgId, membershipId ?? ''),
    queryFn: ({ signal }) => api.detail(orgId, membershipId!, signal),
    enabled: Boolean(membershipId),
  });

export const useEffectivePermissions = (orgId: string, membershipId: string | null, enabled = true) =>
  useQuery({
    queryKey: queryKeys.tenant.effectivePermissions(orgId, membershipId ?? ''),
    queryFn: ({ signal }) => api.effectivePermissions(orgId, membershipId!, signal),
    enabled: Boolean(membershipId) && enabled,
  });

export const useSuspendMember = (orgId: string) =>
  useTenantMutation(orgId, ({ membershipId, reason }: { membershipId: string; reason?: string }) =>
    api.suspend(orgId, membershipId, reason ? { reason } : {}),
  );

export const useReactivateMember = (orgId: string) =>
  useTenantMutation(orgId, (membershipId: string) => api.reactivate(orgId, membershipId));

export const useRemoveMember = (orgId: string) =>
  useTenantMutation(orgId, (membershipId: string) => api.remove(orgId, membershipId));

export const useAssignRole = (orgId: string, membershipId: string) =>
  useTenantMutation(orgId, (input: AssignRoleRequest) => api.assignRole(orgId, membershipId, input));

export const useUnassignRole = (orgId: string, membershipId: string) =>
  useTenantMutation(orgId, (assignmentId: string) => api.unassignRole(orgId, membershipId, assignmentId));

export const useUpsertOverride = (orgId: string, membershipId: string) =>
  useTenantMutation(orgId, (input: UpsertOverrideRequest) => api.upsertOverride(orgId, membershipId, input));

export const useDeleteOverride = (orgId: string, membershipId: string) =>
  useTenantMutation(orgId, (overrideId: string) => api.deleteOverride(orgId, membershipId, overrideId));
