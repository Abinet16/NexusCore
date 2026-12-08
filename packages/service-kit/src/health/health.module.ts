/**
 * Health endpoints (docs/API-CONTRACTS.md §6.1, ARCHITECTURE §11), served on the public listener
 * outside the /api/v1 prefix and without the `{ data }` envelope:
 *   GET /health/live  → 200 { status: "ok" }
 *   GET /health/ready → 200 { status: "ok", checks } | 503 { status: "down", checks }
 * Critical checks (own DB schema, Redis) decide readiness; non-critical ones (another service) can only
 * report "degraded".
 */
import {
  Controller,
  type DynamicModule,
  Get,
  HttpCode,
  Inject,
  Module,
  type Provider,
  Res,
  type Type,
} from '@nestjs/common';
import { ApiOkResponse, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';

import { Public } from '../auth/public.decorator.js';
import { RawResponse } from '../http/envelope.interceptor.js';

export type CheckStatus = 'up' | 'down';

export interface HealthCheckResult {
  status: CheckStatus;
  latencyMs?: number;
  error?: string;
}

export interface HealthIndicator {
  /** Key in `checks`, e.g. `db`, `redis`. */
  readonly name: string;
  /** When false a failing check only degrades readiness (default true). */
  readonly critical?: boolean;
  check(): Promise<void>;
}

export const HEALTH_INDICATORS = Symbol.for('nexuscore.health.indicators');

export interface ReadinessReport {
  status: 'ok' | 'degraded' | 'down';
  checks: Record<string, HealthCheckResult>;
}

export async function runHealthChecks(
  indicators: readonly HealthIndicator[],
  timeoutMs = 2000,
): Promise<ReadinessReport> {
  const checks: Record<string, HealthCheckResult> = {};
  let down = false;
  let degraded = false;
  await Promise.all(
    indicators.map(async (indicator) => {
      const started = Date.now();
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          indicator.check(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`timeout after ${timeoutMs} ms`)), timeoutMs);
          }),
        ]);
        checks[indicator.name] = { status: 'up', latencyMs: Date.now() - started };
      } catch (error) {
        checks[indicator.name] = {
          status: 'down',
          latencyMs: Date.now() - started,
          error: error instanceof Error ? error.message.split('\n')[0]!.slice(0, 200) : 'check failed',
        };
        if (indicator.critical === false) degraded = true;
        else down = true;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }),
  );
  return { status: down ? 'down' : degraded ? 'degraded' : 'ok', checks };
}

/**
 * Non-critical reachability of another NexusCore service (its `/health/live` on the internal listener):
 * a peer outage reports `degraded`, never `down` (ARCHITECTURE §11).
 */
export class PeerServiceHealthIndicator implements HealthIndicator {
  readonly critical = false;
  constructor(
    readonly name: string,
    private readonly baseUrl: string,
    private readonly timeoutMs = 1000,
  ) {}

  async check(): Promise<void> {
    const res = await fetch(`${this.baseUrl.replace(/\/+$/, '')}/health/live`, {
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`responded ${res.status}`);
  }
}

@ApiTags('health')
@Public()
@RawResponse()
@Controller('health')
export class HealthController {
  constructor(@Inject(HEALTH_INDICATORS) private readonly indicators: HealthIndicator[]) {}

  @Get('live')
  @HttpCode(200)
  @ApiOkResponse({ description: 'Process is alive', schema: { example: { status: 'ok' } } })
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('ready')
  @ApiOkResponse({
    description: 'Own schema and Redis reachable',
    schema: { example: { status: 'ok', checks: { db: { status: 'up' } } } },
  })
  @ApiServiceUnavailableResponse({ description: 'A critical dependency is down' })
  async ready(@Res({ passthrough: true }) res: Response): Promise<ReadinessReport> {
    const report = await runHealthChecks(this.indicators);
    res.status(report.status === 'down' ? 503 : 200);
    return report;
  }
}

@Module({})
export class HealthModule {
  /**
   * `indicators`: provider classes implementing {@link HealthIndicator} (deps must be resolvable, e.g. global modules);
   * `instances`: ready-made indicators such as {@link PeerServiceHealthIndicator}.
   */
  static forRoot(options: { indicators: Type<HealthIndicator>[]; instances?: HealthIndicator[] }): DynamicModule {
    const providers: Provider[] = [
      ...options.indicators,
      {
        provide: HEALTH_INDICATORS,
        inject: options.indicators,
        useFactory: (...indicators: HealthIndicator[]) => [...indicators, ...(options.instances ?? [])],
      },
    ];
    return { module: HealthModule, controllers: [HealthController], providers };
  }
}
