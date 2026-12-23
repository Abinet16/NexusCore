/**
 * OpenAPI generation without infrastructure (`pnpm docs:openapi`, scripts/docs/generate-openapi.mjs). The module graph is
 * built in Nest preview mode, so no provider is instantiated: the placeholder environment below is only validated, never
 * used to connect anywhere. Internal (`/internal/v1`) and Better Auth routes are `@ApiExcludeController()` and absent.
 */
import type { Type } from '@nestjs/common';
import { createLogger } from '@nexuscore/observability';
import { generateOpenApiDocument } from '@nexuscore/service-kit';

import { AppModule } from './app.module.js';
import { loadCoreApiConfig } from './config/core-api.config.js';
import { BUNDLED_SERVER_MODULES } from './modules.generated.js';
import { AUTH_ROUTE_PREFIX_EXCLUDE } from './modules/auth/controllers/auth.controller.js';

export const OPENAPI_INFO = {
  title: 'NexusCore core-api',
  description: 'Identity, organizations, memberships, authorization, audit, settings, notifications and modules.',
  version: '0.1.0',
} as const;

const PLACEHOLDER_ENV = {
  NODE_ENV: 'development',
  APP_URL: 'http://localhost:3000',
  REDIS_URL: 'redis://127.0.0.1:6379',
  CORE_DATABASE_URL: 'postgresql://placeholder@127.0.0.1:5432/placeholder',
  BILLING_INTERNAL_URL: 'http://127.0.0.1:4200',
  SERVICE_PRIVATE_KEY: 'placeholder',
  BETTER_AUTH_SECRET: 'placeholder-placeholder-placeholder-placeholder',
};

export function generateCoreApiOpenApi() {
  const config = loadCoreApiConfig(PLACEHOLDER_ENV);
  const logger = createLogger({ service: 'core-api', level: 'silent' });
  return generateOpenApiDocument({
    module: AppModule.forRoot(config, logger, { serverModules: BUNDLED_SERVER_MODULES }),
    info: OPENAPI_INFO,
    globalPrefixExclude: [AUTH_ROUTE_PREFIX_EXCLUDE],
    // ModuleHostModule mounts each module's controllers with RouterModule (not instantiated in preview mode)
    modulePaths: BUNDLED_SERVER_MODULES.map((m) => ({
      module: m.nestModule as Type<unknown>,
      path: `orgs/:orgId/m/${m.manifest.id}`,
    })),
  });
}
