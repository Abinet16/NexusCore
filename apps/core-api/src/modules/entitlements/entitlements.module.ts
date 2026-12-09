import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { Logger } from '@nexuscore/observability';
import { InternalHttpClient, LOGGER, SERVICE_CONFIG, ServiceTokenSigner } from '@nexuscore/service-kit';

import type { CoreApiConfig } from '../../config/core-api.config.js';
import { ENTITLEMENTS_BILLING_CLIENT, EntitlementsClient } from './application/entitlements.client.js';
import { ApiRequestMeterInterceptor } from './interceptors/api-request-meter.interceptor.js';
import { EntitlementGuard } from './guards/entitlement.guard.js';
import { EntitlementsRepository } from './infrastructure/entitlements.repository.js';

/** core EntitlementsClient + EntitlementGuard (P5-3). Own signed billing client (avoids an InternalModule cycle). */
@Global()
@Module({
  providers: [
    {
      provide: ENTITLEMENTS_BILLING_CLIENT,
      inject: [ServiceTokenSigner, SERVICE_CONFIG, LOGGER],
      useFactory: (signer: ServiceTokenSigner, config: CoreApiConfig, logger: Logger) =>
        new InternalHttpClient({ signer, target: 'billing-service', baseUrl: config.BILLING_INTERNAL_URL, logger }),
    },
    EntitlementsRepository,
    EntitlementsClient,
    EntitlementGuard,
    ApiRequestMeterInterceptor,
    { provide: APP_INTERCEPTOR, useExisting: ApiRequestMeterInterceptor },
  ],
  exports: [EntitlementsClient, EntitlementGuard, EntitlementsRepository],
})
export class EntitlementsModule {}
