import { EventEmitter } from 'node:events';

import {
  AggregationTemporality,
  InMemoryMetricExporter,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';

import { createCounter, httpMetricsMiddleware, observableGauge, routeTemplate, statusClass } from '../metrics.js';
import { initTelemetry, shutdownTelemetry } from '../tracing.js';

describe('metrics helpers', () => {
  it('maps status codes to classes', () => {
    expect([200, 204, 301, 404, 503, 0, 700].map(statusClass)).toEqual([
      '2xx',
      '2xx',
      '3xx',
      '4xx',
      '5xx',
      'unknown',
      'unknown',
    ]);
  });

  it('uses the route template, never the concrete URL', () => {
    expect(routeTemplate({ method: 'GET', baseUrl: '', route: { path: '/api/v1/orgs/:orgId/members' } })).toBe(
      '/api/v1/orgs/:orgId/members',
    );
    expect(routeTemplate({ method: 'GET', baseUrl: '/api', route: { path: '/x' } })).toBe('/api/x');
    expect(routeTemplate({ method: 'GET' })).toBe('unmatched');
    expect(routeTemplate({ method: 'GET', route: { path: /regex/ } })).toBe('unmatched');
  });
});

describe('metrics pipeline', () => {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 3_600_000 });
  beforeAll(() => {
    initTelemetry({ serviceName: 'metrics-test', metricReaders: [reader] });
  });
  afterAll(() => shutdownTelemetry());

  const collect = async () => {
    exporter.reset();
    await reader.forceFlush();
    return exporter.getMetrics().flatMap((rm) => rm.scopeMetrics.flatMap((s) => s.metrics));
  };

  it('records one histogram point per request with route template and status class', async () => {
    const mw = httpMetricsMiddleware();
    const run = (statusCode: number, route?: string) => {
      const res = Object.assign(new EventEmitter(), { statusCode });
      mw({ method: 'GET', ...(route ? { route: { path: route } } : {}) }, res as never, () => undefined);
      res.emit('finish');
      res.emit('close'); // must not double count
    };
    run(200, '/health/ready');
    run(500, '/api/v1/x/:id');
    run(404);

    const metric = (await collect()).find((m) => m.descriptor.name === 'nexuscore.http.server.request.duration');
    expect(metric?.descriptor.unit).toBe('s');
    const points = metric!.dataPoints as { attributes: Record<string, string>; value: { count: number } }[];
    expect(points.map((p) => [p.attributes['http.route'], p.attributes.status_class, p.value.count]).sort()).toEqual([
      ['/api/v1/x/:id', '5xx', 1],
      ['/health/ready', '2xx', 1],
      ['unmatched', '4xx', 1],
    ]);
  });

  it('exports counters and lazily-read gauges; a failing gauge callback does not break collection', async () => {
    createCounter('nexuscore.test.events', 'test').add(2, { outcome: 'ok' });
    observableGauge('nexuscore.test.depth', { description: 'test' }, (observe) => observe(7, { queue: 'q' }));
    observableGauge('nexuscore.test.broken', { description: 'test' }, () => {
      throw new Error('boom');
    });
    const metrics = await collect();
    const byName = (n: string) => metrics.find((m) => m.descriptor.name === n);
    expect((byName('nexuscore.test.events')!.dataPoints[0] as { value: number }).value).toBe(2);
    expect((byName('nexuscore.test.depth')!.dataPoints[0] as { value: number }).value).toBe(7);
    expect(byName('nexuscore.test.broken')?.dataPoints ?? []).toHaveLength(0);
    expect(byName('nexuscore.process.uptime')).toBeDefined();
  });
});
