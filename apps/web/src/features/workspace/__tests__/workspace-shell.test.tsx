/** @jest-environment jsdom */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { authClientMock } from '@/test/auth-client-mock';
import { navigation, router } from '@/test/next-navigation';
import { jsonResponse, mockFetch, renderWithProviders } from '@/test/render';
import { apiError, organizationContext } from '@/test/workspace';

import { OrganizationOverview } from '../organization-overview';
import { WorkspaceShell } from '../workspace-shell';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const acme = {
  id: 'o1',
  name: 'Acme',
  slug: 'acme',
  logoUrl: null,
  status: 'active',
  membershipId: 'm1',
  roles: [{ id: 'r1', key: 'owner', name: 'Owner', isSystem: true }],
};
const me = {
  user: { id: 'u1', name: 'Ada Lovelace', email: 'ada@example.test', image: null },
  platformRole: 'user',
  emailVerified: true,
};

const ownerContext = {
  ...organizationContext(['organization.read', 'members.read', 'roles.read']),
  organization: { id: 'o1', name: 'Acme', slug: 'acme', logoUrl: null, status: 'active' },
};

const routes: Record<string, () => Response> = {
  'GET /api/v1/me/organizations': () => jsonResponse(200, { data: [acme] }),
  'GET /api/v1/orgs/o1/context': () => jsonResponse(200, { data: ownerContext }),
  'GET /api/v1/me': () => jsonResponse(200, { data: me }),
  'GET /api/v1/orgs/o1': () =>
    jsonResponse(200, {
      data: { ...acme, createdAt: '2026-12-08T10:00:00.000Z', updatedAt: '2026-12-08T10:00:00.000Z' },
    }),
};

describe('WorkspaceShell', () => {
  beforeEach(() => {
    window.localStorage.clear();
    navigation.pathname = '/o/acme';
  });

  it('resolves the slug, shows org info and remembers the workspace', async () => {
    mockFetch(routes);
    renderWithProviders(
      <WorkspaceShell orgSlug="acme">
        <OrganizationOverview />
      </WorkspaceShell>,
    );
    expect(await screen.findByTestId('current-organization')).toHaveTextContent('Acme');
    expect(await screen.findByTestId('organization-status')).toHaveTextContent('active');
    expect(screen.getByText('Owner')).toBeInTheDocument();
    expect(window.localStorage.getItem('nexuscore.lastOrganizationSlug')).toBe('acme');
  });

  it('shows the 2FA enrollment prompt when the organization requires 2FA (403 TWO_FACTOR_REQUIRED)', async () => {
    mockFetch({
      ...routes,
      'GET /api/v1/orgs/o1/context': () => jsonResponse(403, apiError('TWO_FACTOR_REQUIRED')),
      'GET /api/v1/me': () => jsonResponse(200, { data: { ...me, twoFactorEnabled: false } }),
    });
    renderWithProviders(
      <WorkspaceShell orgSlug="acme">
        <OrganizationOverview />
      </WorkspaceShell>,
    );
    expect(await screen.findByText('Two-factor authentication required')).toBeInTheDocument();
    expect(screen.getByText(/This organization requires two-factor authentication/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Set up authenticator app' })).toBeInTheDocument();
    expect(screen.queryByTestId('current-organization')).not.toBeInTheDocument();
  });

  it('bootstraps from /context and gates the sider navigation by effective permissions', async () => {
    mockFetch(routes);
    renderWithProviders(
      <WorkspaceShell orgSlug="acme">
        <OrganizationOverview />
      </WorkspaceShell>,
    );
    const nav = await screen.findByRole('navigation', { name: 'Workspace' });
    expect(nav).toHaveTextContent('Overview');
    expect(screen.getByRole('link', { name: 'Members' })).toHaveAttribute('href', '/o/acme/members');
    expect(screen.getByRole('link', { name: 'Invitations' })).toHaveAttribute('href', '/o/acme/invitations');
    expect(screen.getByRole('link', { name: 'Roles & permissions' })).toHaveAttribute('href', '/o/acme/roles');
    expect(await screen.findByTestId('permission-count')).toHaveTextContent('3 permissions');
  });

  it('hides entries the member lacks and skips the organization profile without organization.read', async () => {
    const { calls } = mockFetch({
      ...routes,
      'GET /api/v1/orgs/o1/context': () =>
        jsonResponse(200, { data: { ...ownerContext, permissions: ['members.read'] } }),
    });
    renderWithProviders(
      <WorkspaceShell orgSlug="acme">
        <OrganizationOverview />
      </WorkspaceShell>,
    );
    expect(await screen.findByRole('link', { name: 'Members' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Roles & permissions' })).toBeNull();
    expect(await screen.findByTestId('organization-status')).toHaveTextContent('active');
    expect(calls.some((c) => c.url.endsWith('/api/v1/orgs/o1'))).toBe(false);
  });

  it('treats a lost membership (403 NOT_A_MEMBER from /context) like an unknown organization', async () => {
    mockFetch({
      ...routes,
      'GET /api/v1/orgs/o1/context': () => jsonResponse(403, apiError('NOT_A_MEMBER')),
    });
    renderWithProviders(<WorkspaceShell orgSlug="acme">content</WorkspaceShell>);
    expect(await screen.findByText('Organization not found')).toBeInTheDocument();
    expect(screen.queryByText('content')).toBeNull();
  });

  it('shows "not found" for a slug outside the caller memberships', async () => {
    mockFetch(routes);
    renderWithProviders(
      <WorkspaceShell orgSlug="other">
        <OrganizationOverview />
      </WorkspaceShell>,
    );
    expect(await screen.findByText('Organization not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Choose an organization' })).toHaveAttribute(
      'href',
      '/select-organization',
    );
  });

  it('redirects to login when the session is gone', async () => {
    mockFetch({
      'GET /api/v1/me/organizations': () =>
        jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'x', requestId: 'r' } }),
    });
    renderWithProviders(<WorkspaceShell orgSlug="acme">content</WorkspaceShell>);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/login?next=%2Fo%2Facme'));
  });

  it('signs out from the user menu and clears cached data', async () => {
    mockFetch(routes);
    const user = userEvent.setup({ delay: null });
    const { queryClient } = renderWithProviders(
      <WorkspaceShell orgSlug="acme">
        <OrganizationOverview />
      </WorkspaceShell>,
    );
    await user.click(await screen.findByRole('button', { name: 'Account menu' }));
    await user.click(await screen.findByText('Sign out'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/login'));
    expect(authClientMock.signOut).toHaveBeenCalled();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  });
});
