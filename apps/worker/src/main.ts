// OpenTelemetry + env files first (see instrumentation.ts).
import { telemetry } from './instrumentation.js';

import 'reflect-metadata';

import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { httpMetricsMiddleware, shutdownTelemetry } from '@nexuscore/observability';
import { ConfigValidationError, createServiceLogger, PinoNestLogger } from '@nexuscore/service-kit';

import { loadWorkerConfig, type WorkerConfig } from './config/worker.config.js';
import { WorkerModule } from './worker.module.js';

/**
 * Worker entry point: Nest application whose only HTTP surface is /health/* on HEALTH_PORT (:4400).
 * SIGTERM/SIGINT → stop accepting probes, close BullMQ workers (active jobs finish), close producers,
 * Redis and both Prisma clients, flush traces, exit.
 */
async function main(): Promise<void> {
  let config: WorkerConfig;
  try {
    config = loadWorkerConfig();
  } catch (error) {
    console.error(error instanceof ConfigValidationError ? error.message : error);
    process.exit(1);
  }
  const logger = createServiceLogger('worker', config.LOG_LEVEL);
  logger.info({ tracing: telemetry.enabled }, 'starting worker');

  const app = await NestFactory.create<NestExpressApplication>(WorkerModule.forRoot(config, logger), {
    logger: new PinoNestLogger(logger),
    abortOnError: false,
  });
  app.disable('x-powered-by');
  app.use(httpMetricsMiddleware());
  await app.listen(config.HEALTH_PORT, config.HOST);
  logger.info({ healthPort: config.HEALTH_PORT }, 'worker health listener up');

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'shutting down');
    const force = setTimeout(() => {
      logger.error('graceful shutdown timed out; exiting');
      process.exit(1);
    }, 30_000);
    force.unref();
    void app
      .close()
      .then(() => shutdownTelemetry())
      .then(
        () => process.exit(0),
        (error: unknown) => {
          logger.error({ err: error }, 'shutdown failed');
          process.exit(1);
        },
      );
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  console.error('worker failed to start', error);
  process.exit(1);
});
