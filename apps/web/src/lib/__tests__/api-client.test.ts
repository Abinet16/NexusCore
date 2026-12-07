import { ApiError, createApiClient } from '../api-client';

type Call = { url: string; init: RequestInit };

function mockFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

describe('api-client', () => {
  it('prefixes /api/v1, encodes query params and unwraps { data }', async () => {
    const { fetchImpl, calls } = mockFetch(200, { data: { id: 'o1' } });
    const client = createApiClient({ fetch: fetchImpl });
    const result = await client.get<{ id: string }>('/orgs/o1', { query: { a: 1, b: ['x', 'y'], c: undefined } });
    expect(result).toEqual({ id: 'o1' });
    expect(calls[0]!.url).toBe('/api/v1/orgs/o1?a=1&b=x&b=y');
    expect(calls[0]!.init.credentials).toBe('same-origin');
  });

  it('sends JSON bodies with Idempotency-Key and If-Match', async () => {
    const { fetchImpl, calls } = mockFetch(201, { data: { ok: true } });
    await createApiClient({ fetch: fetchImpl }).post(
      '/orgs',
      { name: 'Acme' },
      { idempotencyKey: 'k-1', ifMatch: 'W/"3"' },
    );
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.body).toBe('{"name":"Acme"}');
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['Idempotency-Key']).toBe('k-1');
    expect(headers['If-Match']).toBe('W/"3"');
  });

  it('returns the full list envelope', async () => {
    const page = { data: [{ id: 1 }], meta: { pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 } } };
    const { fetchImpl } = mockFetch(200, page);
    expect(await createApiClient({ fetch: fetchImpl }).list('/orgs')).toEqual(page);
  });

  it('maps the error envelope to ApiError', async () => {
    const { fetchImpl } = mockFetch(403, {
      error: {
        code: 'PERMISSION_DENIED',
        message: 'Missing permission',
        details: [{ code: 'missing', message: 'members.manage' }],
        requestId: 'req-123',
      },
    });
    const error = await createApiClient({ fetch: fetchImpl })
      .get('/orgs/o1/members')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 403, code: 'PERMISSION_DENIED', requestId: 'req-123', retryable: false });
    expect((error as ApiError).details).toHaveLength(1);
  });

  it('classifies non-envelope gateway errors and network failures as retryable', async () => {
    const { fetchImpl } = mockFetch(502, { oops: true }, { 'X-Request-Id': 'r-9' });
    await expect(createApiClient({ fetch: fetchImpl }).get('/x')).rejects.toMatchObject({
      status: 502,
      code: 'INTERNAL_ERROR',
      requestId: 'r-9',
      retryable: true,
    });
    const offline = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(createApiClient({ fetch: offline }).get('/x')).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
      retryable: true,
    });
  });
});
