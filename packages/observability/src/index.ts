/**
 * @nexuscore/observability — pino logging + OpenTelemetry bootstrap + trace-context helpers.
 * Depends only on pino/OTel (never on apps or db-* packages; docs/ARCHITECTURE.md §4.1).
 */
export * from './logger.js';
export * from './tracing.js';
export * from './propagation.js';
export * from './metrics.js';
