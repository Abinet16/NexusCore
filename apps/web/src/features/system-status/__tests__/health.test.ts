import { ApiError } from '@/lib/api-client';

import { fetchReadiness } from '../health';

const respond = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('fetchReadiness', () => {
  it('returns the report for 200 and for 503 (down still carries checks)', async () => {
    const up = { status: 'ok', checks: { db: { status: 'up', latencyMs: 2 } } };
    expect(await fetchReadiness('core', { fetch: respond(200, up) })).toEqual(up);
    const down = { status: 'down', checks: { db: { status: 'down', error: 'timeout' } } };
    expect(await fetchReadiness('billing', { fetch: respond(503, down) })).toEqual(down);
  });

  it('throws DEPENDENCY_UNAVAILABLE when the proxy cannot reach the service', async () => {
    const error = await fetchReadiness('billing', { fetch: respond(500, { message: 'Internal Server Error' }) }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE', status: 500 });
  });
});
