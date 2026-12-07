/**
 * Success envelope (docs/API-CONTRACTS.md §2): handlers return plain data; this interceptor renders
 * `{ data }`, or `{ data, meta }` for {@link paginated} results, after BigInt/Date-safe conversion.
 * `undefined` (e.g. 204 handlers) → no body. Routes marked `@RawResponse()` (health probes) are
 * passed through unchanged (still JSON-safe converted).
 */
import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { CursorPagination, PagePagination } from '@nexuscore/contracts';
import { map, type Observable } from 'rxjs';

import { toJsonSafe } from './serialization.js';

export const RAW_RESPONSE_KEY = 'nexuscore:raw-response';
/** Skip the `{ data }` envelope for this handler/controller. */
export const RawResponse = (): MethodDecorator & ClassDecorator => SetMetadata(RAW_RESPONSE_KEY, true);

const PAGINATED = Symbol.for('nexuscore.paginated');

export interface PaginatedResult<T> {
  readonly [PAGINATED]: true;
  readonly items: T[];
  readonly pagination: PagePagination | CursorPagination;
}

/** Return from a list handler to get `{ data: items, meta: { pagination } }`. */
export function paginated<T>(items: T[], pagination: PagePagination | CursorPagination): PaginatedResult<T> {
  return { [PAGINATED]: true, items, pagination };
}

const isPaginated = (value: unknown): value is PaginatedResult<unknown> =>
  typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[PAGINATED] === true;

export function toEnvelope(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (isPaginated(value)) {
    return { data: toJsonSafe(value.items), meta: { pagination: toJsonSafe(value.pagination) } };
  }
  return { data: toJsonSafe(value) };
}

@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const raw = this.reflector.getAllAndOverride<boolean>(RAW_RESPONSE_KEY, [context.getHandler(), context.getClass()]);
    return next.handle().pipe(map((value: unknown) => (raw ? toJsonSafe(value) : toEnvelope(value))));
  }
}
