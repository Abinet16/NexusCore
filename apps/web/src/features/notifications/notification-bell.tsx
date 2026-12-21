'use client';

import type { NotificationView } from '@nexuscore/contracts';
import { Badge, Button, Empty, Popover, Typography } from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { safeNextPath } from '@/lib/safe-redirect';

import { formatDateTime } from '../authorization/format';
import { useMarkAllRead, useMarkRead, useRecentNotifications, useUnreadCount } from './api';

/** Only same-origin relative paths are followed (the API stores arbitrary text in `actionUrl`). */
export const relativeActionUrl = (url: string | null): string | null => safeNextPath(url);

function NotificationList({ onNavigate }: { onNavigate: () => void }) {
  const router = useRouter();
  const recent = useRecentNotifications(true);
  const markRead = useMarkRead();

  if (recent.isPending) return <LoadingSkeleton />;
  if (recent.isError) return <QueryError error={recent.error} retry={() => void recent.refetch()} />;
  if (recent.data.length === 0) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No notifications" />;

  const open = (n: NotificationView) => {
    if (!n.readAt) markRead.mutate(n.id);
    const target = relativeActionUrl(n.actionUrl);
    if (target) {
      onNavigate();
      router.push(target);
    }
  };

  return (
    <ul className="m-0 flex max-h-96 w-80 list-none flex-col gap-1 overflow-auto p-0">
      {recent.data.map((n) => (
        <li key={n.id}>
          <button
            type="button"
            onClick={() => open(n)}
            className="flex w-full cursor-pointer flex-col items-start gap-0.5 rounded border-0 bg-transparent p-2 text-start hover:bg-black/5"
          >
            <span className={n.readAt ? '' : 'font-semibold'}>
              {!n.readAt ? (
                <>
                  <Badge status="processing" className="me-2" />
                  <span className="sr-only">Unread: </span>
                </>
              ) : null}
              {n.title}
            </span>
            <span className="text-xs text-[var(--color-text-muted)]">{n.body}</span>
            <span className="text-xs text-[var(--color-text-muted)]">{formatDateTime(n.createdAt)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Header bell: unread badge (polled every 60 s) and a popover with the most recent notifications. */
export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const unread = useUnreadCount();
  const markAll = useMarkAllRead();
  const count = unread.data?.count ?? 0;

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement="bottomRight"
      title={
        <div className="flex items-center justify-between gap-4">
          <Typography.Text strong>Notifications</Typography.Text>
          <Button
            type="link"
            size="small"
            disabled={count === 0}
            loading={markAll.isPending}
            onClick={() => markAll.mutate()}
          >
            Mark all read
          </Button>
        </div>
      }
      content={<NotificationList onNavigate={() => setOpen(false)} />}
    >
      <Badge count={count} overflowCount={99} size="small">
        <Button type="text" aria-label={count > 0 ? `Notifications (${count} unread)` : 'Notifications'}>
          <span aria-hidden>&#128276;</span>
        </Button>
      </Badge>
    </Popover>
  );
}
