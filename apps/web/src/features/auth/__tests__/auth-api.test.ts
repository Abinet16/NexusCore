import { authClientMock, authError } from '@/test/auth-client-mock';

import { AuthRequestError } from '../../../lib/error-messages';
import { authApi, RESET_PASSWORD_REDIRECT_PATH, VERIFY_EMAIL_CALLBACK_PATH } from '../auth-api';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);

describe('authApi (Better Auth client wrapper)', () => {
  it('signs up with the verification landing page as callbackURL', async () => {
    await authApi.signUp({ name: 'Ada', email: 'ada@example.test', password: 'correct-horse-battery' });
    expect(authClientMock.signUp.email).toHaveBeenCalledWith({
      name: 'Ada',
      email: 'ada@example.test',
      password: 'correct-horse-battery',
      callbackURL: VERIFY_EMAIL_CALLBACK_PATH,
    });
    expect(VERIFY_EMAIL_CALLBACK_PATH.startsWith('/')).toBe(true);
  });

  it('uses relative redirect targets for verification and reset emails', async () => {
    await authApi.resendVerification('ada@example.test');
    expect(authClientMock.sendVerificationEmail).toHaveBeenCalledWith({
      email: 'ada@example.test',
      callbackURL: VERIFY_EMAIL_CALLBACK_PATH,
    });
    await authApi.requestPasswordReset('ada@example.test');
    expect(authClientMock.requestPasswordReset).toHaveBeenCalledWith({
      email: 'ada@example.test',
      redirectTo: RESET_PASSWORD_REDIRECT_PATH,
    });
    await authApi.resetPassword('tok', 'new-password-123');
    expect(authClientMock.resetPassword).toHaveBeenCalledWith({ token: 'tok', newPassword: 'new-password-123' });
  });

  it('carries a safe ?next= through the verification callback (and drops unsafe ones)', async () => {
    await authApi.signUp(
      { name: 'Ada', email: 'ada@example.test', password: 'correct-horse-battery' },
      '/invitations/t1',
    );
    expect(authClientMock.signUp.email).toHaveBeenLastCalledWith(
      expect.objectContaining({ callbackURL: '/verify-email?status=verified&next=%2Finvitations%2Ft1' }),
    );
    await authApi.resendVerification('ada@example.test', '//evil.example');
    expect(authClientMock.sendVerificationEmail).toHaveBeenLastCalledWith({
      email: 'ada@example.test',
      callbackURL: VERIFY_EMAIL_CALLBACK_PATH,
    });
  });

  it('throws AuthRequestError with the Better Auth code', async () => {
    authClientMock.signIn.email.mockResolvedValueOnce(authError(403, 'EMAIL_NOT_VERIFIED', 'Email not verified'));
    const error = await authApi.signIn({ email: 'a@b.co', password: 'x' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthRequestError);
    expect(error).toMatchObject({ status: 403, code: 'EMAIL_NOT_VERIFIED' });
  });

  it('maps a network failure to status 0', async () => {
    authClientMock.signOut.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(authApi.signOut()).rejects.toMatchObject({ status: 0, code: null });
  });
});
