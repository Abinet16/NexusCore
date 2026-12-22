/**
 * User-facing messages for contract error codes (API-CONTRACTS §3 for `/api/v1`, §6.2 for Better Auth).
 * Messages never echo server internals; unknown codes fall back to a generic message with the request id.
 */
import { AUTH_ERROR_CODES, type ErrorCode, RBAC_RULES } from '@nexuscore/contracts';

import { ApiError, type ClientErrorCode } from './api-client';

/** Error from a Better Auth endpoint (`{ code, message }` body, not the `/api/v1` envelope). */
export class AuthRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = 'AuthRequestError';
  }
}

const AUTH_MESSAGES: Record<string, string> = {
  [AUTH_ERROR_CODES.INVALID_EMAIL_OR_PASSWORD]: 'The email or password is incorrect.',
  [AUTH_ERROR_CODES.EMAIL_NOT_VERIFIED]: 'Please verify your email address before signing in.',
  [AUTH_ERROR_CODES.ACCOUNT_DISABLED]:
    'This account has been disabled. Contact support if you think this is a mistake.',
  [AUTH_ERROR_CODES.USER_ALREADY_EXISTS]: 'An account with this email already exists.',
  [AUTH_ERROR_CODES.USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL]: 'An account with this email already exists.',
  [AUTH_ERROR_CODES.PASSWORD_TOO_SHORT]: 'The password is too short.',
  [AUTH_ERROR_CODES.PASSWORD_TOO_LONG]: 'The password is too long.',
  [AUTH_ERROR_CODES.INVALID_EMAIL]: 'Enter a valid email address.',
  [AUTH_ERROR_CODES.INVALID_TOKEN]: 'This link is invalid or has already been used.',
  [AUTH_ERROR_CODES.TOKEN_EXPIRED]: 'This link has expired.',
  [AUTH_ERROR_CODES.USER_NOT_FOUND]: 'This link is invalid or has already been used.',
  [AUTH_ERROR_CODES.PASSWORD_COMPROMISED]:
    'This password appears in known data breaches. Please choose a different password.',
  [AUTH_ERROR_CODES.INVALID_CODE]: 'That code is not correct. Check your authenticator app and try again.',
  [AUTH_ERROR_CODES.INVALID_BACKUP_CODE]: 'That backup code is not valid or was already used.',
  [AUTH_ERROR_CODES.INVALID_TWO_FACTOR_COOKIE]: 'Your sign-in attempt expired. Please sign in again.',
  [AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE]: 'Too many incorrect codes. Please sign in again.',
  [AUTH_ERROR_CODES.TWO_FACTOR_CODE_REQUIRED]: 'Enter a current authentication code or a backup code.',
  [AUTH_ERROR_CODES.TOTP_ALREADY_ENABLED]: 'Two-factor authentication is already enabled.',
  INVALID_PASSWORD: 'The password is incorrect.',
};

const API_MESSAGES: Partial<Record<ClientErrorCode, string>> = {
  UNAUTHENTICATED: 'Your session has ended. Please sign in again.',
  PERMISSION_DENIED: 'You do not have permission to perform this action.',
  NOT_A_MEMBER: 'You are not a member of this organization.',
  ORGANIZATION_NOT_FOUND: 'This organization does not exist or you no longer have access to it.',
  ORGANIZATION_SUSPENDED: 'This organization has been suspended.',
  EMAIL_NOT_VERIFIED: 'Please verify your email address first.',
  TWO_FACTOR_REQUIRED: 'Two-factor authentication is required. Enable it on your account to continue.',
  CONFLICT: 'This value is already taken.',
  NOT_FOUND: 'This item no longer exists. Refresh the page and try again.',
  INVITATION_EXPIRED: 'This invitation is no longer valid. Ask for a new invitation.',
  INVALID_STATE_TRANSITION: 'This action is no longer possible because the item has changed. Refresh and try again.',
  BUSINESS_RULE_VIOLATION: 'This action is not allowed.',
  PRIVILEGE_ESCALATION: 'You cannot grant access that you do not have yourself.',
  LIMIT_EXCEEDED: 'Your plan limit has been reached. Upgrade your plan to continue.',
  ENTITLEMENT_REQUIRED: 'Your current plan does not include this feature.',
  VALIDATION_FAILED: 'Please correct the highlighted fields.',
  RATE_LIMITED: 'Too many attempts. Please wait a moment and try again.',
  DEPENDENCY_UNAVAILABLE: 'A required service is temporarily unavailable. Please try again shortly.',
  NETWORK_ERROR: 'The server could not be reached. Check your connection and try again.',
  INTERNAL_ERROR: 'Something went wrong on our side. Please try again.',
};

