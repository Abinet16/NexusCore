/**
 * `meter.api_requests` (BILLING §6.1): every authenticated tenant API call increments the org's Redis usage
 * counter (UsageMeter, period from the snapshot's `meterPeriods`). Soft limit: counting never blocks, unless
 * the plan marks the meter `hard` (then an over-limit call → LIMIT_EXCEEDED). Metering failures never fail
 * the request.
 */
import { type CallHandler, type ExecutionContext, Inject, Injectable, type NestInterceptor } from '@nestjs/common';
import type { Logger } from '@nexuscore/observability';
import { AppException, LOGGER, REDIS_CLIENT, type Redis, UsageMeter } from '@nexuscore/service-kit';
import type { Observable } from 'rxjs';

import type { AppRequest } from '../../auth/auth.types.js';
import { EntitlementsClient } from '../application/entitlements.client.js';

export const API_REQUESTS_METER = 'meter.api_requests';

@Injectable()
export class ApiRequestMeterInterceptor implements NestInterceptor {
  private readonly meter: UsageMeter;

  constructor(
    private readonly entitlements: EntitlementsClient,
    @Inject(REDIS_CLIENT) redis: Redis,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {
    this.meter = new UsageMeter(redis);
  }

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    if (context.getType() !== 'http') return next.handle();
    const tenant = context.switchToHttp().getRequest<AppRequest>().tenant;
    if (!tenant) return next.handle();
    let exceeded: { limit: number; used: number } | null = null;
    try {
      const resolved = await this.entitlements.resolve(tenant.organizationId, {
        mode: 'read',
        mirrorVersion: tenant.entitlementsVersion,
      });
      const snapshot = resolved?.response.snapshot;
      const periodStart = snapshot?.meterPeriods[API_REQUESTS_METER];
      const feature = snapshot?.features[API_REQUESTS_METER];
      if (periodStart && feature) {
        const used = await this.meter.record(tenant.organizationId, API_REQUESTS_METER, periodStart, 1);
        if (feature.hard && feature.limit !== null && used > feature.limit) exceeded = { limit: feature.limit, used };
      }
    } catch (error) {
      this.logger.warn({ err: error, organizationId: tenant.organizationId }, 'api request metering failed');
    }
    if (exceeded) {
      throw new AppException('LIMIT_EXCEEDED', 'API request limit reached for the current period.', {
        meta: { feature: API_REQUESTS_METER, ...exceeded },
      });
    }
    return next.handle();
  }
}
