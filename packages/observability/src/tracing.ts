/**
 * OpenTelemetry tracing bootstrap (docs/ARCHITECTURE.md §11).
 *
 * MUST run before `http`, `express`, `@nestjs/*`, `ioredis` and the Prisma client are required, i.e.
 * as the first import of each service entry point. Exports spans via OTLP/HTTP to the collector
 * (`OTEL_EXPORTER_OTLP_ENDPOINT`, e.g. http://127.0.0.1:4318). W3C trace-context propagation.
 *
 * Instrumented: inbound/outbound `http`, `undici` (global fetch → InternalHttpClient), Express,
 * NestJS, ioredis, Prisma 6. BullMQ has no maintained instrumentation; jobs carry `traceparent` in
 * their data and consumers use the helpers in ./propagation.ts. Metrics: ./metrics.ts (same resource/endpoint).
 */
import { context, diag, DiagConsoleLogger, DiagLogLevel, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { CompositePropagator, W3CBaggagePropagator, W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { type Instrumentation, registerInstrumentations } from '@opentelemetry/instrumentation';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  type SpanProcessor,
  TraceIdRatioBasedSampler,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { PrismaInstrumentation } from '@prisma/instrumentation';
import type { MetricReader } from '@opentelemetry/sdk-metrics';

import { installMetrics, registerProcessMetrics } from './metrics.js';

export interface TelemetryOptions {
  /** OTel service name, e.g. `nexuscore-core-api` (see {@link otelServiceName}). */
  serviceName: string;
  serviceVersion?: string;
  /** Base OTLP/HTTP endpoint (without `/v1/traces`). Tracing is disabled when empty. */
  otlpEndpoint?: string;
  /** Force-disable (tests, `OTEL_SDK_DISABLED=true`). */
  disabled?: boolean;
  /** Head sampling ratio for root spans (0..1). Default 1. */
  sampleRatio?: number;
  /** Extra span processors (tests: SimpleSpanProcessor + InMemorySpanExporter). */
  spanProcessors?: SpanProcessor[];
  /** Inbound URL paths that never create spans (health probes). */
  ignoreIncomingPaths?: readonly string[];
  deploymentEnvironment?: string;
  /** Extra metric readers (tests: InMemoryMetricReader). Metrics are also exported via OTLP when `otlpEndpoint` is set. */
  metricReaders?: MetricReader[];
}

export interface TelemetryHandle {
  enabled: boolean;
  shutdown(): Promise<void>;
}

/** `core-api` → `nexuscore-core-api` (ARCHITECTURE §11 service names). */
export const otelServiceName = (service: string): string =>
  service.startsWith('nexuscore-') ? service : `nexuscore-${service}`;

let active: TelemetryHandle | undefined;

/** Registers the global context manager and W3C propagator (also used when exporting is disabled). */
export function installPropagation(): void {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(
    new CompositePropagator({ propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()] }),
  );
}

export function initTelemetry(options: TelemetryOptions): TelemetryHandle {
  if (active) return active;

  const processors: SpanProcessor[] = [...(options.spanProcessors ?? [])];
  const exporting = !options.disabled && !!options.otlpEndpoint;
  if (exporting) {
    const url = `${options.otlpEndpoint!.replace(/\/+$/, '')}/v1/traces`;
    processors.push(new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url }) }));
  }

  installPropagation();
  const metricReaders = options.metricReaders ?? [];
  if (!exporting && processors.length === 0 && metricReaders.length === 0) {
    active = { enabled: false, shutdown: async () => undefined };
    return active;
  }

  if (process.env.OTEL_LOG_LEVEL === 'debug') diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.DEBUG);

  const resource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: otelServiceName(options.serviceName),
    ...(options.serviceVersion ? { [ATTR_SERVICE_VERSION]: options.serviceVersion } : {}),
    'deployment.environment.name': options.deploymentEnvironment ?? process.env.NODE_ENV ?? 'development',
  });
  const meterProvider = installMetrics({
    resource,
    otlpEndpoint: exporting ? options.otlpEndpoint : undefined,
    readers: metricReaders,
  });
  if (meterProvider) registerProcessMetrics();

  const provider = new TracerProvider({
    resource,
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(options.sampleRatio ?? 1) }),
    spanProcessors: processors,
  });
  trace.setGlobalTracerProvider(provider);

  const ignored = new Set(options.ignoreIncomingPaths ?? ['/health/live', '/health/ready']);
  const instrumentations: Instrumentation[] = [
    new HttpInstrumentation({
      ignoreIncomingRequestHook: (req) => ignored.has((req.url ?? '').split('?')[0] ?? ''),
    }),
    new UndiciInstrumentation(),
    new ExpressInstrumentation(),
    new NestInstrumentation(),
    new IORedisInstrumentation(),
    new PrismaInstrumentation(),
  ];
  registerInstrumentations({ tracerProvider: provider, instrumentations });

  active = {
    enabled: true,
    shutdown: async () => {
      await provider.shutdown();
      await meterProvider?.shutdown();
    },
  };
  return active;
}

/** Reads the standard env (`SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_SDK_DISABLED`, `OTEL_TRACES_SAMPLER_ARG`). */
export function initTelemetryFromEnv(defaults: { serviceName: string; serviceVersion?: string }): TelemetryHandle {
  const ratio = Number(process.env.OTEL_TRACES_SAMPLER_ARG);
  return initTelemetry({
    serviceName: process.env.SERVICE_NAME ?? defaults.serviceName,
    ...(defaults.serviceVersion ? { serviceVersion: defaults.serviceVersion } : {}),
    ...(process.env.OTEL_EXPORTER_OTLP_ENDPOINT ? { otlpEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT } : {}),
    disabled: process.env.OTEL_SDK_DISABLED === 'true' || process.env.NODE_ENV === 'test',
    ...(Number.isFinite(ratio) && ratio >= 0 && ratio <= 1 ? { sampleRatio: ratio } : {}),
  });
}

export async function shutdownTelemetry(): Promise<void> {
  const handle = active;
  active = undefined;
  await handle?.shutdown();
}
