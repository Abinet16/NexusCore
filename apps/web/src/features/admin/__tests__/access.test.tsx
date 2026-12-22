/** @jest-environment jsdom */
import { screen } from '@testing-library/react';

import { jsonResponse, mockFetch, renderWithProviders } from '@/test/render';
import { apiError } from '@/test/workspace';

import { RequirePlatformRole, usePlatformAccess } from '../access';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const me = (platformRole: string, twoFactorEnabled = true) =>
  jsonResponse(200, {
    data: {
      user: { id: 'u1', name: 'Pat', email: 'pat@example.test', image: null },
      platformRole,
      emailVerified: true,
      twoFactorEnabled,
    },
  });

function Probe() {
  const { role, canManage } = usePlatformAccess();
  return <p>{`secret admin content (${role}, manage=${String(canManage)})`}</p>;
}

describe('RequirePlatformRole', () => {
  it('blocks ordinary users and never mounts the admin content', async () => {
    mockFetch({ 'GET /api/v1/me': () => me('user') });
    renderWithProviders(
      <RequirePlatformRole>
        <Probe />
      </RequirePlatformRole>,
    );
    expect(await screen.findByText('No access')).toBeInTheDocument();
    expect(screen.queryByText(/secret admin content/)).not.toBeInTheDocument();
  });

  it('lets platform support in without management rights', async () => {
    mockFetch({ 'GET /api/v1/me': () => me('platform_support') });
    renderWithProviders(
      <RequirePlatformRole>
        <Probe />
      </RequirePlatformRole>,
    );
    expect(await screen.findByText('secret admin content (platform_support, manage=false)')).toBeInTheDocument();
  });

  it('lets platform admins manage', async () => {
    mockFetch({ 'GET /api/v1/me': () => me('platform_admin') });
    renderWithProviders(
      <RequirePlatformRole>
        <Probe />
      </RequirePlatformRole>,
    );
    expect(await screen.findByText('secret admin content (platform_admin, manage=true)')).toBeInTheDocument();
  });

  it('shows the 2FA enrollment prompt instead of the admin pages until platform staff have 2FA', async () => {
    mockFetch({ 'GET /api/v1/me': () => me('platform_admin', false) });
    renderWithProviders(
      <RequirePlatformRole>
        <Probe />
      </RequirePlatformRole>,
    );
    expect(await screen.findByText('Two-factor authentication required')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set up authenticator app' })).toBeInTheDocument();
    expect(screen.queryByText(/secret admin content/)).not.toBeInTheDocument();
  });

  it('shows an error with retry when /me fails', async () => {
    mockFetch({ 'GET /api/v1/me': () => jsonResponse(500, apiError('INTERNAL_ERROR')) });
    renderWithProviders(
      <RequirePlatformRole>
        <Probe />
      </RequirePlatformRole>,
    );
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText(/secret admin content/)).not.toBeInTheDocument();
  });
});
