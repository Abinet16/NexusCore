/**
 * Global validation (ADR-0009, docs/SECURITY.md §3.4): nestjs-zod DTOs derived from the
 * `@nexuscore/contracts` Zod schemas. Failures become 400 `VALIDATION_FAILED` with one `details[]`
 * entry per issue. Unknown-key rejection is a property of the schema (`z.strictObject`).
 */
import type { PipeTransform, Type } from '@nestjs/common';
import type { ApiErrorDetail } from '@nexuscore/contracts';
import { createZodValidationPipe } from 'nestjs-zod';

/** DTO factory bound to the same nestjs-zod instance as {@link AppValidationPipe}. */
export { createZodDto } from 'nestjs-zod';

import { AppException } from './app-exception.js';

interface ZodLikeIssue {
  path?: readonly PropertyKey[];
  code?: string;
  message?: string;
}

/** Maps a ZodError (v3 or v4) to API error details. */
export function zodIssuesToDetails(error: unknown): ApiErrorDetail[] {
  const issues = (error as { issues?: ZodLikeIssue[] } | null)?.issues;
  if (!Array.isArray(issues)) return [];
  return issues.map((issue) => {
    const field = (issue.path ?? []).map(String).join('.');
    return {
      ...(field ? { field } : {}),
      code: issue.code ?? 'invalid',
      message: issue.message ?? 'Invalid value',
    };
  });
}

export const validationException = (error: unknown): AppException =>
  new AppException('VALIDATION_FAILED', 'Request validation failed.', { details: zodIssuesToDetails(error) });

/** Use as `APP_PIPE` (ServiceKitCoreModule does). Non-zod params (e.g. raw strings) pass through. */
export const AppValidationPipe: Type<PipeTransform> = createZodValidationPipe({
  createValidationException: validationException,
});
