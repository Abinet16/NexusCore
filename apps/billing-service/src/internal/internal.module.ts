import { Module } from '@nestjs/common';
import type { Logger } from '@nexuscore/observability';
import { InternalHttpClient, LOGGER, SERVICE_CONFIG, ServiceTokenSigner } from '@nexuscore/service-kit';

import type { BillingServiceConfig } from '../config/billing-service.config.js';
import { InternalPingController } from './internal-ping.controller.js';

/** Signed client for core-api's internal API (:4100); consumed by PrincipalModule (Phase 3/5). */
export const CORE_INTERNAL_CLIENT = Symbol.for('billing-service.core-internal-client');

/** Internal listener (:4200) controllers + outgoing internal clients (ARCHITECTURE §5.2 InternalModule). */
@Module({
  controllers: [InternalPingController],
  providers: [
    {
      provide: CORE_INTERNAL_CLIENT,
      inject: [ServiceTokenSigner, SERVICE_CONFIG, LOGGER],
      useFactory: (signer: ServiceTokenSigner, config: BillingServiceConfig, logger: Logger) =>
        new InternalHttpClient({ signer, target: 'core-api', baseUrl: config.CORE_INTERNAL_URL, logger }),
    },
  ],
  exports: [CORE_INTERNAL_CLIENT],
})
export class InternalModule {}
