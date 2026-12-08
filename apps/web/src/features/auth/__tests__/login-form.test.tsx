/** @jest-environment jsdom */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { authClientMock, authError } from '@/test/auth-client-mock';
import { router } from '@/test/next-navigation';
import { jsonResponse, mockFetch, renderWithProviders } from '@/test/render';

import { LoginForm } from '../login-form';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const org = { id: 'o1', name: 'Acme', slug: 'acme', logoUrl: null, status: 'active', membershipId: 'm1', roles: [] };

async function fillAndSubmit(email: string, password: string) {
  const user = userEvent.setup({ delay: null });
  await user.type(screen.getByLabelText('Email'), email);
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  return user;
}

describe('LoginForm', () => {
  beforeEach(() => window.localStorage.clear());

  it('links to sign-up, carrying an invitation ?next= only', () => {
    const { unmount } = renderWithProviders(<LoginForm next="/invitations/t1" />);
    expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
      'href',
      '/register?next=%2Finvitations%2Ft1',
    );
    unmount();
    renderWithProviders(<LoginForm next="/select-organization" />);
    expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute('href', '/register');
  });

  it('validates with the shared schema before calling the API', async () => {
    renderWithProviders(<LoginForm />);
    await fillAndSubmit('not-an-email', 'x');
    expect(await screen.findByText('Email must be a valid email address')).toBeInTheDocument();
    expect(authClientMock.signIn.email).not.toHaveBeenCalled();
  });

  it('signs in and opens the last workspace when still a member', async () => {
    window.localStorage.setItem('nexuscore.lastOrganizationSlug', 'acme');
    mockFetch({ 'GET /api/v1/me/organizations': () => jsonResponse(200, { data: [org] }) });
    renderWithProviders(<LoginForm />);
    await fillAndSubmit('ada@example.test', 'correct-horse-battery');
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/o/acme'));
    expect(authClientMock.signIn.email).toHaveBeenCalledWith({
      email: 'ada@example.test',
      password: 'correct-horse-battery',
    });
  });

  it('honours a safe ?next= target and falls back to the picker otherwise', async () => {
    mockFetch({ 'GET /api/v1/me/organizations': () => jsonResponse(200, { data: [] }) });
    const { unmount } = renderWithProviders(<LoginForm next="/o/acme/settings" />);
    await fillAndSubmit('ada@example.test', 'correct-horse-battery');
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/o/acme/settings'));
    unmount();
    router.replace.mockClear();
    renderWithProviders(<LoginForm next="https://evil.example" />);
    await fillAndSubmit('ada@example.test', 'correct-horse-battery');
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/select-organization'));
  });

  it('shows invalid credentials as an alert', async () => {
    authClientMock.signIn.email.mockResolvedValueOnce(authError(401, 'INVALID_EMAIL_OR_PASSWORD'));
    renderWithProviders(<LoginForm />);
    await fillAndSubmit('ada@example.test', 'wrong-password');
    expect(await screen.findByRole('alert')).toHaveTextContent('The email or password is incorrect.');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('offers to resend the verification email for unverified accounts', async () => {
    authClientMock.signIn.email.mockResolvedValueOnce(authError(403, 'EMAIL_NOT_VERIFIED'));
    renderWithProviders(<LoginForm />);
    const user = await fillAndSubmit('ada@example.test', 'correct-horse-battery');
    expect(await screen.findByText(/verify your email address/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resend verification email' }));
    await waitFor(() =>
      expect(authClientMock.sendVerificationEmail).toHaveBeenCalledWith({
        email: 'ada@example.test',
        callbackURL: '/verify-email?status=verified',
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(/new verification link/);
  });

  it('reports rate limiting', async () => {
    authClientMock.signIn.email.mockResolvedValueOnce(authError(429));
    renderWithProviders(<LoginForm />);
    await fillAndSubmit('ada@example.test', 'correct-horse-battery');
    expect(await screen.findByRole('alert')).toHaveTextContent(/Too many attempts/);
  });
});