/** `error.meta.rule` of 403 / 409 / 422 RBAC answers (AUTHORIZATION §6, `RBAC_RULES`). */
const RULE_MESSAGES: Record<string, string> = {
  [RBAC_RULES.LAST_OWNER]: 'An organization must keep at least one active owner. Make someone else an owner first.',
  [RBAC_RULES.OWNER_ONLY]: 'Only an owner can do this.',
  [RBAC_RULES.SELF_MODIFICATION]: 'You cannot change your own access. Ask another administrator.',
  [RBAC_RULES.OWNER_OVERRIDE]: 'Owners always have full access and cannot receive permission overrides.',
  [RBAC_RULES.SYSTEM_ROLE_IMMUTABLE]: 'System roles cannot be changed.',
  [RBAC_RULES.UNKNOWN_PERMISSION]: 'One of the selected permissions does not exist in this organization.',
  [RBAC_RULES.UNKNOWN_ROLE]: 'One of the selected roles no longer exists.',
  [RBAC_RULES.INVALID_SCOPE]: 'This scope cannot be used for the selected role or permission.',
  [RBAC_RULES.INVITATION_EMAIL_MISMATCH]:
    'This invitation was sent to a different email address. Sign in with the invited address to accept it.',
  [RBAC_RULES.ALREADY_MEMBER]: 'This person is already a member of the organization.',
};

const GENERIC = 'Something went wrong. Please try again.';

/** Per-call wording for codes whose generic message does not fit the action (e.g. CONFLICT). */
export type ErrorMessageOverrides = Partial<Record<ClientErrorCode, string>>;

/** Message for any error thrown by the API client, the auth wrapper or the network. */
export function errorMessage(error: unknown, overrides: ErrorMessageOverrides = {}): string {
  if (error instanceof AuthRequestError) {
    if (error.status === 429) return API_MESSAGES.RATE_LIMITED!;
    if (error.code && AUTH_MESSAGES[error.code]) return AUTH_MESSAGES[error.code]!;
    if (error.status === 0) return API_MESSAGES.NETWORK_ERROR!;
    if (error.status >= 500) return API_MESSAGES.INTERNAL_ERROR!;
    return GENERIC;
  }
  if (error instanceof ApiError) {
    const rule = typeof error.meta.rule === 'string' ? RULE_MESSAGES[error.meta.rule] : undefined;
    if (rule) return rule;
    if (error.code === 'PRIVILEGE_ESCALATION' && typeof error.meta.permission === 'string' && !overrides[error.code]) {
      return `You cannot grant “${error.meta.permission}” because you do not hold it yourself.`;
    }
    const known = overrides[error.code] ?? API_MESSAGES[error.code];
    const base = known ?? GENERIC;
    return error.status >= 500 && error.requestId ? `${base} (reference ${error.requestId})` : base;
  }
  return GENERIC;
}

export const isApiErrorCode = (error: unknown, code: ErrorCode): boolean =>
  error instanceof ApiError && error.code === code;

/** `error.meta.rule` of an API error (RBAC_RULES), if any. */
export const apiErrorRule = (error: unknown): string | null =>
  error instanceof ApiError && typeof error.meta.rule === 'string' ? error.meta.rule : null;

export const isAuthErrorCode = (error: unknown, code: string): boolean =>
  error instanceof AuthRequestError && error.code === code;

/** `VALIDATION_FAILED` details → Ant Design `form.setFields` entries (only for fields the form has). */
export function fieldErrorsFrom<F extends string>(
  error: unknown,
  fields: readonly F[],
): { name: F; errors: string[] }[] {
  if (!(error instanceof ApiError) || error.code !== 'VALIDATION_FAILED') return [];
  const byField = new Map<F, string[]>();
  const isField = (value: string | undefined): value is F => !!value && (fields as readonly string[]).includes(value);
  for (const detail of error.details) {
    const name = detail.field?.split('.')[0];
    if (!isField(name)) continue;
    byField.set(name, [...(byField.get(name) ?? []), detail.message]);
  }
  return [...byField].map(([name, errors]) => ({ name, errors }));
}
