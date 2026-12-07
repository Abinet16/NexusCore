/**
 * W3C trace-context helpers for the places auto-instrumentation cannot reach:
 *   * outbox rows (`outbox_events.traceparent`, ADR-0015) — capture at write time,
 *   * BullMQ job data (`traceparent`, `requestId?`, `organizationId?` — ARCHITECTURE §9),
 *   * consumers/processors — continue the producer's trace (child span + link).
 */
import {
  type Context,
  context,
  type Link,
  propagation,
  ROOT_CONTEXT,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import { suppressTracing } from '@opentelemetry/core';

export const TRACER_NAME = '@nexuscore/observability';

const TRACEPARENT_RE = /^[\da-f]{2}-[\da-f]{32}-[\da-f]{16}-[\da-f]{2}$/;

export const isValidTraceparent = (value: unknown): value is string =>
  typeof value === 'string' && TRACEPARENT_RE.test(value) && !/^[\da-f]{2}-0{32}-/.test(value);

/** Adds `traceparent` (and `tracestate`/`baggage` when present) for the active context. */
export function injectTraceHeaders<T extends Record<string, string>>(headers: T, ctx: Context = context.active()): T {
  propagation.inject(ctx, headers);
  return headers;
}

/** The active context's `traceparent`, or `null` when there is no valid span context. */
export function currentTraceparent(ctx: Context = context.active()): string | null {
  const carrier: Record<string, string> = {};
  propagation.inject(ctx, carrier);
  return isValidTraceparent(carrier.traceparent) ? carrier.traceparent : null;
}

/** Context whose remote parent is `traceparent` (ROOT_CONTEXT-based when invalid/missing). */
export function contextFromTraceparent(traceparent: string | null | undefined, base: Context = ROOT_CONTEXT): Context {
  if (!isValidTraceparent(traceparent)) return base;
  return propagation.extract(base, { traceparent });
}

/** Trace metadata every job payload carries (ARCHITECTURE §9). */
export interface JobTraceData {
  traceparent: string | null;
  requestId?: string;
  organizationId?: string | null;
}

/** Adds the current `traceparent` to job data (does not overwrite an explicit value). */
export function withJobTrace<T extends object>(
  data: T,
  extra: Omit<JobTraceData, 'traceparent'> = {},
): T & JobTraceData {
  const existing = (data as Partial<JobTraceData>).traceparent;
  return { ...extra, ...data, traceparent: existing ?? currentTraceparent() };
}

export interface ConsumerSpanOptions {
  /** Span name, e.g. `events.billing process organization.created`. */
  name: string;
  /** Producer trace (outbox row / job data). */
  traceparent?: string | null;
  attributes?: Record<string, string | number | boolean>;
  kind?: SpanKind;
}

/**
 * Runs `fn` inside a CONSUMER span that continues the producer's trace (parent = traceparent) and also
 * links to it, so the relay → consumer path shows as one trace in Jaeger.
 */
export async function runInConsumerSpan<T>(options: ConsumerSpanOptions, fn: (span: Span) => Promise<T>): Promise<T> {
  const tracer = trace.getTracer(TRACER_NAME);
  const parent = contextFromTraceparent(options.traceparent);
  const parentSpanContext = trace.getSpanContext(parent);
  const links: Link[] = parentSpanContext ? [{ context: parentSpanContext }] : [];
  return tracer.startActiveSpan(
    options.name,
    {
      kind: options.kind ?? SpanKind.CONSUMER,
      links,
      ...(options.attributes ? { attributes: options.attributes } : {}),
    },
    parent,
    async (span) => {
      try {
        const result = await fn(span);
        span.setStatus({ code: SpanStatusCode.OK });
        return result;
      } catch (error) {
        span.recordException(error as Error);
        span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

/**
 * Runs `fn` with tracing suppressed (no spans from auto-instrumentation such as Prisma/ioredis).
 * For high-frequency polling (outbox relay every second) that would otherwise flood the trace backend.
 * Spans started explicitly from another context (e.g. {@link runInConsumerSpan} with a producer
 * `traceparent`, which is ROOT_CONTEXT-based) are still recorded.
 */
export function runUntraced<T>(fn: () => Promise<T>): Promise<T> {
  return context.with(suppressTracing(context.active()), fn);
}
