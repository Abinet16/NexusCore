/**
 * Credential form contracts for the Better Auth endpoints (docs/API-CONTRACTS.md §6.2, docs/SECURITY.md §3.1).
 * Better Auth owns the endpoints and their validation; these schemas mirror its configured rules
 * (core-api `emailAndPassword.minPasswordLength` / `maxPasswordLength`) so the web forms reject what the
 * server would reject, with the same limits in one place. Additive: no endpoint or payload change.
 */
import { z } from 'zod';

import { USER_NAME_MAX_LENGTH } from './users.js';

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;
export const EMAIL_MAX_LENGTH = 254;

export const emailSchema = z
  .string()
  .trim()
  .min(1, 'is required')
  .max(EMAIL_MAX_LENGTH, `must be at most ${EMAIL_MAX_LENGTH} characters`)
  .pipe(z.email('must be a valid email address'));

/** New passwords (sign-up, reset, change). */
export const newPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH, `must be at most ${PASSWORD_MAX_LENGTH} characters`);

export const userNameSchema = z
  .string()
  .trim()
  .min(1, 'is required')
  .max(USER_NAME_MAX_LENGTH, `must be at most ${USER_NAME_MAX_LENGTH} characters`);

/** POST /api/auth/sign-up/email (callbackURL is added by the client). */
export const signUpFormSchema = z.object({
  name: userNameSchema,
  email: emailSchema,
  password: newPasswordSchema,
});
export type SignUpForm = z.infer<typeof signUpFormSchema>;

/** POST /api/auth/sign-in/email — existing passwords are not re-checked against the policy. */
export const signInFormSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'is required').max(PASSWORD_MAX_LENGTH),
});
export type SignInForm = z.infer<typeof signInFormSchema>;

/** POST /api/auth/request-password-reset and POST /api/auth/send-verification-email. */
export const emailOnlyFormSchema = z.object({ email: emailSchema });
export type EmailOnlyForm = z.infer<typeof emailOnlyFormSchema>;

/** POST /api/auth/reset-password (token comes from the reset link). */
export const resetPasswordFormSchema = z.object({ newPassword: newPasswordSchema });
export type ResetPasswordForm = z.infer<typeof resetPasswordFormSchema>;

/**
 * Error codes returned by `/api/auth/*` (Better Auth `{ code, message }` format) that the UI handles
 * explicitly; `ACCOUNT_DISABLED` is NexusCore's session-create hook.
 */
export const AUTH_ERROR_CODES = {
  INVALID_EMAIL_OR_PASSWORD: 'INVALID_EMAIL_OR_PASSWORD',
  EMAIL_NOT_VERIFIED: 'EMAIL_NOT_VERIFIED',
  ACCOUNT_DISABLED: 'ACCOUNT_DISABLED',
  USER_ALREADY_EXISTS: 'USER_ALREADY_EXISTS',
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL',
  PASSWORD_TOO_SHORT: 'PASSWORD_TOO_SHORT',
  PASSWORD_TOO_LONG: 'PASSWORD_TOO_LONG',
  INVALID_EMAIL: 'INVALID_EMAIL',
  INVALID_TOKEN: 'INVALID_TOKEN',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  USER_NOT_FOUND: 'USER_NOT_FOUND',
  /** Breached-password check (P11-4): the chosen password appears in known data breaches. */
  PASSWORD_COMPROMISED: 'PASSWORD_COMPROMISED',
  /** Two-factor (Better Auth `twoFactor` plugin + NexusCore hooks, P11-4). */
  INVALID_CODE: 'INVALID_CODE',
  INVALID_BACKUP_CODE: 'INVALID_BACKUP_CODE',
  INVALID_TWO_FACTOR_COOKIE: 'INVALID_TWO_FACTOR_COOKIE',
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE',
  TWO_FACTOR_CODE_REQUIRED: 'TWO_FACTOR_CODE_REQUIRED',
  TOTP_ALREADY_ENABLED: 'TOTP_ALREADY_ENABLED',
} as const;
export type AuthErrorCode = (typeof AUTH_ERROR_CODES)[keyof typeof AUTH_ERROR_CODES];
