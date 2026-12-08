/**
 * Invitations: admin side (API-CONTRACTS §6.7) and invitee side — public preview (§6.1), accept / decline
 * (§6.4). The raw token only ever travels in the email link and in the invitee's accept/decline body.
 */
import type {
  AcceptInvitationResponse,
  CreateInvitationRequest,
  Invitation,
  InvitationPreview,
  InvitationStatus,
} from '@nexuscore/contracts';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { type ApiClient, apiClient } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { listPage } from '../members/api';
import { useTenantMutation } from '../workspace/use-tenant-mutation';

export interface InvitationsQuery {
  page: number;
  pageSize: number;
  status?: InvitationStatus | undefined;
  [key: string]: string | number | undefined;
}

const invitations = (orgId: string) => `/orgs/${encodeURIComponent(orgId)}/invitations`;

export const invitationsApi = (client: ApiClient = apiClient) => ({
  list: (orgId: string, query: InvitationsQuery, signal?: AbortSignal) =>
    listPage<Invitation>(client, invitations(orgId), query, signal),
  create: (orgId: string, input: CreateInvitationRequest) => client.post<Invitation>(invitations(orgId), input),
  resend: (orgId: string, id: string) =>
    client.post<Invitation>(`${invitations(orgId)}/${encodeURIComponent(id)}/resend`, {}),
  revoke: (orgId: string, id: string) => client.delete(`${invitations(orgId)}/${encodeURIComponent(id)}`),
  preview: (token: string, signal?: AbortSignal) =>
    client.get<InvitationPreview>(`/public/invitations/${encodeURIComponent(token)}`, signal ? { signal } : {}),
  accept: (token: string) => client.post<AcceptInvitationResponse>('/invitations/accept', { token }),
  decline: (token: string) => client.post<void>('/invitations/decline', { token }),
});

const api = invitationsApi();

export const useInvitations = (orgId: string, query: InvitationsQuery) =>
  useQuery({
    queryKey: queryKeys.tenant.invitations(orgId, query),
    queryFn: ({ signal }) => api.list(orgId, query, signal),
    placeholderData: keepPreviousData,
  });

export const useCreateInvitation = (orgId: string) =>
  useTenantMutation(orgId, (input: CreateInvitationRequest) => api.create(orgId, input));

export const useResendInvitation = (orgId: string) => useTenantMutation(orgId, (id: string) => api.resend(orgId, id));

export const useRevokeInvitation = (orgId: string) => useTenantMutation(orgId, (id: string) => api.revoke(orgId, id));

export const useInvitationPreview = (token: string) =>
  useQuery({
    queryKey: queryKeys.invitations.preview(token),
    queryFn: ({ signal }) => api.preview(token, signal),
    staleTime: Infinity,
  });

/** Accepts; the membership list is refreshed so the new workspace resolves immediately. */
export function useAcceptInvitation(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.accept(token),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.me.organizations() });
    },
  });
}

export const useDeclineInvitation = (token: string) => useMutation({ mutationFn: () => api.decline(token) });
