import { SpanKind, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';

import {
  contextFromTraceparent,
  currentTraceparent,
  injectTraceHeaders,
  isValidTraceparent,
  runInConsumerSpan,
  runUntraced,
  withJobTrace,
} from '../propagation.js';
import { initTelemetry, shutdownTelemetry } from '../tracing.js';

describe('trace-context propagation', () => {
  const exporter = new InMemorySpanExporter();
  beforeAll(() => {
    initTelemetry({ serviceName: 'test', spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  });
  afterAll(() => shutdownTelemetry());

  it('returns null outside of a span', () => {
    expect(currentTraceparent()).toBeNull();
    expect(withJobTrace({ a: 1 })).toEqual({ a: 1, traceparent: null });
  });

  it('captures the active traceparent for headers, outbox rows and job data', () => {
    trace.getTracer('t').startActiveSpan('producer', (span) => {
      const tp = currentTraceparent();
      expect(isValidTraceparent(tp)).toBe(true);
      expect(tp).toContain(span.spanContext().traceId);
      expect(injectTraceHeaders({} as Record<string, string>).traceparent).toBe(tp);
      expect(withJobTrace({ id: 'x' }, { requestId: 'r' })).toEqual({ id: 'x', requestId: 'r', traceparent: tp });
      span.end();
    });
  });

  it('continues the producer trace in a consumer span (parent + link)', async () => {
    let producerTraceId = '';
    let traceparent: string | null = null;
    trace.getTracer('t').startActiveSpan('producer', (span) => {
      producerTraceId = span.spanContext().traceId;
      traceparent = currentTraceparent();
      span.end();
    });
    exporter.reset();
    const result = await runInConsumerSpan({ name: 'consume', traceparent }, async () => 42);
    expect(result).toBe(42);
    const [consumer] = exporter.getFinishedSpans();
    expect(consumer?.name).toBe('consume');
    expect(consumer?.kind).toBe(SpanKind.CONSUMER);
    expect(consumer?.spanContext().traceId).toBe(producerTraceId);
    expect(consumer?.links).toHaveLength(1);
  });

  it('ignores invalid traceparents', () => {
    expect(isValidTraceparent('00-00000000000000000000000000000000-0000000000000000-01')).toBe(false);
    expect(isValidTraceparent('garbage')).toBe(false);
    expect(trace.getSpanContext(contextFromTraceparent('garbage'))).toBeUndefined();
  });

  it('runUntraced suppresses spans, but a consumer span continuing a producer trace is still recorded', async () => {
    exporter.reset();
    const producer = trace.getTracer('t').startSpan('producer');
    const tp = `00-${producer.spanContext().traceId}-${producer.spanContext().spanId}-01`;
    producer.end();
    await runUntraced(async () => {
      trace.getTracer('t').startSpan('poll-query').end();
      await runInConsumerSpan({ name: 'publish', traceparent: tp }, async () => {
        trace.getTracer('t').startSpan('child').end();
      });
    });
    const names = exporter.getFinishedSpans().map((s) => s.name);
    expect(names).not.toContain('poll-query');
    expect(names).toEqual(expect.arrayContaining(['producer', 'publish', 'child']));
  });
});
