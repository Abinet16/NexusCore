/**
 * MUST be the first import of main.ts: loads env files and starts OpenTelemetry before http/express/
 * Nest/ioredis/Prisma are required, so their instrumentation can patch them (ARCHITECTURE §11).
 * Deliberately imports nothing from service-kit (which would load http/express first).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { initTelemetryFromEnv } from '@nexuscore/observability';

const appRoot = join(__dirname, '..');
for (const file of ['.env.local', '.env']) {
  const path = join(appRoot, file);
  if (existsSync(path)) process.loadEnvFile(path);
}

export const telemetry = initTelemetryFromEnv({ serviceName: 'billing-service', serviceVersion: '0.1.0' });
