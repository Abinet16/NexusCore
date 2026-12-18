/** The caller's own in-app notifications (`/me/notifications*`, API-CONTRACTS §6.3). */
import type { NotificationView } from '@nexuscore/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { type ApiClient, apiClient } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

export const UNREAD_POLL_MS = 60_000;
export const RECENT_LIMIT = 10;

export const notificationsApi = (client: ApiClient = apiClient) => ({
  unreadCount: (signal?: AbortSignal) =>
    client.get<{ count: number }>('/me/notifications/unread-count', signal ? { signal } : {}),
  recent: (signal?: AbortSignal) =>
    client.get<NotificationView[]>('/me/notifications', {
      query: { limit: RECENT_LIMIT },
      ...(signal ? { signal } : {}),
    }),
  markRead: (id: string) => client.post<void>(`/me/notifications/${encodeURIComponent(id)}/read`, {}),
  markAllRead: () => client.post<void>('/me/notifications/read-all', {}),
});

const api = notificationsApi();

export const useUnreadCount = () =>
  useQuery({
    queryKey: queryKeys.me.unreadCount(),
    queryFn: ({ signal }) => api.unreadCount(signal),
    refetchInterval: UNREAD_POLL_MS,
  });

export const useRecentNotifications = (enabled: boolean) =>
  useQuery({ queryKey: queryKeys.me.notificationList(), queryFn: ({ signal }) => api.recent(signal), enabled });

function useReadMutation<TVariables>(mutationFn: (v: TVariables) => Promise<void>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.me.notifications() }),
  });
}

export const useMarkRead = () => useReadMutation((id: string) => api.markRead(id));
export const useMarkAllRead = () => useReadMutation(() => api.markAllRead());
