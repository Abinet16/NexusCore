/** @jest-environment jsdom */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { router } from '@/test/next-navigation';
import { jsonResponse, mockFetch, renderWithProviders } from '@/test/render';

import { NotificationBell, relativeActionUrl } from '../notification-bell';

jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const note = (id: string, actionUrl: string | null) => ({
  id,
  organizationId: null,
  type: 'billing.payment_failed',
  title: `Title ${id}`,
  body: 'Body',
  actionUrl,
  data: null,
  readAt: null,
  createdAt: '2026-12-01T10:00:00.000Z',
});

describe('NotificationBell', () => {
  it('shows the unread count and marks all read', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/me/notifications/unread-count': () => jsonResponse(200, { data: { count: 3 } }),
      'GET /api/v1/me/notifications': () => jsonResponse(200, { data: [note('n1', '/o/acme/billing')] }),
      'POST /api/v1/me/notifications/read-all': () =>
        ({ ok: true, status: 204, headers: { get: () => null } }) as unknown as Response,
      'POST /api/v1/me/notifications/n1/read': () =>
        ({ ok: true, status: 204, headers: { get: () => null } }) as unknown as Response,
    });
    renderWithProviders(<NotificationBell />);
    const bell = await screen.findByRole('button', { name: 'Notifications (3 unread)' });
    await userEvent.click(bell);
    await userEvent.click(await screen.findByRole('button', { name: 'Mark all read' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/read-all'))).toBe(true));
  });

  it('marks one read and follows a relative actionUrl', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/me/notifications/unread-count': () => jsonResponse(200, { data: { count: 1 } }),
      'GET /api/v1/me/notifications': () => jsonResponse(200, { data: [note('n1', '/o/acme/billing')] }),
      'POST /api/v1/me/notifications/n1/read': () =>
        ({ ok: true, status: 204, headers: { get: () => null } }) as unknown as Response,
    });
    renderWithProviders(<NotificationBell />);
    await userEvent.click(await screen.findByRole('button', { name: /Notifications/ }));
    await userEvent.click(await screen.findByText('Title n1'));
    expect(router.push).toHaveBeenCalledWith('/o/acme/billing');
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/n1/read'))).toBe(true));
  });

  it('only accepts relative action URLs', () => {
    expect(relativeActionUrl('/o/acme/billing')).toBe('/o/acme/billing');
    expect(relativeActionUrl('https://evil.test')).toBeNull();
    expect(relativeActionUrl('//evil.test')).toBeNull();
    expect(relativeActionUrl(null)).toBeNull();
  });
});
