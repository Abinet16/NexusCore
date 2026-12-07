import { Writable } from 'node:stream';

import { trace } from '@opentelemetry/api';

import { createLogger, REDACTION_CENSOR } from '../logger.js';
import { initTelemetry, shutdownTelemetry } from '../tracing.js';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      cb();
    },
  });
  return { lines, destination };
}

describe('createLogger', () => {
  beforeAll(() => {
    initTelemetry({
      serviceName: 'test',
      spanProcessors: [new SimpleSpanProcessor({ exporter: new InMemorySpanExporter() })],
    });
  });
  afterAll(() => shutdownTelemetry());

  it('emits JSON with service, level label and context fields', () => {
    const { lines, destination } = capture();
    const logger = createLogger({
      service: 'core-api',
      destination,
      context: () => ({ requestId: 'req-1', organizationId: 'org-1' }),
    });
    logger.info({ event: 'x' }, 'hello');
    expect(lines[0]).toMatchObject({
      service: 'core-api',
      level: 'info',
      msg: 'hello',
      requestId: 'req-1',
      organizationId: 'org-1',
      event: 'x',
    });
  });

  it('redacts secrets, tokens, cookies and authorization headers at any of the first levels', () => {
    const { lines, destination } = capture();
    const logger = createLogger({ service: 'core-api', destination });
    logger.info({
      password: 'p',
      body: { token: 't', nested: { secret: 's', ok: 1 } },
      req: { headers: { authorization: 'Service abc', cookie: 'sid=1', 'user-agent': 'jest' } },
      cookieHeader: 'a=b',
      config: { SERVICE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----' },
    });
    const line = lines[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(line.password).toBe(REDACTION_CENSOR);
    expect(line.body.token).toBe(REDACTION_CENSOR);
    expect(line.body.nested.secret).toBe(REDACTION_CENSOR);
    expect(line.body.nested.ok).toBe(1);
    expect(line.req.headers.authorization).toBe(REDACTION_CENSOR);
    expect(line.req.headers.cookie).toBe(REDACTION_CENSOR);
    expect(line.req.headers['user-agent']).toBe('jest');
    expect(line.cookieHeader).toBe(REDACTION_CENSOR);
    expect(line.config.SERVICE_PRIVATE_KEY).toBe(REDACTION_CENSOR);
  });

  it('adds traceId/spanId of the active span', () => {
    const { lines, destination } = capture();
    const logger = createLogger({ service: 'core-api', destination });
    trace.getTracer('t').startActiveSpan('op', (span) => {
      logger.info('inside');
      span.end();
      expect(lines[0]).toMatchObject({ traceId: span.spanContext().traceId, spanId: span.spanContext().spanId });
    });
  });
});
