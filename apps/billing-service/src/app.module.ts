import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { Logger } from '@nexuscore/observability';
import {
  HealthModule,
  PeerServiceHealthIndicator,
  REDIS_CLIENT,
  Redis,
  RedisHealthIndicator,
  RedisModule,
  RedisReplayStore,
  ServiceAuthModule,
  ServiceConfigModule,
  ServiceKitCoreModule,
} from '@nexuscore/service-kit';

import type { BillingServiceConfig } from './config/billing-service.config.js';
import { DatabaseModule } from './database/database.module.js';
import { BillingDbHealthIndicator } from './database/prisma.service.js';
import { InternalModule } from './internal/internal.module.js';
import { PrincipalGuard } from './modules/principal/guards/principal.guard.js';
import { BillingModule } from './modules/billing.module.js';
import { PrincipalModule } from './modules/principal/principal.module.js';

/**
 * billing-service root module (P2-8 skeleton + PrincipalModule, P4-10: no business routes yet).
 * L0 infra: Config, Core (logger/pipe/envelope/filter), Database (db-billing only), Redis, ServiceAuth,
 * Health (public listener), Internal (internal listener).
 */
@Module({})
export class AppModule {
  static forRoot(config: BillingServiceConfig, logger: Logger): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ServiceConfigModule.forRoot(config),
        ServiceKitCoreModule.forRoot({ logger }),
        RedisModule.forRootAsync({ useFactory: () => ({ url: config.REDIS_URL, connectionName: 'billing-service' }) }),
        ServiceAuthModule.forRootAsync({
          inject: [REDIS_CLIENT],
          useFactory: (redis: Redis) => ({
            service: 'billing-service',
            privateKey: config.SERVICE_PRIVATE_KEY,
            ...(config.SERVICE_KEY_ID ? { keyId: config.SERVICE_KEY_ID } : {}),
            trustedKeys: config.SERVICE_TRUSTED_KEYS,
            replayStore: new RedisReplayStore(redis),
          }),
        }),
        DatabaseModule,
        HealthModule.forRoot({
          indicators: [BillingDbHealthIndicator, RedisHealthIndicator],
          // core-api down → readiness "degraded", never "down" (ARCHITECTURE §6.5, §11)
          instances: [new PeerServiceHealthIndicator('core-api', config.CORE_INTERNAL_URL)],
        }),
        InternalModule,
        PrincipalModule,
        BillingModule,
      ],
      // Global default-deny end-user guard (AUTHORIZATION §10); `@Public()` opts out (health, internal, webhooks).
      providers: [{ provide: APP_GUARD, useExisting: PrincipalGuard }],
    };
  }
}
