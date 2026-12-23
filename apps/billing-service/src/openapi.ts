/**
 * OpenAPI generation without infrastructure (`pnpm docs:openapi`, scripts/docs/generate-openapi.mjs). The module graph is
 * built in Nest preview mode, so no provider is instantiated: the placeholder environment below is only validated, never
 * used to connect anywhere. Internal (`/internal/v1`) routes are `@ApiExcludeController()` and absent.
 */
import { createLogger } from '@nexuscore/observability';
import { generateOpenApiDocument } from '@nexuscore/service-kit';

import { AppModule } from './app.module.js';
import { loadBillingServiceConfig } from './config/billing-service.config.js';

export const OPENAPI_INFO = {
  title: 'NexusCore billing-service',
  description: 'Plans, subscriptions, entitlements, usage, payments, invoices and payment webhooks.',
  version: '0.1.0',
} as const;

const PLACEHOLDER_ENV = {
  NODE_ENV: 'development',
  APP_URL: 'http://localhost:3000',
  REDIS_URL: 'redis://127.0.0.1:6379',
  BILLING_DATABASE_URL: 'postgresql://placeholder@127.0.0.1:5432/placeholder',
  CORE_INTERNAL_URL: 'http://127.0.0.1:4100',
  SERVICE_PRIVATE_KEY: 'placeholder',
};

export function generateBillingServiceOpenApi() {
  const config = loadBillingServiceConfig(PLACEHOLDER_ENV);
  const logger = createLogger({ service: 'billing-service', level: 'silent' });
  return generateOpenApiDocument({ module: AppModule.forRoot(config, logger), info: OPENAPI_INFO });
}
