/**
 * `meter.api_requests` (BILLING §6.1): every authenticated tenant API call increments the org's Redis usage
 * counter (UsageMeter, period from the snapshot's `meterPeriods`). Soft limit: counting never blocks, unless
 * the plan marks the meter `hard` (then an over-limit call → LIMIT_EXCEEDED). Metering failures never fail
 * the request, and metering slower than METER_BUDGET_MS never delays it (the count still lands in the
 * background; only the hard-limit check is skipped for that call).
 */
import { type CallHandler, type ExecutionContext, Inject, Injectable, type NestInterceptor } from '@nestjs/common';
import type { Logger } from '@nexuscore/observability';
import { AppException, LOGGER, REDIS_CLIENT, type Redis, UsageMeter } from '@nexuscore/service-kit';
import type { Observable } from 'rxjs';

import type { AppRequest } from '../../auth/auth.types.js';
import { EntitlementsClient } from '../application/entitlements.client.js';

export const API_REQUESTS_METER = 'meter.api_requests';
const METER_BUDGET_MS = 100;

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
    const metering = this.record(tenant).catch((error: unknown) => {
      this.logger.warn({ err: error, organizationId: tenant.organizationId }, 'api request metering failed');
      return null;
    });
    let timer: NodeJS.Timeout | undefined;
    const budget = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), METER_BUDGET_MS);
      timer.unref();
    });
    const exceeded = await Promise.race([metering, budget]);
    clearTimeout(timer);
    if (exceeded) {
      throw new AppException('LIMIT_EXCEEDED', 'API request limit reached for the current period.', {
        meta: { feature: API_REQUESTS_METER, ...exceeded },
      });
    }
    return next.handle();
  }

  private async record(tenant: NonNullable<AppRequest['tenant']>): Promise<{ limit: number; used: number } | null> {
    const resolved = await this.entitlements.resolve(tenant.organizationId, {
      mode: 'read',
      mirrorVersion: tenant.entitlementsVersion,
    });
    const snapshot = resolved?.response.snapshot;
    const periodStart = snapshot?.meterPeriods[API_REQUESTS_METER];
    const feature = snapshot?.features[API_REQUESTS_METER];
    if (!periodStart || !feature) return null;
    const used = await this.meter.record(tenant.organizationId, API_REQUESTS_METER, periodStart, 1);
    return feature.hard && feature.limit !== null && used > feature.limit ? { limit: feature.limit, used } : null;
  }
}
