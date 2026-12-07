/**
 * Global exception filter → standard error envelope (docs/API-CONTRACTS.md §3).
 *
 *   AppException                → its code/status/details/meta
 *   nestjs-zod validation error → 400 VALIDATION_FAILED (+ details)
 *   body-parser errors          → 400 BAD_REQUEST (malformed JSON) / 413 → BAD_REQUEST
 *   other HttpException         → status-mapped code with a generic safe message
 *   anything else               → 500 INTERNAL_ERROR (generic message; full error logged)
 */
import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus, Inject } from '@nestjs/common';
import { type ApiErrorBody, ERROR_HTTP_STATUS, type ErrorCode, HEADERS } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import type { Request, Response } from 'express';
import { ZodValidationException } from 'nestjs-zod';

import { RequestContext } from '../context/request-context.js';
import { LOGGER } from '../logging/logger.js';
import { uuidv7 } from '../util/ids.js';
import { AppException, DEFAULT_ERROR_MESSAGES } from './app-exception.js';
import { toJsonSafe } from './serialization.js';
import { zodIssuesToDetails } from './validation.js';

const STATUS_TO_CODE: Record<number, ErrorCode> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'PERMISSION_DENIED',
  404: 'NOT_FOUND',
  405: 'NOT_FOUND',
  409: 'CONFLICT',
  410: 'INVITATION_EXPIRED',
  412: 'VERSION_MISMATCH',
  413: 'BAD_REQUEST',
  415: 'BAD_REQUEST',
  422: 'BUSINESS_RULE_VIOLATION',
  429: 'RATE_LIMITED',
  503: 'DEPENDENCY_UNAVAILABLE',
};

export interface MappedError {
  status: number;
  body: ApiErrorBody;
  /** true when the error is unexpected (logged at error level with stack). */
  unexpected: boolean;
}

/** Pure mapping (unit-tested). */
export function mapException(exception: unknown, requestId: string): MappedError {
  if (exception instanceof AppException) {
    return {
      status: ERROR_HTTP_STATUS[exception.code],
      unexpected: exception.code === 'INTERNAL_ERROR',
      body: {
        error: {
          code: exception.code,
          message: exception.message,
          ...(exception.details?.length ? { details: exception.details } : {}),
          ...(exception.meta ? { meta: exception.meta } : {}),
          requestId,
        },
      },
    };
  }
  if (exception instanceof ZodValidationException) {
    return {
      status: 400,
      unexpected: false,
      body: {
        error: {
          code: 'VALIDATION_FAILED',
          message: DEFAULT_ERROR_MESSAGES.VALIDATION_FAILED!,
          details: zodIssuesToDetails(exception.getZodError()),
          requestId,
        },
      },
    };
  }
  // Express body-parser errors (malformed JSON, payload too large) carry `status`/`type`.
  const bodyParserStatus = (exception as { status?: unknown; type?: unknown } | null)?.status;
  if (
    !(exception instanceof HttpException) &&
    typeof bodyParserStatus === 'number' &&
    bodyParserStatus >= 400 &&
    bodyParserStatus < 500 &&
    typeof (exception as { type?: unknown }).type === 'string'
  ) {
    return {
      status: 400,
      unexpected: false,
      body: { error: { code: 'BAD_REQUEST', message: DEFAULT_ERROR_MESSAGES.BAD_REQUEST!, requestId } },
    };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const code = STATUS_TO_CODE[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST');
    const httpStatus = ERROR_HTTP_STATUS[code];
    return {
      status: httpStatus,
      unexpected: httpStatus >= 500 && code === 'INTERNAL_ERROR',
      body: {
        error: { code, message: DEFAULT_ERROR_MESSAGES[code] ?? exception.message, requestId },
      },
    };
  }
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    unexpected: true,
    body: { error: { code: 'INTERNAL_ERROR', message: DEFAULT_ERROR_MESSAGES.INTERNAL_ERROR!, requestId } },
  };
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  constructor(@Inject(LOGGER) private readonly logger: Logger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') throw exception;
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request>();
    const requestId =
      RequestContext.requestId() ?? (res.getHeader(HEADERS.REQUEST_ID) as string | undefined) ?? uuidv7();

    const mapped = mapException(exception, requestId);
    const path = (req.originalUrl ?? req.url ?? '').split('?')[0];
    if (mapped.unexpected) {
      this.logger.error({ err: exception, path, status: mapped.status }, 'unhandled exception');
    } else if (mapped.status >= 500) {
      this.logger.warn({ code: mapped.body.error.code, path, status: mapped.status }, mapped.body.error.message);
    }

    if (res.headersSent) return;
    res.setHeader(HEADERS.REQUEST_ID, requestId);
    res.status(mapped.status).json(toJsonSafe(mapped.body));
  }
}
