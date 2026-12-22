/**
 * OpenTelemetry metrics (docs/OPERATIONS.md §6). Same pipeline as traces: OTLP/HTTP to the collector, which
 * exposes Prometheus format (infra/otel/collector.yaml, `monitoring` profile). No /metrics server in the apps.
 *
 * Instruments are created lazily on first use (the OTel API does NOT upgrade instruments created before the global
 * MeterProvider was set), so they are no-ops until {@link initTelemetry} installs the MeterProvider (tests,
 * `OTEL_SDK_DISABLED`) and are cached once it exists.
 * Label policy: only bounded values (route TEMPLATE, status CLASS, queue/job names, provider keys) — never ids, and never
 * a label named `job` or `instance` (the collector's Prometheus exporter adds those and drops metrics that carry them).
 */
import { type Attributes, metrics, type ObservableGauge, type ObservableResult } from '@opentelemetry/api';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import type { Resource } from '@opentelemetry/resources';
import { MeterProvider, type MetricReader, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';

export const METER_NAME = 'nexuscore';
export const getMeter = () => metrics.getMeter(METER_NAME);

let installed = false;

export const METRIC_EXPORT_INTERVAL_MS = 15_000;

export interface MetricsProviderOptions {
  resource: Resource;
  /** Base OTLP/HTTP endpoint (without `/v1/metrics`); omit to export nothing. */
  otlpEndpoint?: string | undefined;
  exportIntervalMs?: number;
  /** Extra readers (tests: InMemoryMetricReader). */
  readers?: MetricReader[];
}

/** Installs the global MeterProvider; returns undefined when there is nothing to read from it. */
export function installMetrics(options: MetricsProviderOptions): MeterProvider | undefined {
  const readers: MetricReader[] = [...(options.readers ?? [])];
  if (options.otlpEndpoint) {
    readers.push(
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({ url: `${options.otlpEndpoint.replace(/\/+$/, '')}/v1/metrics` }),
        exportIntervalMillis: options.exportIntervalMs ?? METRIC_EXPORT_INTERVAL_MS,
      }),
    );
  }
  if (readers.length === 0) return undefined;
  const provider = new MeterProvider({ resource: options.resource, readers });
  metrics.setGlobalMeterProvider(provider);
  installed = true;
  return provider;
}

/** `200` → `2xx`. Anything outside 100-599 is `unknown`. */
export const statusClass = (status: number): string =>
  status >= 100 && status <= 599 ? `${Math.floor(status / 100)}xx` : 'unknown';

/** Seconds; covers the PRD p95 target (0.3 s) with resolution around it. */
export const HTTP_DURATION_BUCKETS_S = [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2.5, 5, 10] as const;

/** Resolves `create()` once the MeterProvider is installed, then caches; before that returns undefined (no-op). */
function lazy<T>(create: () => T): () => T | undefined {
  let instrument: T | undefined;
  return () => {
    if (instrument) return instrument;
    if (!installed) return undefined;
    return (instrument = create());
  };
}

const httpHistogram = lazy(() =>
  getMeter().createHistogram('nexuscore.http.server.request.duration', {
    description: 'Inbound HTTP request duration by route template and status class',
    unit: 's',
    advice: { explicitBucketBoundaries: [...HTTP_DURATION_BUCKETS_S] },
  }),
);

/** Minimal structural types so this package needs no Express dependency. */
interface MetricsRequest {
  method: string;
  baseUrl?: string;
  route?: { path?: unknown };
}
interface MetricsResponse {
  statusCode: number;
  once(event: 'finish' | 'close', listener: () => void): unknown;
}

/** Route template (`/api/v1/orgs/:orgId/members`); `unmatched` when no route handled the request (404 scans). */
export function routeTemplate(req: MetricsRequest): string {
  const path = req.route?.path;
  return typeof path === 'string' ? `${req.baseUrl ?? ''}${path}` : 'unmatched';
}

/** Express/Nest middleware: one histogram record per finished request. Overhead: one hrtime pair + one record. */
export function httpMetricsMiddleware() {
  return (req: MetricsRequest, res: MetricsResponse, next: () => void): void => {
    const started = process.hrtime.bigint();
    let done = false;
    const record = () => {
      if (done) return;
      done = true;
      httpHistogram()?.record(Number(process.hrtime.bigint() - started) / 1e9, {
        'http.request.method': req.method,
        'http.route': routeTemplate(req),
        status_class: statusClass(res.statusCode),
      });
    };
    res.once('finish', record);
    res.once('close', record);
    next();
  };
}

/**
 * Registers a gauge whose value(s) are read lazily at each export. The collector callback must be cheap and
 * must not throw (errors are swallowed so a failing probe never breaks the export of other metrics).
 */
export function observableGauge(
  name: string,
  options: { description: string; unit?: string },
  collect: (observe: (value: number, attributes?: Attributes) => void) => void | Promise<void>,
): ObservableGauge {
  const gauge = getMeter().createObservableGauge(name, options);
  gauge.addCallback(async (result: ObservableResult) => {
    try {
      await collect((value, attributes) => result.observe(value, attributes));
    } catch {
      /* skip this sample */
    }
  });
  return gauge;
}

/** `nexuscore.process.uptime` (s): lets alerts detect a service that stopped reporting. */
export function registerProcessMetrics(): void {
  observableGauge('nexuscore.process.uptime', { description: 'Process uptime', unit: 's' }, (observe) =>
    observe(process.uptime()),
  );
}

export interface CounterLike {
  add(value: number, attributes?: Attributes): void;
}

/** Counter on the global meter (no-op until the provider is installed). */
export function createCounter(name: string, description: string, unit = '1'): CounterLike {
  const counter = lazy(() => getMeter().createCounter(name, { description, unit }));
  return { add: (value, attributes) => counter()?.add(value, attributes) };
}
