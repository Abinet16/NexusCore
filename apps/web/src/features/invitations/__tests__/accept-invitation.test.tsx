/** @jest-environment jsdom */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { authClientMock } from '@/test/auth-client-mock';
import { router } from '@/test/next-navigation';
import { jsonResponse, mockFetch, renderWithProviders } from '@/test/render';
import { apiError } from '@/test/workspace';

import { AcceptInvitation } from '../accept-invitation';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const TOKEN = 'tok_abcdefghijklmnopqrstuvwxyz0123456789';
const preview = {
  organization: { name: 'Acme', logoUrl: null },
  inviterName: 'Olivia Owner',
  email: 'b***@example.test',
  expiresAt: '2030-01-01T00:00:00.000Z',
};
const me = {
  user: { id: 'u2', name: 'Bob Builder', email: 'bob@example.test', image: null },
  platformRole: 'user',
  emailVerified: true,
};
const routes = {
  [`GET /api/v1/public/invitations/${TOKEN}`]: () => jsonResponse(200, { data: preview }),
  'GET /api/v1/me': () => jsonResponse(200, { data: me }),
};

describe('AcceptInvitation', () => {
  beforeEach(() => jest.clearAllMocks());

  it('anonymous: shows the preview and sign-in / sign-up links that return here', async () => {
    mockFetch({ ...routes, 'GET /api/v1/me': () => jsonResponse(401, apiError('UNAUTHENTICATED')) });
    renderWithProviders(<AcceptInvitation token={TOKEN} />);
    expect(await screen.findByText('Join Acme')).toBeInTheDocument();
    expect(screen.getByText('b***@example.test')).toBeInTheDocument();
    expect(screen.getByText(/Olivia Owner invited you/)).toBeInTheDocument();
    const next = encodeURIComponent(`/invitations/${TOKEN}`);
    expect(await screen.findByRole('link', { name: 'Sign in to accept' })).toHaveAttribute(
      'href',
      `/login?next=${next}`,
    );
    expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute('href', `/register?next=${next}`);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('signed in: accepts and opens the new workspace', async () => {
    const { calls } = mockFetch({
      ...routes,
      'POST /api/v1/invitations/accept': () =>
        jsonResponse(200, {
          data: {
            organization: { id: 'o1', name: 'Acme', slug: 'acme', logoUrl: null, status: 'active' },
            membershipId: 'm2',
          },
        }),
      'GET /api/v1/me/organizations': () => jsonResponse(200, { data: [] }),
    });
    const user = userEvent.setup({ delay: null });
    renderWithProviders(<AcceptInvitation token={TOKEN} />);
    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/o/acme'));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ token: TOKEN });
    expect(window.localStorage.getItem('nexuscore.lastOrganizationSlug')).toBe('acme');
  });

  it('email mismatch: explains and offers to switch account (back to this invitation)', async () => {
    mockFetch({
      ...routes,
      'POST /api/v1/invitations/accept': () =>
        jsonResponse(403, apiError('PERMISSION_DENIED', { rule: 'invitation_email_mismatch' })),
    });
    const user = userEvent.setup({ delay: null });
    renderWithProviders(<AcceptInvitation token={TOKEN} />);
    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }));
    expect(await screen.findByText('This invitation was sent to a different email address')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Switch account' }));
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(`/login?next=${encodeURIComponent(`/invitations/${TOKEN}`)}`),
    );
    expect(authClientMock.signOut).toHaveBeenCalled();
  });

  it('declines', async () => {
    mockFetch({ ...routes, 'POST /api/v1/invitations/decline': () => jsonResponse(204, undefined) });
    const user = userEvent.setup({ delay: null });
    renderWithProviders(<AcceptInvitation token={TOKEN} />);
    await user.click(await screen.findByRole('button', { name: 'Decline' }));
    expect(await screen.findByText('Invitation declined')).toBeInTheDocument();
  });

  it('expired / revoked / used: 410 from the preview', async () => {
    mockFetch({
      ...routes,
      [`GET /api/v1/public/invitations/${TOKEN}`]: () => jsonResponse(410, apiError('INVITATION_EXPIRED')),
    });
    renderWithProviders(<AcceptInvitation token={TOKEN} />);
    expect(await screen.findByText('This invitation is no longer valid')).toBeInTheDocument();
  });
});
