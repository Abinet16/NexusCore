// OpenTelemetry + env files first (see instrumentation.ts).
import { telemetry } from './instrumentation.js';

import 'reflect-metadata';

import { shutdownTelemetry } from '@nexuscore/observability';
import { bootstrapService, ConfigValidationError, createServiceLogger } from '@nexuscore/service-kit';

import { AppModule } from './app.module.js';
import { BUNDLED_SERVER_MODULES } from './modules.generated.js';
import { type CoreApiConfig, loadCoreApiConfig } from './config/core-api.config.js';
import { AUTH_ROUTE_PREFIX_EXCLUDE } from './modules/auth/controllers/auth.controller.js';

async function main(): Promise<void> {
  let config: CoreApiConfig;
  try {
    config = loadCoreApiConfig();
  } catch (error) {
    console.error(error instanceof ConfigValidationError ? error.message : error);
    process.exit(1);
  }
  const logger = createServiceLogger('core-api', config.LOG_LEVEL);
  logger.info({ tracing: telemetry.enabled }, 'starting core-api');
  await bootstrapService({
    module: AppModule.forRoot(config, logger, { serverModules: BUNDLED_SERVER_MODULES }),
    config,
    logger,
    swagger: {
      title: 'NexusCore core-api',
      description: 'Identity, organizations, memberships, authorization, audit, settings, notifications and modules.',
      version: '0.1.0',
    },
    globalPrefixExclude: [AUTH_ROUTE_PREFIX_EXCLUDE],
    trustedProxies: config.AUTH_TRUSTED_PROXIES,
    onShutdown: shutdownTelemetry,
  });
}

main().catch((error: unknown) => {
  console.error('core-api failed to start', error);
  process.exit(1);
});
