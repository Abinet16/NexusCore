import { Module } from '@nestjs/common';
import type { Logger } from '@nexuscore/observability';
import { InternalHttpClient, LOGGER, SERVICE_CONFIG, ServiceTokenSigner } from '@nexuscore/service-kit';

import type { CoreApiConfig } from '../config/core-api.config.js';
import { OrganizationsModule } from '../modules/organizations/organizations.module.js';
import { CoreInternalController } from './core-internal.controller.js';
import { InternalPingController } from './internal-ping.controller.js';
import { InternalStatsController } from './internal-stats.controller.js';

/** Signed client for billing-service's internal API (:4200); consumed by EntitlementsClientModule (Phase 5). */
export const BILLING_INTERNAL_CLIENT = Symbol.for('core-api.billing-internal-client');

/** Internal listener (:4100) controllers + outgoing internal clients (ARCHITECTURE §5.1 InternalModule). */
@Module({
  imports: [OrganizationsModule],
  controllers: [InternalPingController, InternalStatsController, CoreInternalController],
  providers: [
    {
      provide: BILLING_INTERNAL_CLIENT,
      inject: [ServiceTokenSigner, SERVICE_CONFIG, LOGGER],
      useFactory: (signer: ServiceTokenSigner, config: CoreApiConfig, logger: Logger) =>
        new InternalHttpClient({ signer, target: 'billing-service', baseUrl: config.BILLING_INTERNAL_URL, logger }),
    },
  ],
  exports: [BILLING_INTERNAL_CLIENT],
})
export class InternalModule {}
