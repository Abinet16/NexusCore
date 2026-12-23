/**
 * `Idempotency-Key` handling for unsafe [Idem] endpoints (API-CONTRACTS §5). Rows live in `idempotency_keys`,
 * scope `<userId>:<orgId>`, request hash = SHA-256(method + path + canonical body):
 * first request locks the key (60 s) and stores status + body (24 h); same hash replays the stored response
 * with `Idempotent-Replayed: true`; different hash → 409 IDEMPOTENCY_KEY_REUSED; in flight → 409
 * IDEMPOTENCY_IN_PROGRESS. A failed request releases the key so the client may retry.
 */
import { createHash } from 'node:crypto';

import { type CallHandler, type ExecutionContext, Inject, Injectable, type NestInterceptor } from '@nestjs/common';
import { AppException } from '@nexuscore/service-kit';
import type { Response } from 'express';
import { from, type Observable, lastValueFrom } from 'rxjs';

import { BILLING_DB, type BillingDbClient } from '../../../domain/tokens.js';
import type { BillingRequest } from '../../principal/principal.types.js';

const LOCK_MS = 60_000;
const TTL_MS = 24 * 60 * 60 * 1000;
const KEY_MAX = 255;

const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, x]) => [k, canonical(x)]),
        )
      : v;

export const requestHash = (method: string, path: string, body: unknown): string =>
  createHash('sha256')
    .update(method)
    .update('\n')
    .update(path)
    .update('\n')
    .update(JSON.stringify(canonical(body ?? {})))
    .digest('hex');

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    return from(this.run(ctx, next));
  }

  private async run(ctx: ExecutionContext, next: CallHandler): Promise<unknown> {
    const http = ctx.switchToHttp();
    const req = http.getRequest<BillingRequest>();
    const res = http.getResponse<Response>();
    const key = req.header('idempotency-key');
    if (!key || key.length > KEY_MAX) {
      throw new AppException('VALIDATION_FAILED', `Idempotency-Key header is required (max ${KEY_MAX} characters).`, {
        details: [{ field: 'Idempotency-Key', code: 'required', message: 'Missing or too long.' }],
      });
    }
    const scope = `${req.principal?.userId ?? '-'}:${req.tenant?.organizationId ?? '-'}`;
    const path = req.path;
    const hash = requestHash(req.method, path, req.body);
    const now = new Date();
    const lockedUntil = new Date(now.getTime() + LOCK_MS);

    await this.db.idempotencyKey.deleteMany({ where: { scope, key, expiresAt: { lte: now } } });
    const created = await this.db.idempotencyKey.createMany({
      data: [
        {
          scope,
          key,
          method: req.method,
          path,
          requestHash: hash,
          lockedUntil,
          expiresAt: new Date(now.getTime() + TTL_MS),
        },
      ],
      skipDuplicates: true,
    });
    if (created.count === 0) {
      const existing = await this.db.idempotencyKey.findUnique({ where: { scope_key: { scope, key } } });
      if (existing) {
        if (existing.requestHash !== hash) {
          throw new AppException(
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used with a different request.',
          );
        }
        if (existing.responseStatus !== null) {
          res.setHeader('Idempotent-Replayed', 'true');
          res.status(existing.responseStatus);
          return existing.responseBody;
        }
        // Take over an abandoned lock atomically; otherwise another request is still running.
        const took = await this.db.idempotencyKey.updateMany({
          where: { scope, key, responseStatus: null, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
          data: { lockedUntil },
        });
        if (took.count === 0)
          throw new AppException(
            'IDEMPOTENCY_IN_PROGRESS',
            'A request with this Idempotency-Key is still being processed.',
          );
      }
    }
    try {
      const body = await lastValueFrom(next.handle());
      await this.db.idempotencyKey.updateMany({
        where: { scope, key },
        data: { responseStatus: res.statusCode, responseBody: (body ?? null) as never, lockedUntil: null },
      });
      return body;
    } catch (err) {
      await this.db.idempotencyKey.deleteMany({ where: { scope, key, responseStatus: null } });
      throw err;
    }
  }
}
