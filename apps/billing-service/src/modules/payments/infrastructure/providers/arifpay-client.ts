/** Minimal ArifPay REST client over Node fetch (JSON, x-arifpay-key header). No SDK; secrets are never logged. */
import { AppException } from '@nexuscore/service-kit';

export type FetchLike = typeof fetch;

export interface ArifPayClientOptions {
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

const unavailable = (message: string, cause?: unknown) =>
  new AppException('PAYMENT_PROVIDER_ERROR', message, { cause });

export class ArifPayClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly apiKey: string;

  constructor(opts: ArifPayClientOptions) {
    this.apiKey = opts.apiKey;
    this.baseUrl = opts.baseUrl ?? 'https://gateway.arifpay.net/api';
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>('GET', path);
  }

  post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    return this.request<T>('POST', path, JSON.stringify(body));
  }

  /** Timeouts, network errors, 5xx and any ArifPay error map to PAYMENT_PROVIDER_ERROR (502). */
  private async request<T>(method: 'GET' | 'POST', path: string, body?: string): Promise<T> {
    const headers: Record<string, string> = { 'x-arifpay-key': this.apiKey, Accept: 'application/json' };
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
        new Error(`arifpay http ${res.status}`),
      );
    try {
      return (await res.json()) as T;
    } catch (err) {
      throw unavailable('The payment provider returned an invalid response.', err);
    }
  }
}
