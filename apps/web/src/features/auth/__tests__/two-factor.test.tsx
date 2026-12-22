/** @jest-environment jsdom */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { authClientMock, authError } from '@/test/auth-client-mock';
import { router } from '@/test/next-navigation';
import { jsonResponse, mockFetch, renderWithProviders } from '@/test/render';

import { LoginForm } from '../login-form';
import { TwoFactorChallenge } from '../two-factor-challenge';
import { TwoFactorSetup } from '../two-factor-setup';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const me = (twoFactorEnabled: boolean) => ({
  data: {
    user: { id: 'u1', name: 'Ada', email: 'ada@example.test', image: null },
    platformRole: 'user',
    emailVerified: true,
    twoFactorEnabled,
  },
});

describe('TwoFactorChallenge', () => {
  it('verifies an authenticator code', async () => {
    const onVerified = jest.fn();
    renderWithProviders(<TwoFactorChallenge onVerified={onVerified} onCancel={jest.fn()} />);
    const user = userEvent.setup({ delay: null });
    await user.type(screen.getByLabelText('Authentication code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(onVerified).toHaveBeenCalled());
    expect(authClientMock.twoFactor.verifyTotp).toHaveBeenCalledWith({ code: '123456' });
  });

  it('switches to a backup code and shows server errors', async () => {
    authClientMock.twoFactor.verifyBackupCode.mockResolvedValueOnce(authError(401, 'INVALID_BACKUP_CODE'));
    renderWithProviders(<TwoFactorChallenge onVerified={jest.fn()} onCancel={jest.fn()} />);
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole('button', { name: 'Use a backup code' }));
    await user.type(screen.getByLabelText('Backup code'), 'aaaaa-11111');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That backup code is not valid or was already used.');
    expect(authClientMock.twoFactor.verifyBackupCode).toHaveBeenCalledWith({ code: 'aaaaa-11111' });
  });
});

describe('LoginForm second step', () => {
  it('shows the challenge when the account has 2FA and signs in after the code', async () => {
    authClientMock.signIn.email.mockResolvedValueOnce({ data: { twoFactorRedirect: true }, error: null });
    mockFetch({ 'GET /api/v1/me/organizations': () => jsonResponse(200, { data: [] }) });
    renderWithProviders(<LoginForm />);
    const user = userEvent.setup({ delay: null });
    await user.type(screen.getByLabelText('Email'), 'ada@example.test');
    await user.type(screen.getByLabelText('Password'), 'correct-horse-battery');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Two-factor authentication' })).toBeInTheDocument();
    expect(router.replace).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Authentication code'), '654321');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/select-organization'));
  });
});

describe('TwoFactorSetup', () => {
  it('enrolls: password → QR + manual key → verify → backup codes shown once', async () => {
    mockFetch({ 'GET /api/v1/me': () => jsonResponse(200, me(false)) });
    const onEnabled = jest.fn();
    renderWithProviders(<TwoFactorSetup onEnabled={onEnabled} />);
    const user = userEvent.setup({ delay: null });
    await user.type(await screen.findByLabelText('Current password'), 'correct-horse-battery');
    await user.click(screen.getByRole('button', { name: 'Set up authenticator app' }));
    expect(authClientMock.twoFactor.enable).toHaveBeenCalledWith({ password: 'correct-horse-battery' });
    expect(await screen.findByLabelText('Authenticator QR code')).toBeInTheDocument();
    expect(screen.getByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Backup codes' })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Authentication code'), '111111');
    await user.click(screen.getByRole('button', { name: 'Verify and enable' }));
    const codes = await screen.findByRole('list', { name: 'Backup codes' });
    expect(codes).toHaveTextContent('aaaaa-11111');
    await user.click(screen.getByRole('button', { name: 'I have saved my backup codes' }));
    expect(onEnabled).toHaveBeenCalled();
  });

  it('keeps 2FA off and shows the error for a wrong code', async () => {
    authClientMock.twoFactor.verifyTotp.mockResolvedValueOnce(authError(401, 'INVALID_CODE'));
    mockFetch({ 'GET /api/v1/me': () => jsonResponse(200, me(false)) });
    renderWithProviders(<TwoFactorSetup />);
    const user = userEvent.setup({ delay: null });
    await user.type(await screen.findByLabelText('Current password'), 'correct-horse-battery');
    await user.click(screen.getByRole('button', { name: 'Set up authenticator app' }));
    await user.type(await screen.findByLabelText('Authentication code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Verify and enable' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That code is not correct');
    expect(screen.queryByRole('list', { name: 'Backup codes' })).not.toBeInTheDocument();
  });

  it('manages an enabled account: disable needs password and code', async () => {
    mockFetch({ 'GET /api/v1/me': () => jsonResponse(200, me(true)) });
    renderWithProviders(<TwoFactorSetup />);
    const user = userEvent.setup({ delay: null });
    expect(await screen.findByText('Two-factor authentication is on')).toBeInTheDocument();
    const form = screen.getByRole('form', { name: 'Disable two-factor authentication' });
    await user.type(form.querySelector('input[type=password]')!, 'correct-horse-battery');
    await user.type(screen.getByLabelText('Authentication or backup code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Disable two-factor authentication' }));
    await waitFor(() =>
      expect(authClientMock.twoFactor.disable).toHaveBeenCalledWith({
        password: 'correct-horse-battery',
        code: '123456',
      }),
    );
  });
});
