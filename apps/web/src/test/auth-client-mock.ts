/** `@/lib/auth-client` mock: every Better Auth call is a jest.fn returning `{ data, error }`. */
type Result = { data: unknown; error: { status: number; statusText?: string; code?: string; message?: string } | null };
const ok = (data: unknown = {}): Result => ({ data, error: null });

export const authClientMock = {
  signUp: { email: jest.fn(async (): Promise<Result> => ok({ token: null })) },
  signIn: { email: jest.fn(async (): Promise<Result> => ok({ token: 't' })) },
  signOut: jest.fn(async (): Promise<Result> => ok({ success: true })),
  sendVerificationEmail: jest.fn(async (): Promise<Result> => ok({ status: true })),
  requestPasswordReset: jest.fn(async (): Promise<Result> => ok({ status: true })),
  listSessions: jest.fn(async (): Promise<Result> => ok([])),
  revokeSession: jest.fn(async (): Promise<Result> => ok({ status: true })),
  resetPassword: jest.fn(async (): Promise<Result> => ok({ status: true })),
  twoFactor: {
    enable: jest.fn(async (): Promise<Result> =>
      ok({
        totpURI: 'otpauth://totp/NexusCore:ada%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=NexusCore',
        backupCodes: ['aaaaa-11111', 'bbbbb-22222'],
      }),
    ),
    verifyTotp: jest.fn(async (): Promise<Result> => ok({ token: 't' })),
    verifyBackupCode: jest.fn(async (): Promise<Result> => ok({ token: 't' })),
    disable: jest.fn(async (): Promise<Result> => ok({ status: true })),
    generateBackupCodes: jest.fn(async (): Promise<Result> =>
      ok({ status: true, backupCodes: ['ccccc-33333', 'ddddd-44444'] }),
    ),
  },
};

export const authError = (status: number, code?: string, message = 'error'): Result => ({
  data: null,
  error: { status, statusText: 'Error', ...(code ? { code } : {}), message },
});

export const authClientModule = { authClient: authClientMock };
