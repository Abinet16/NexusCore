/**
 * Thin wrapper over the Better Auth client (API-CONTRACTS §6.2): normalises `{ data, error }` results into
 * thrown {@link AuthRequestError}s (so TanStack mutations and forms handle them uniformly) and fixes the
 * redirect targets used in verification / reset emails. Only relative paths are sent — Better Auth's
 * origin check accepts them and the links land on the web origin (`BETTER_AUTH_URL`).
 */
import type { SignInForm, SignUpForm } from '@nexuscore/contracts';

import { authClient } from '@/lib/auth-client';
import { AuthRequestError } from '@/lib/error-messages';
import { safeNextPath } from '@/lib/safe-redirect';

/** Landing page after the verification link (Better Auth appends `?error=…` on failure). */
export const VERIFY_EMAIL_CALLBACK_PATH = '/verify-email?status=verified';

/**
 * Verification callback carrying a safe `next` target (e.g. back to an invitation): the landing page
 * offers "Continue" to it. Unsafe targets are dropped (open-redirect protection).
 */
export function verifyEmailCallbackPath(next?: string | null): string {
  const safe = safeNextPath(next);
  return safe ? `${VERIFY_EMAIL_CALLBACK_PATH}&next=${encodeURIComponent(safe)}` : VERIFY_EMAIL_CALLBACK_PATH;
}
/** Reset-password page; Better Auth appends `?token=…` (valid) or `?error=INVALID_TOKEN`. */
export const RESET_PASSWORD_REDIRECT_PATH = '/reset-password';

interface AuthResult<T> {
  data: T | null;
  error: { status: number; statusText?: string; code?: string | undefined; message?: string | undefined } | null;
}

async function unwrap<T>(call: () => Promise<AuthResult<T>>): Promise<T | null> {
  let result: AuthResult<T>;
  try {
    result = await call();
  } catch {
    throw new AuthRequestError(0, null, 'The server could not be reached.');
  }
  if (result.error) {
    const { status, code, message, statusText } = result.error;
    throw new AuthRequestError(status, code ?? null, message ?? statusText ?? 'Request failed');
  }
  return result.data;
}

/** Sign-in answered with a second-factor challenge instead of a session. */
export const requiresTwoFactor = (result: unknown): boolean =>
  typeof result === 'object' &&
  result !== null &&
  (result as { twoFactorRedirect?: unknown }).twoFactorRedirect === true;

export const authApi = {
  signUp: (input: SignUpForm, next?: string | null) =>
    unwrap(() =>
      authClient.signUp.email({
        name: input.name,
        email: input.email,
        password: input.password,
        callbackURL: verifyEmailCallbackPath(next),
      }),
    ),
  signIn: (input: SignInForm) =>
    unwrap(() => authClient.signIn.email({ email: input.email, password: input.password })),
  signOut: () => unwrap(() => authClient.signOut()),
  // ---- two-factor (P11-4) -------------------------------------------------------------------------------
  /** Starts (or restarts) enrollment: `totpURI` + one-time `backupCodes`; 2FA stays off until a code verifies. */
  twoFactorEnable: (password: string) =>
    unwrap(() => authClient.twoFactor.enable({ password })) as Promise<{
      totpURI: string;
      backupCodes: string[];
    } | null>,
  /** Verifies a TOTP code: finishes enrollment (session) or the sign-in challenge (no session yet). */
  twoFactorVerifyTotp: (code: string) => unwrap(() => authClient.twoFactor.verifyTotp({ code })),
  twoFactorVerifyBackupCode: (code: string) => unwrap(() => authClient.twoFactor.verifyBackupCode({ code })),
  twoFactorDisable: (password: string, code: string) =>
    unwrap(() => authClient.twoFactor.disable({ password, code } as { password: string })),
  twoFactorRegenerateBackupCodes: (password: string) =>
    unwrap(() => authClient.twoFactor.generateBackupCodes({ password })) as Promise<{ backupCodes: string[] } | null>,
  resendVerification: (email: string, next?: string | null) =>
    unwrap(() => authClient.sendVerificationEmail({ email, callbackURL: verifyEmailCallbackPath(next) })),
  requestPasswordReset: (email: string) =>
    unwrap(() => authClient.requestPasswordReset({ email, redirectTo: RESET_PASSWORD_REDIRECT_PATH })),
  listSessions: () => unwrap(() => authClient.listSessions()),
  revokeSession: (token: string) => unwrap(() => authClient.revokeSession({ token })),
  resetPassword: (token: string, newPassword: string) => unwrap(() => authClient.resetPassword({ token, newPassword })),
};

export type AuthApi = typeof authApi;
