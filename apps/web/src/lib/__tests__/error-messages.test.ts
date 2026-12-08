import { ApiError } from '../api-client';
import {
  apiErrorRule,
  AuthRequestError,
  errorMessage,
  fieldErrorsFrom,
  isApiErrorCode,
  isAuthErrorCode,
} from '../error-messages';

describe('error messages (contract codes → UI text)', () => {
  it('maps Better Auth codes', () => {
    expect(errorMessage(new AuthRequestError(401, 'INVALID_EMAIL_OR_PASSWORD', 'x'))).toBe(
      'The email or password is incorrect.',
    );
    expect(errorMessage(new AuthRequestError(403, 'EMAIL_NOT_VERIFIED', 'x'))).toMatch(/verify your email/);
    expect(errorMessage(new AuthRequestError(403, 'ACCOUNT_DISABLED', 'x'))).toMatch(/disabled/);
    expect(errorMessage(new AuthRequestError(429, null, 'Too many'))).toMatch(/Too many attempts/);
    expect(errorMessage(new AuthRequestError(0, null, 'offline'))).toMatch(/could not be reached/);
    expect(errorMessage(new AuthRequestError(400, 'SOMETHING_NEW', 'raw server text'))).toBe(
      'Something went wrong. Please try again.',
    );
  });

  it('maps /api/v1 envelope codes and adds the request id for server errors', () => {
    expect(errorMessage(new ApiError(409, 'CONFLICT', 'x'))).toBe('This value is already taken.');
    expect(errorMessage(new ApiError(403, 'EMAIL_NOT_VERIFIED', 'x'))).toMatch(/verify your email/);
    expect(errorMessage(new ApiError(500, 'INTERNAL_ERROR', 'x', 'req-1'))).toMatch(/reference req-1/);
    expect(errorMessage(new Error('boom'))).toBe('Something went wrong. Please try again.');
  });

  it('maps RBAC answers (meta.rule first, then the code) and accepts per-call wording', () => {
    expect(errorMessage(new ApiError(422, 'BUSINESS_RULE_VIOLATION', 'x', null, [], { rule: 'last_owner' }))).toMatch(
      /at least one active owner/,
    );
    expect(errorMessage(new ApiError(422, 'PRIVILEGE_ESCALATION', 'x', null, [], { rule: 'owner_only' }))).toBe(
      'Only an owner can do this.',
    );
    expect(
      errorMessage(new ApiError(422, 'BUSINESS_RULE_VIOLATION', 'x', null, [], { rule: 'self_modification' })),
    ).toMatch(/your own access/);
    expect(errorMessage(new ApiError(409, 'CONFLICT', 'x', null, [], { rule: 'system_role_immutable' }))).toBe(
      'System roles cannot be changed.',
    );
    expect(
      errorMessage(new ApiError(403, 'PERMISSION_DENIED', 'x', null, [], { rule: 'invitation_email_mismatch' })),
    ).toMatch(/different email address/);
    expect(
      errorMessage(new ApiError(422, 'PRIVILEGE_ESCALATION', 'x', null, [], { permission: 'billing.manage' })),
    ).toBe('You cannot grant “billing.manage” because you do not hold it yourself.');
    expect(errorMessage(new ApiError(422, 'PRIVILEGE_ESCALATION', 'x'))).toMatch(/do not have yourself/);
    expect(errorMessage(new ApiError(410, 'INVITATION_EXPIRED', 'x'))).toMatch(/no longer valid/);
    expect(errorMessage(new ApiError(409, 'CONFLICT', 'x'), { CONFLICT: 'Custom.' })).toBe('Custom.');
    expect(apiErrorRule(new ApiError(422, 'BUSINESS_RULE_VIOLATION', 'x', null, [], { rule: 'last_owner' }))).toBe(
      'last_owner',
    );
    expect(apiErrorRule(new Error('x'))).toBeNull();
  });

  it('turns VALIDATION_FAILED details into form field errors (known fields only)', () => {
    const error = new ApiError(400, 'VALIDATION_FAILED', 'x', null, [
      { field: 'slug', code: 'custom', message: 'is reserved' },
      { field: 'slug', code: 'too_small', message: 'too short' },
      { field: 'other', code: 'x', message: 'ignored' },
    ]);
    expect(fieldErrorsFrom(error, ['name', 'slug'] as const)).toEqual([
      { name: 'slug', errors: ['is reserved', 'too short'] },
    ]);
    expect(fieldErrorsFrom(new ApiError(409, 'CONFLICT', 'x'), ['slug'] as const)).toEqual([]);
  });

  it('checks codes by type', () => {
    expect(isApiErrorCode(new ApiError(409, 'CONFLICT', 'x'), 'CONFLICT')).toBe(true);
    expect(isApiErrorCode(new AuthRequestError(409, 'CONFLICT', 'x'), 'CONFLICT')).toBe(false);
    expect(isAuthErrorCode(new AuthRequestError(403, 'EMAIL_NOT_VERIFIED', 'x'), 'EMAIL_NOT_VERIFIED')).toBe(true);
  });
});
