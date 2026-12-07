/**
 * Global cross-cutting providers every HTTP service gets (ARCHITECTURE §5.4):
 * logger, Zod validation pipe, `{ data }` envelope + BigInt-safe serialization, error envelope filter.
 */
import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import type { Logger } from '@nexuscore/observability';

import { ResponseEnvelopeInterceptor } from '../http/envelope.interceptor.js';
import { GlobalExceptionFilter } from '../http/exception.filter.js';
import { AppValidationPipe } from '../http/validation.js';
import { LOGGER } from '../logging/logger.js';

@Module({})
export class ServiceKitCoreModule {
  static forRoot(options: { logger: Logger }): DynamicModule {
    return {
      module: ServiceKitCoreModule,
      global: true,
      providers: [
        { provide: LOGGER, useValue: options.logger },
        { provide: APP_PIPE, useClass: AppValidationPipe },
        { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
        { provide: APP_FILTER, useClass: GlobalExceptionFilter },
      ],
      exports: [LOGGER],
    };
  }
}
