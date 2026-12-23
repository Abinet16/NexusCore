/** Minimal Chapa REST client over Node fetch (JSON, Bearer secret key). No SDK; secrets are never logged. */
import { AppException } from '@nexuscore/service-kit';

export type FetchLike = typeof fetch;

export interface ChapaClientOptions {
  secretKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

const unavailable = (message: string, cause?: unknown) =>
  new AppException('PAYMENT_PROVIDER_ERROR', message, { cause });

export class ChapaClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly secretKey: string;

  constructor(opts: ChapaClientOptions) {
    this.secretKey = opts.secretKey;
    this.baseUrl = opts.baseUrl ?? 'https://api.chapa.co/v1';
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>('GET', path);
  }

  post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    return this.request<T>('POST', path, JSON.stringify(body));
  }

  /** Timeouts, network errors, 5xx and any Chapa error map to PAYMENT_PROVIDER_ERROR (502). */
  private async request<T>(method: 'GET' | 'POST', path: string, body?: string): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.secretKey}`, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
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
        new Error(`chapa http ${res.status}`),
      );
    try {
      return (await res.json()) as T;
    } catch (err) {
      throw unavailable('The payment provider returned an invalid response.', err);
    }
  }
}
