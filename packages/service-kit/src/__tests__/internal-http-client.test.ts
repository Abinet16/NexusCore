import { trace } from '@opentelemetry/api';
import { initTelemetry, shutdownTelemetry } from '@nexuscore/observability';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';

import { RequestContext } from '../context/request-context.js';
import { AppException } from '../http/app-exception.js';
import { CircuitBreaker } from '../internal-http/circuit-breaker.js';
import { InternalCallError, InternalHttpClient } from '../internal-http/internal-http-client.js';
import { parseTrustedKeys } from '../service-auth/keys.js';
import { MemoryReplayStore } from '../service-auth/replay-store.js';
import { ServiceTokenSigner, ServiceTokenVerifier } from '../service-auth/service-token.js';
import { makeKey, trustedKeysJson } from './helpers.js';

const coreKey = makeKey();
const signer = new ServiceTokenSigner('core-api', coreKey.privateKey);
const billingVerifier = new ServiceTokenVerifier({
  audience: 'billing-service',
  trustedKeys: parseTrustedKeys(trustedKeysJson({ 'core-api': coreKey })),
  replayStore: new MemoryReplayStore(),
});

type Call = { url: string; init: RequestInit };
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function client(
  responses: (Response | Error | (() => Promise<Response>))[],
  opts: Partial<ConstructorParameters<typeof InternalHttpClient>[0]> = {},
) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next();
    return next;
  }) as unknown as typeof fetch;
  const c = new InternalHttpClient({
    signer,
    target: 'billing-service',
    baseUrl: 'http://billing:4200/',
    fetch: fetchImpl,
    ...opts,
  });
  return { c, calls };
}

describe('InternalHttpClient', () => {
  beforeAll(() =>
    initTelemetry({
      serviceName: 't',
      spanProcessors: [new SimpleSpanProcessor({ exporter: new InMemorySpanExporter() })],
    }),
  );
  afterAll(() => shutdownTelemetry());

  it('signs the call (verifiable by the target), forwards request id + traceparent, unwraps { data }', async () => {
    const { c, calls } = client([json(200, { data: { pong: true } })]);
    const result = await RequestContext.run({ requestId: 'req-abcdefgh' }, () =>
      trace.getTracer('t').startActiveSpan('caller', async (span) => {
        const r = await c.get<{ pong: boolean }>('/ping', ['entitlements:read']);
        span.end();
        return r;
      }),
    );
    expect(result).toEqual({ pong: true });
    expect(calls[0]!.url).toBe('http://billing:4200/internal/v1/ping');
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers['x-request-id']).toBe('req-abcdefgh');
    expect(headers.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    const [scheme, token] = headers.authorization!.split(' ');
    expect(scheme).toBe('Service');
    const { claims } = await billingVerifier.verify(token!);
    expect(claims).toMatchObject({ iss: 'core-api', aud: 'billing-service', scope: ['entitlements:read'] });
  });

  it('uses the ADR-0014 timeout for the caller→target pair', () => {
    expect((client([]).c as unknown as { timeoutMs: number }).timeoutMs).toBe(800);
  });

  it('retries an idempotent GET once on 5xx / transport error, with a fresh token each time', async () => {
    const { c, calls } = client([json(503, {}), json(200, { data: 1 })]);
    await expect(c.get('/x')).resolves.toBe(1);
    expect(calls).toHaveLength(2);
    const auth = calls.map((k) => (k.init.headers as Record<string, string>).authorization);
    expect(auth[0]).not.toBe(auth[1]);
  });

  it('does not retry non-idempotent POSTs and maps failures to 503 DEPENDENCY_UNAVAILABLE', async () => {
    const { c, calls } = client([new TypeError('fetch failed')]);
    const error = await c
      .post('/accounts/1/ensure', { organizationName: 'x' }, ['accounts:write'])
      .catch((e: unknown) => e);
    expect(calls).toHaveLength(1);
    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).code).toBe('DEPENDENCY_UNAVAILABLE');
    expect((error as AppException).meta).toEqual({ dependency: 'billing-service' });
  });

  it('times out slow calls', async () => {
    const slow = () =>
      new Promise<Response>((_, reject) =>
        setTimeout(() => reject(Object.assign(new Error('t'), { name: 'TimeoutError' })), 5),
      );
    const { c } = client([slow, slow], { timeoutMs: 1 });
    await expect(c.get('/x')).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  });

  it('surfaces remote 4xx error envelopes as InternalCallError (no retry)', async () => {
    const { c, calls } = client([
      json(401, { error: { code: 'SERVICE_UNAUTHORIZED', message: 'nope', requestId: 'r' } }),
    ]);
    const error = await c.get('/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InternalCallError);
    expect(error).toMatchObject({ status: 401, code: 'SERVICE_UNAUTHORIZED' });
    expect(calls).toHaveLength(1);
  });

  it('opens the circuit after 5 failures and fails fast', async () => {
    const failures = Array.from({ length: 6 }, () => new TypeError('fetch failed'));
    const { c, calls } = client(failures, { retries: 0 });
    for (let i = 0; i < 5; i++) await c.get('/x').catch(() => undefined);
    expect(c.breaker.state).toBe('open');
    await expect(c.get('/x')).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    expect(calls).toHaveLength(5);
  });
});

describe('CircuitBreaker', () => {
  it('closed → open → half-open (one trial) → closed / re-open', () => {
    let t = 0;
    const b = new CircuitBreaker({ failureThreshold: 2, windowMs: 1000, halfOpenAfterMs: 500, now: () => t });
    b.onFailure();
    t = 2000; // first failure leaves the window
    b.onFailure();
    expect(b.state).toBe('closed');
    b.onFailure();
    expect(b.state).toBe('open');
    expect(b.tryAcquire()).toBe(false);
    t += 500;
    expect(b.state).toBe('half_open');
    expect(b.tryAcquire()).toBe(true);
    expect(b.tryAcquire()).toBe(false); // only one trial
    b.onFailure();
    expect(b.state).toBe('open');
    t += 500;
    expect(b.tryAcquire()).toBe(true);
    b.onSuccess();
    expect(b.state).toBe('closed');
  });
});
