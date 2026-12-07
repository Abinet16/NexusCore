/**
 * InternalHttpClient (ADR-0014): calls another NexusCore service's `/internal/v1/*` API.
 *
 *   * signs every attempt with a fresh service token (new `jti`; scopes per call),
 *   * forwards `X-Request-Id` and W3C `traceparent` (OTel undici instrumentation adds the client span),
 *   * per-target timeout (INTERNAL_CALL_TIMEOUTS_MS), 1 retry for idempotent calls on transport/5xx,
 *   * circuit breaker per client (5 failures / 10 s → open, half-open after 15 s),
 *   * unwraps `{ data }`; remote `{ error }` 4xx → {@link InternalCallError};
 *     transport failure / timeout / 5xx / open breaker → AppException 503 DEPENDENCY_UNAVAILABLE.
 */
import {
  type ApiErrorBody,
  type ErrorCode,
  HEADERS,
  INTERNAL_BASE_PATH,
  INTERNAL_CALL_TIMEOUTS_MS,
  type InternalScope,
  type ServiceName,
} from '@nexuscore/contracts';
import { injectTraceHeaders, type Logger } from '@nexuscore/observability';

import { RequestContext } from '../context/request-context.js';
import { AppException } from '../http/app-exception.js';
import type { ServiceTokenSigner } from '../service-auth/service-token.js';
import { CircuitBreaker, type CircuitBreakerOptions, DEFAULT_BREAKER } from './circuit-breaker.js';

export interface InternalHttpClientOptions {
  signer: ServiceTokenSigner;
  target: ServiceName;
  /** e.g. http://127.0.0.1:4200 (BILLING_INTERNAL_URL). */
  baseUrl: string;
  timeoutMs?: number;
  /** Retries for idempotent requests (default 1). */
  retries?: number;
  breaker?: Partial<Omit<CircuitBreakerOptions, 'now'>>;
  logger?: Logger;
  fetch?: typeof fetch;
}

export interface InternalRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path below INTERNAL_BASE_PATH, e.g. `/entitlements/123` (or a full `/internal/v1/...` path). */
  path: string;
  scope?: readonly InternalScope[];
  body?: unknown;
  /** Defaults to true for GET. Only idempotent requests are retried. */
  idempotent?: boolean;
}

/** The remote service answered with a non-5xx error envelope. */
export class InternalCallError extends Error {
  constructor(
    readonly target: ServiceName,
    readonly status: number,
    readonly code: ErrorCode | 'UNKNOWN',
    message: string,
  ) {
    super(`${target} responded ${status} ${code}: ${message}`);
    this.name = 'InternalCallError';
  }
}

class TransientError extends Error {}

export class InternalHttpClient {
  readonly breaker: CircuitBreaker;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: InternalHttpClientOptions) {
    const key = `${options.signer.issuer}->${options.target}` as keyof typeof INTERNAL_CALL_TIMEOUTS_MS;
    this.timeoutMs = options.timeoutMs ?? INTERNAL_CALL_TIMEOUTS_MS[key] ?? 1000;
    this.retries = options.retries ?? 1;
    this.breaker = new CircuitBreaker({ ...DEFAULT_BREAKER, ...(options.breaker ?? {}) });
    this.fetchImpl = options.fetch ?? fetch;
  }

  get target(): ServiceName {
    return this.options.target;
  }

  get<T>(path: string, scope: readonly InternalScope[] = []): Promise<T> {
    return this.request<T>({ method: 'GET', path, scope });
  }

  post<T>(
    path: string,
    body: unknown,
    scope: readonly InternalScope[] = [],
    opts: { idempotent?: boolean } = {},
  ): Promise<T> {
    return this.request<T>({ method: 'POST', path, body, scope, idempotent: opts.idempotent ?? false });
  }

  async request<T>(req: InternalRequest): Promise<T> {
    const idempotent = req.idempotent ?? req.method === 'GET';
    const attempts = 1 + (idempotent ? this.retries : 0);
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (!this.breaker.tryAcquire()) throw this.unavailable('circuit_open');
      try {
        const result = await this.once<T>(req);
        this.breaker.onSuccess();
        return result;
      } catch (error) {
        if (error instanceof InternalCallError) {
          this.breaker.onSuccess(); // the dependency is healthy, the request was refused
          throw error;
        }
        this.breaker.onFailure();
        lastError = error;
        this.options.logger?.warn(
          { target: this.options.target, path: req.path, attempt, err: error instanceof Error ? error.message : error },
          'internal call failed',
        );
      }
    }
    throw this.unavailable(lastError instanceof Error ? lastError.message : 'unknown');
  }

  private url(path: string): string {
    const full = path.startsWith(INTERNAL_BASE_PATH)
      ? path
      : `${INTERNAL_BASE_PATH}${path.startsWith('/') ? '' : '/'}${path}`;
    return `${this.options.baseUrl.replace(/\/+$/, '')}${full}`;
  }

  private async once<T>(req: InternalRequest): Promise<T> {
    const token = this.options.signer.sign({ aud: this.options.target, scope: req.scope ?? [] });
    const headers: Record<string, string> = {
      authorization: `${HEADERS.SERVICE_AUTHORIZATION_SCHEME} ${token}`,
      accept: 'application/json',
    };
    const requestId = RequestContext.requestId();
    if (requestId) headers[HEADERS.REQUEST_ID.toLowerCase()] = requestId;
    injectTraceHeaders(headers);
    let body: string | undefined;
    if (req.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(req.body);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(this.url(req.path), {
        method: req.method,
        headers,
        ...(body !== undefined ? { body } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      throw new TransientError(
        name === 'TimeoutError' ? `timeout after ${this.timeoutMs} ms` : `transport: ${String(error)}`,
      );
    }

    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (response.status >= 500) throw new TransientError(`${this.options.target} responded ${response.status}`);
    if (!response.ok) {
      const err = (parsed as Partial<ApiErrorBody> | undefined)?.error;
      throw new InternalCallError(
        this.options.target,
        response.status,
        err?.code ?? 'UNKNOWN',
        err?.message ?? response.statusText,
      );
    }
    if (response.status === 204 || parsed === undefined) return undefined as T;
    return (parsed as { data: T }).data;
  }

  private unavailable(reason: string): AppException {
    return new AppException('DEPENDENCY_UNAVAILABLE', DEFAULT_UNAVAILABLE, {
      meta: { dependency: this.options.target },
      cause: reason,
    });
  }
}

const DEFAULT_UNAVAILABLE = 'A required service is temporarily unavailable.';
