/**
 * Identity & organization queries (API-CONTRACTS §6.3–§6.4): `GET /me`, `GET /me/organizations`,
 * `GET /orgs/:orgId`, `POST /orgs`. The workspace URL carries the slug; the API is addressed by org id
 * (ADR-0003), so slugs are resolved through the caller's own membership list.
 */
import type { CreateOrganizationRequest, MeResponse, MyOrganization, Organization } from '@nexuscore/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { type ApiClient, apiClient } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

export const organizationsApi = (client: ApiClient = apiClient) => ({
  me: (signal?: AbortSignal) => client.get<MeResponse>('/me', signal ? { signal } : {}),
  myOrganizations: (signal?: AbortSignal) =>
    client.get<MyOrganization[]>('/me/organizations', signal ? { signal } : {}),
  organization: (orgId: string, signal?: AbortSignal) =>
    client.get<Organization>(`/orgs/${encodeURIComponent(orgId)}`, signal ? { signal } : {}),
  create: (input: CreateOrganizationRequest) => client.post<Organization>('/orgs', input),
});

const api = organizationsApi();

export const meQueryOptions = () => ({
  queryKey: queryKeys.me.profile(),
  queryFn: ({ signal }: { signal: AbortSignal }) => api.me(signal),
});

export const myOrganizationsQueryOptions = () => ({
  queryKey: queryKeys.me.organizations(),
  queryFn: ({ signal }: { signal: AbortSignal }) => api.myOrganizations(signal),
});

export const useMe = () => useQuery(meQueryOptions());

export const useMyOrganizations = () => useQuery(myOrganizationsQueryOptions());

export const useOrganization = (orgId: string | undefined) =>
  useQuery({
    queryKey: queryKeys.organizations.detail(orgId ?? ''),
    queryFn: ({ signal }) => api.organization(orgId!, signal),
    enabled: Boolean(orgId),
  });

/** Creates an organization (caller becomes owner) and refreshes the membership list. */
export function useCreateOrganization() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateOrganizationRequest) => api.create(input),
    onSuccess: async (organization) => {
      queryClient.setQueryData(queryKeys.organizations.detail(organization.id), organization);
      await queryClient.invalidateQueries({ queryKey: queryKeys.me.organizations() });
    },
  });
}

/** The membership entry whose slug matches the workspace URL (undefined = not a member / unknown). */
export const findOrganizationBySlug = (organizations: readonly MyOrganization[] | undefined, slug: string) =>
  organizations?.find((org) => org.slug === slug);
