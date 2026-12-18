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
};

export const authError = (status: number, code?: string, message = 'error'): Result => ({
  data: null,
  error: { status, statusText: 'Error', ...(code ? { code } : {}), message },
});

export const authClientModule = { authClient: authClientMock };
