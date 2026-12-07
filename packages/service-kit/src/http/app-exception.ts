import { HttpException } from '@nestjs/common';
import { type ApiErrorDetail, ERROR_HTTP_STATUS, type ErrorCode } from '@nexuscore/contracts';

export type ErrorMeta = Record<string, string | number | boolean | null>;

/**
 * The one exception type business code throws. The global filter renders it as the standard error
 * envelope (docs/API-CONTRACTS.md §3) with the HTTP status from `ERROR_HTTP_STATUS`.
 */
export class AppException extends HttpException {
  constructor(
    readonly code: ErrorCode,
    message: string,
    extra: { details?: ApiErrorDetail[]; meta?: ErrorMeta; cause?: unknown } = {},
  ) {
    super(message, ERROR_HTTP_STATUS[code], extra.cause === undefined ? undefined : { cause: extra.cause });
    this.details = extra.details;
    this.meta = extra.meta;
  }

  readonly details: ApiErrorDetail[] | undefined;
  readonly meta: ErrorMeta | undefined;
}

/** Default safe messages per code (used when a generic HttpException is mapped). */
export const DEFAULT_ERROR_MESSAGES: Partial<Record<ErrorCode, string>> = {
  VALIDATION_FAILED: 'Request validation failed.',
  BAD_REQUEST: 'The request is malformed.',
  UNAUTHENTICATED: 'Authentication is required.',
  PERMISSION_DENIED: 'You do not have permission to perform this action.',
  NOT_FOUND: 'The requested resource was not found.',
  CONFLICT: 'The request conflicts with the current state of the resource.',
  RATE_LIMITED: 'Too many requests.',
  DEPENDENCY_UNAVAILABLE: 'A required service is temporarily unavailable.',
  SERVICE_UNAUTHORIZED: 'Service authentication failed.',
  INTERNAL_ERROR: 'An unexpected error occurred.',
};
