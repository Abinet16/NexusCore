/** Minimal Stripe REST client over Node fetch (form-encoded). No SDK; secrets are never logged. */
import { AppException } from '@nexuscore/service-kit';

export type FetchLike = typeof fetch;

export interface StripeClientOptions {
  secretKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

/** Flattens nested objects to Stripe's bracket notation: `metadata[paymentId]=…`, `line_items[0][quantity]=1`. */
export const encodeForm = (
  value: Record<string, unknown>,
  prefix = '',
  out: URLSearchParams = new URLSearchParams(),
): URLSearchParams => {
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v))
      v.forEach((item, i) =>
        typeof item === 'object' && item !== null
          ? encodeForm(item as Record<string, unknown>, `${key}[${i}]`, out)
          : out.append(`${key}[${i}]`, String(item)),
      );
    else if (typeof v === 'object') encodeForm(v as Record<string, unknown>, key, out);
    else out.append(key, String(v));
  }
  return out;
};

const unavailable = (message: string, cause?: unknown) =>
  new AppException('PAYMENT_PROVIDER_ERROR', message, { cause });

export class StripeClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly secretKey: string;

  constructor(opts: StripeClientOptions) {
    this.secretKey = opts.secretKey;
    this.baseUrl = opts.baseUrl ?? 'https://api.stripe.com';
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  get<T>(path: string, query?: Record<string, unknown>): Promise<T> {
    const qs = query ? `?${encodeForm(query).toString()}` : '';
    return this.request<T>('GET', `${path}${qs}`);
  }

  post<T>(path: string, body: Record<string, unknown>, idempotencyKey?: string): Promise<T> {
    return this.request<T>('POST', path, encodeForm(body).toString(), idempotencyKey);
  }

  /** Timeouts, network errors, 5xx and any Stripe error map to PAYMENT_PROVIDER_ERROR (502). */
  private async request<T>(method: 'GET' | 'POST', path: string, body?: string, idempotencyKey?: string): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.secretKey}` };
    if (body !== undefined) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw unavailable(timedOut ? 'The payment provider timed out.' : 'The payment provider is unreachable.', err);
    }
    if (!res.ok)
      throw unavailable(
        `The payment provider rejected the request (${res.status}).`,
        new Error(`stripe http ${res.status}`),
      );
    try {
      return (await res.json()) as T;
    } catch (err) {
      throw unavailable('The payment provider returned an invalid response.', err);
    }
  }
}
