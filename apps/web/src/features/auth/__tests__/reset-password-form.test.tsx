/** @jest-environment jsdom */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { authClientMock, authError } from '@/test/auth-client-mock';
import { renderWithProviders } from '@/test/render';

import { ForgotPasswordForm } from '../forgot-password-form';
import { ResetPasswordForm } from '../reset-password-form';
import { VerifyEmailStatus } from '../verify-email-status';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);

describe('password recovery', () => {
  it('confirms a reset request generically', async () => {
    const user = userEvent.setup({ delay: null });
    renderWithProviders(<ForgotPasswordForm />);
    await user.type(screen.getByLabelText('Email'), 'Ada@Example.test');
    await user.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(await screen.findByText(/If an account exists for this email/)).toBeInTheDocument();
    expect(authClientMock.requestPasswordReset).toHaveBeenCalledWith({
      email: 'ada@example.test',
      redirectTo: '/reset-password',
    });
  });

  it('shows the invalid-link state for ?error= or a missing token', () => {
    const { unmount } = renderWithProviders(<ResetPasswordForm error="INVALID_TOKEN" />);
    expect(screen.getByText('This reset link is invalid or has expired')).toBeInTheDocument();
    unmount();
    renderWithProviders(<ResetPasswordForm />);
    expect(screen.getByRole('link', { name: 'Request a new link' })).toHaveAttribute('href', '/forgot-password');
  });

  it('resets the password with the token from the link', async () => {
    const user = userEvent.setup({ delay: null });
    renderWithProviders(<ResetPasswordForm token="tok-1" />);
    await user.type(screen.getByLabelText('New password'), 'a-brand-new-password');
    await user.type(screen.getByLabelText('Confirm new password'), 'a-brand-new-password');
    await user.click(screen.getByRole('button', { name: 'Update password' }));
    expect(await screen.findByText('Password updated')).toBeInTheDocument();
    expect(authClientMock.resetPassword).toHaveBeenCalledWith({ token: 'tok-1', newPassword: 'a-brand-new-password' });
  });

  it('reports an expired token from the server', async () => {
    authClientMock.resetPassword.mockResolvedValueOnce(authError(400, 'INVALID_TOKEN'));
    const user = userEvent.setup({ delay: null });
    renderWithProviders(<ResetPasswordForm token="tok-1" />);
    await user.type(screen.getByLabelText('New password'), 'a-brand-new-password');
    await user.type(screen.getByLabelText('Confirm new password'), 'a-brand-new-password');
    await user.click(screen.getByRole('button', { name: 'Update password' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('This link is invalid or has already been used.'),
    );
  });
});

describe('VerifyEmailStatus', () => {
  it('renders the landing page after a successful verification', () => {
    renderWithProviders(<VerifyEmailStatus status="verified" />);
    expect(screen.getByText('Email verified')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Continue' })).toHaveAttribute('href', '/select-organization');
  });

  it('continues to a safe ?next= (e.g. back to an invitation) after verification', () => {
    renderWithProviders(<VerifyEmailStatus status="verified" next="/invitations/t1" />);
    expect(screen.getByRole('link', { name: 'Continue' })).toHaveAttribute('href', '/invitations/t1');
  });

  it('ignores an unsafe ?next=', () => {
    renderWithProviders(<VerifyEmailStatus status="verified" next="https://evil.example" />);
    expect(screen.getByRole('link', { name: 'Continue' })).toHaveAttribute('href', '/select-organization');
  });

  it('renders link errors with a resend form', async () => {
    renderWithProviders(<VerifyEmailStatus error="TOKEN_EXPIRED" />);
    expect(screen.getByText('This verification link has expired.')).toBeInTheDocument();
    const user = userEvent.setup({ delay: null });
    await user.type(screen.getByLabelText('Email'), 'ada@example.test');
    await user.click(screen.getByRole('button', { name: 'Resend verification email' }));
    expect(await screen.findByRole('status')).toBeInTheDocument();
  });

  it('renders "check your inbox" with a one-click resend for a known email', () => {
    renderWithProviders(<VerifyEmailStatus email="ada@example.test" />);
    expect(screen.getByText('Check your inbox')).toBeInTheDocument();
    expect(screen.getByText('ada@example.test')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resend verification email' })).toBeInTheDocument();
  });
});
