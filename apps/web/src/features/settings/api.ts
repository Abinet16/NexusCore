/**
 * Organization settings (`/orgs/:orgId/settings`, API-CONTRACTS §6.14) and the caller's own settings and
 * notification preferences (`/me/settings`, `/me/notification-preferences`, §6.3).
 */
import type { NotificationPreferenceView, SettingsMap, UpdateNotificationPreferences } from '@nexuscore/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { type ApiClient, apiClient } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { useTenantMutation } from '../workspace/use-tenant-mutation';

const org = (orgId: string) => `/orgs/${encodeURIComponent(orgId)}/settings`;

export const settingsApi = (client: ApiClient = apiClient) => ({
  org: (orgId: string, signal?: AbortSignal) => client.get<SettingsMap>(org(orgId), signal ? { signal } : {}),
  updateOrg: (orgId: string, patch: SettingsMap) => client.patch<SettingsMap>(org(orgId), patch),
  me: (signal?: AbortSignal) => client.get<SettingsMap>('/me/settings', signal ? { signal } : {}),
  updateMe: (patch: SettingsMap) => client.patch<SettingsMap>('/me/settings', patch),
  preferences: (signal?: AbortSignal) =>
    client.get<NotificationPreferenceView[]>('/me/notification-preferences', signal ? { signal } : {}),
  updatePreferences: (input: UpdateNotificationPreferences) =>
    client.put<NotificationPreferenceView[]>('/me/notification-preferences', input),
});

const api = settingsApi();

export const useOrgSettings = (orgId: string) =>
  useQuery({ queryKey: queryKeys.tenant.settings(orgId), queryFn: ({ signal }) => api.org(orgId, signal) });

export const useUpdateOrgSettings = (orgId: string) =>
  useTenantMutation(orgId, (patch: SettingsMap) => api.updateOrg(orgId, patch));

export const useMySettings = () =>
  useQuery({ queryKey: queryKeys.me.settings(), queryFn: ({ signal }) => api.me(signal) });

export function useUpdateMySettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: SettingsMap) => api.updateMe(patch),
    onSuccess: (data) => queryClient.setQueryData(queryKeys.me.settings(), data),
  });
}

export const useNotificationPreferences = () =>
  useQuery({ queryKey: queryKeys.me.notificationPreferences(), queryFn: ({ signal }) => api.preferences(signal) });

export function useUpdateNotificationPreferences() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateNotificationPreferences) => api.updatePreferences(input),
    onSuccess: (data) => queryClient.setQueryData(queryKeys.me.notificationPreferences(), data),
  });
}
