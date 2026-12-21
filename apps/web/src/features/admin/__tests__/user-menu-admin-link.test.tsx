/** @jest-environment jsdom */
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { router } from '@/test/next-navigation';
import { jsonResponse, mockFetch, renderWithProviders } from '@/test/render';

import { UserMenu } from '../../session/user-menu';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const me = (platformRole: string) =>
  jsonResponse(200, {
    data: {
      user: { id: 'u1', name: 'Pat Doe', email: 'pat@example.test', image: null },
      platformRole,
      emailVerified: true,
    },
  });

describe('UserMenu platform administration link', () => {
  it('is offered to platform staff and leads to /admin/organizations', async () => {
    mockFetch({ 'GET /api/v1/me': () => me('platform_support') });
    renderWithProviders(<UserMenu />);
    await screen.findByText('Pat Doe');
    await userEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    await userEvent.click(await screen.findByText('Platform administration'));
    expect(router.push).toHaveBeenCalledWith('/admin/organizations');
  });

  it('is not offered to ordinary users', async () => {
    mockFetch({ 'GET /api/v1/me': () => me('user') });
    renderWithProviders(<UserMenu />);
    await screen.findByText('Pat Doe');
    await userEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(await screen.findByText('All organizations')).toBeInTheDocument();
    expect(screen.queryByText('Platform administration')).not.toBeInTheDocument();
  });
});
