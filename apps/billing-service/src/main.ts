// OpenTelemetry + env files first (see instrumentation.ts).
import { telemetry } from './instrumentation.js';

import 'reflect-metadata';

import { shutdownTelemetry } from '@nexuscore/observability';
import { bootstrapService, ConfigValidationError, createServiceLogger } from '@nexuscore/service-kit';

import { AppModule } from './app.module.js';
import { type BillingServiceConfig, loadBillingServiceConfig } from './config/billing-service.config.js';

async function main(): Promise<void> {
  let config: BillingServiceConfig;
  try {
    config = loadBillingServiceConfig();
  } catch (error) {
    console.error(error instanceof ConfigValidationError ? error.message : error);
    process.exit(1);
  }
  const logger = createServiceLogger('billing-service', config.LOG_LEVEL);
  logger.info({ tracing: telemetry.enabled }, 'starting billing-service');
  await bootstrapService({
    module: AppModule.forRoot(config, logger),
    config,
    logger,
    swagger: {
      title: 'NexusCore billing-service',
      description: 'Plans, subscriptions, entitlements, usage, payments, invoices and payment webhooks.',
      version: '0.1.0',
    },
    onShutdown: shutdownTelemetry,
  });
}

main().catch((error: unknown) => {
  console.error('billing-service failed to start', error);
  process.exit(1);
});
