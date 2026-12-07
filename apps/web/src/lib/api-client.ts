/**
 * Typed same-origin API client (docs/API-CONTRACTS.md §2–§3). The browser only talks to the web
 * origin; Next.js rewrites route `/api/**` to core-api or billing-service (ARCHITECTURE §6.1).
 * Success bodies are `{ data }` / `{ data, meta }` envelopes; errors are `{ error }` envelopes and are
 * thrown as {@link ApiError}.
 */
import {
  API_BASE_PATH,
  type ApiErrorBody,
  type ApiErrorDetail,
  type ApiListResponse,
  type ApiResponse,
  ERROR_CODES,
  type ErrorCode,
  HEADERS,
} from '@nexuscore/contracts';

export type ClientErrorCode = ErrorCode | 'NETWORK_ERROR' | 'INVALID_RESPONSE';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ClientErrorCode,
    message: string,
    readonly requestId: string | null = null,
    readonly details: ApiErrorDetail[] = [],
    readonly meta: Record<string, string | number | boolean | null> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** 4xx (except 408/429) are caller errors — retrying cannot help. */
  get retryable(): boolean {
    return this.status === 0 || this.status >= 500 || this.status === 408 || this.status === 429;
  }
}

export type QueryValue = string | number | boolean | null | undefined;

export interface RequestOptions {
  query?: Record<string, QueryValue | QueryValue[]>;
  body?: unknown;
  headers?: Record<string, string>;
  /** Sent as `Idempotency-Key` (required by API-CONTRACTS on money-moving / create endpoints). */
  idempotencyKey?: string;
  /** Sent as `If-Match` for optimistic concurrency. */
  ifMatch?: string;
  signal?: AbortSignal;
}

export interface ApiClientOptions {
  /** '' (same origin) in the browser; absolute web origin for server-side calls. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

const isErrorCode = (value: unknown): value is ErrorCode =>
  typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value);

function buildUrl(baseUrl: string, path: string, query?: RequestOptions['query']): string {
  const full = path.startsWith('/api/') ? path : `${API_BASE_PATH}${path.startsWith('/') ? '' : '/'}${path}`;
  const params = new URLSearchParams();
  for (const [key, raw] of Object.entries(query ?? {})) {
    for (const value of Array.isArray(raw) ? raw : [raw]) {
      if (value !== undefined && value !== null) params.append(key, String(value));
    }
  }
  const qs = params.toString();
  return `${baseUrl}${full}${qs ? `?${qs}` : ''}`;
}

async function parseError(res: Response): Promise<ApiError> {
  const requestId = res.headers.get(HEADERS.REQUEST_ID);
  let body: Partial<ApiErrorBody> | null = null;
  try {
    body = (await res.json()) as Partial<ApiErrorBody>;
  } catch {
    // non-JSON error (proxy / gateway)
  }
  const error = body?.error;
  if (error && isErrorCode(error.code)) {
    return new ApiError(
      res.status,
      error.code,
      error.message,
      error.requestId ?? requestId,
      error.details ?? [],
      error.meta ?? {},
    );
  }
  const code: ClientErrorCode =
    res.status === 503 ? 'DEPENDENCY_UNAVAILABLE' : res.status >= 500 ? 'INTERNAL_ERROR' : 'INVALID_RESPONSE';
  return new ApiError(res.status, code, `Request failed with status ${res.status}`, requestId);
}

export function createApiClient(options: ApiClientOptions = {}) {
  const baseUrl = options.baseUrl ?? '';
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  async function raw(method: string, path: string, opts: RequestOptions = {}): Promise<unknown> {
    const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.idempotencyKey) headers[HEADERS.IDEMPOTENCY_KEY] = opts.idempotencyKey;
    if (opts.ifMatch) headers[HEADERS.IF_MATCH] = opts.ifMatch;

    let res: Response;
    try {
      res = await doFetch(buildUrl(baseUrl, path, opts.query), {
        method,
        headers,
        credentials: 'same-origin',
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      throw new ApiError(0, 'NETWORK_ERROR', 'The server could not be reached.');
    }
    if (!res.ok) throw await parseError(res);
    if (res.status === 204) return undefined;
    try {
      return await res.json();
    } catch {
      throw new ApiError(res.status, 'INVALID_RESPONSE', 'The server returned an invalid response.');
    }
  }

  async function data<T>(method: string, path: string, opts?: RequestOptions): Promise<T> {
    const body = (await raw(method, path, opts)) as ApiResponse<T> | undefined;
    return body?.data as T;
  }

  return {
    /** Unwrapped `{ data }`. */
    get: <T>(path: string, opts?: Omit<RequestOptions, 'body'>) => data<T>('GET', path, opts),
    post: <T>(path: string, body?: unknown, opts?: RequestOptions) => data<T>('POST', path, { ...opts, body }),
    put: <T>(path: string, body?: unknown, opts?: RequestOptions) => data<T>('PUT', path, { ...opts, body }),
    patch: <T>(path: string, body?: unknown, opts?: RequestOptions) => data<T>('PATCH', path, { ...opts, body }),
    delete: <T = void>(path: string, opts?: RequestOptions) => data<T>('DELETE', path, opts),
    /** Full `{ data, meta }` list envelope (pagination). */
    list: async <T>(path: string, opts?: Omit<RequestOptions, 'body'>) =>
      (await raw('GET', path, opts)) as ApiListResponse<T>,
    /** Non-enveloped JSON (e.g. `/api/health/*` probes). */
    raw: <T>(path: string, opts?: RequestOptions) => raw('GET', path, opts) as Promise<T>,
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

/** Browser / same-origin client. */
export const apiClient = createApiClient();
