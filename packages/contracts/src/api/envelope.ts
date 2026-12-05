/**
 * API success/error envelopes and error codes. See docs/API-CONTRACTS.md §2–§3.
 */
import type { CursorPagination, PagePagination } from './pagination.js';

export interface ApiResponse<T> {
  data: T;
}

export interface ApiListResponse<T> {
  data: T[];
  meta: { pagination: PagePagination | CursorPagination };
}

export interface AcceptedResponse {
  data: { status: 'accepted'; jobId?: string };
}

export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'BAD_REQUEST',
  'UNAUTHENTICATED',
  'PERMISSION_DENIED',
  'NOT_A_MEMBER',
  'ORGANIZATION_SUSPENDED',
  'ENTITLEMENT_REQUIRED',
  'LIMIT_EXCEEDED',
  'SUBSCRIPTION_INACTIVE',
  'MODULE_NOT_ACTIVE',
  'PLATFORM_ROLE_REQUIRED',
  'EMAIL_NOT_VERIFIED',
  'NOT_FOUND',
  'ORGANIZATION_NOT_FOUND',
  'CONFLICT',
  'INVALID_STATE_TRANSITION',
  'IDEMPOTENCY_KEY_REUSED',
  'IDEMPOTENCY_IN_PROGRESS',
  'INVITATION_EXPIRED',
  'VERSION_MISMATCH',
  'BUSINESS_RULE_VIOLATION',
  'PRIVILEGE_ESCALATION',
  'RATE_LIMITED',
  'PAYMENT_PROVIDER_ERROR',
  'INTERNAL_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** HTTP status for each error code (authoritative mapping for the global exception filter). */
export const ERROR_HTTP_STATUS = {
  VALIDATION_FAILED: 400,
  BAD_REQUEST: 400,
  UNAUTHENTICATED: 401,
  PERMISSION_DENIED: 403,
  NOT_A_MEMBER: 403,
  ORGANIZATION_SUSPENDED: 403,
  ENTITLEMENT_REQUIRED: 403,
  LIMIT_EXCEEDED: 403,
  SUBSCRIPTION_INACTIVE: 403,
  MODULE_NOT_ACTIVE: 403,
  PLATFORM_ROLE_REQUIRED: 403,
  EMAIL_NOT_VERIFIED: 403,
  NOT_FOUND: 404,
  ORGANIZATION_NOT_FOUND: 404,
  CONFLICT: 409,
  INVALID_STATE_TRANSITION: 409,
  IDEMPOTENCY_KEY_REUSED: 409,
  IDEMPOTENCY_IN_PROGRESS: 409,
  INVITATION_EXPIRED: 410,
  VERSION_MISMATCH: 412,
  BUSINESS_RULE_VIOLATION: 422,
  PRIVILEGE_ESCALATION: 422,
  RATE_LIMITED: 429,
  PAYMENT_PROVIDER_ERROR: 502,
  INTERNAL_ERROR: 500,
} as const satisfies Record<ErrorCode, number>;

export interface ApiErrorDetail {
  field?: string;
  code: string;
  message: string;
}

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: ApiErrorDetail[];
    meta?: Record<string, string | number | boolean | null>;
    requestId: string;
  };
}

/** Standard request/response headers. */
export const HEADERS = {
  REQUEST_ID: 'X-Request-Id',
  IDEMPOTENCY_KEY: 'Idempotency-Key',
  IDEMPOTENT_REPLAYED: 'Idempotent-Replayed',
  IF_MATCH: 'If-Match',
} as const;

export const API_BASE_PATH = '/api/v1' as const;
export const AUTH_BASE_PATH = '/api/auth' as const;
