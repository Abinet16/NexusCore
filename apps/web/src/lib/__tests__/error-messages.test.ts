import { ApiError } from '../api-client';
import { AuthRequestError, errorMessage, fieldErrorsFrom, isApiErrorCode, isAuthErrorCode } from '../error-messages';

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
