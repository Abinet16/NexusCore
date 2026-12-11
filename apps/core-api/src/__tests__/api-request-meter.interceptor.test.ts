import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { AppException } from '@nexuscore/service-kit';
import { lastValueFrom, of } from 'rxjs';

import {
  API_REQUESTS_METER,
  ApiRequestMeterInterceptor,
} from '../modules/entitlements/interceptors/api-request-meter.interceptor.js';

const PERIOD = '2026-12-01T00:00:00.000Z';

function snapshot(feature: { hard: boolean; limit: number | null } = { hard: false, limit: null }) {
  return {
    response: {
      snapshot: { meterPeriods: { [API_REQUESTS_METER]: PERIOD }, features: { [API_REQUESTS_METER]: feature } },
    },
  };
}

function setup(opts: { type?: string; tenant?: unknown; resolve?: jest.Mock; exec?: jest.Mock } = {}) {
  const exec =
    opts.exec ??
    jest.fn().mockResolvedValue([
      [null, 1],
      [null, 1],
    ]);
  const chain = { incrby: jest.fn().mockReturnThis(), expire: jest.fn().mockReturnThis(), exec };
  const redis = { multi: jest.fn().mockReturnValue(chain) };
  const entitlements = { resolve: opts.resolve ?? jest.fn().mockResolvedValue(snapshot()) };
  const logger = { warn: jest.fn() };
  const interceptor = new ApiRequestMeterInterceptor(entitlements as never, redis as never, logger as never);
  const context = {
    getType: () => opts.type ?? 'http',
    switchToHttp: () => ({ getRequest: () => ({ tenant: opts.tenant }) }),
  } as unknown as ExecutionContext;
  const next: CallHandler = { handle: jest.fn(() => of('ok')) };
  return { interceptor, context, next, redis, chain, entitlements, logger };
}

const tenant = { organizationId: 'org-1', entitlementsVersion: 3 };

describe('ApiRequestMeterInterceptor', () => {
  it('increments meter.api_requests for tenant routes and passes the request through', async () => {
    const t = setup({ tenant });
    const out = await t.interceptor.intercept(t.context, t.next);
    await expect(lastValueFrom(out)).resolves.toBe('ok');
    expect(t.entitlements.resolve).toHaveBeenCalledWith('org-1', { mode: 'read', mirrorVersion: 3 });
    expect(t.chain.incrby).toHaveBeenCalledTimes(1);
    expect(t.chain.incrby).toHaveBeenCalledWith(expect.stringContaining('org-1'), 1);
    expect(t.chain.incrby.mock.calls[0][0]).toContain(API_REQUESTS_METER);
  });

  it('does not meter non-tenant routes or non-http contexts', async () => {
    const noTenant = setup({ tenant: undefined });
    await noTenant.interceptor.intercept(noTenant.context, noTenant.next);
    expect(noTenant.next.handle).toHaveBeenCalledTimes(1);
    expect(noTenant.entitlements.resolve).not.toHaveBeenCalled();
    expect(noTenant.redis.multi).not.toHaveBeenCalled();

    const rpc = setup({ type: 'rpc', tenant });
    await rpc.interceptor.intercept(rpc.context, rpc.next);
    expect(rpc.entitlements.resolve).not.toHaveBeenCalled();
    expect(rpc.redis.multi).not.toHaveBeenCalled();
  });

  it('never fails the request when entitlements resolution or redis fails', async () => {
    const a = setup({ tenant, resolve: jest.fn().mockRejectedValue(new Error('entitlements down')) });
    await expect(lastValueFrom(await a.interceptor.intercept(a.context, a.next))).resolves.toBe('ok');
    expect(a.logger.warn).toHaveBeenCalled();

    const b = setup({ tenant, exec: jest.fn().mockRejectedValue(new Error('redis down')) });
    await expect(lastValueFrom(await b.interceptor.intercept(b.context, b.next))).resolves.toBe('ok');
    expect(b.logger.warn).toHaveBeenCalled();
  });

  it('does not delay the request when metering hangs', async () => {
    const t = setup({ tenant, resolve: jest.fn(() => new Promise(() => undefined)) });
    const winner = await Promise.race([
      t.interceptor.intercept(t.context, t.next).then(() => 'proceeded'),
      new Promise((resolve) => setTimeout(() => resolve('delayed'), 200)),
    ]);
    expect(winner).toBe('proceeded');
  });

  it('only blocks with LIMIT_EXCEEDED for hard meters over the limit', async () => {
    const hard = setup({
      tenant,
      resolve: jest.fn().mockResolvedValue(snapshot({ hard: true, limit: 5 })),
      exec: jest.fn().mockResolvedValue([
        [null, 6],
        [null, 1],
      ]),
    });
    await expect(hard.interceptor.intercept(hard.context, hard.next)).rejects.toBeInstanceOf(AppException);
    expect(hard.next.handle).not.toHaveBeenCalled();

    const soft = setup({
      tenant,
      resolve: jest.fn().mockResolvedValue(snapshot({ hard: false, limit: 5 })),
      exec: jest.fn().mockResolvedValue([
        [null, 6],
        [null, 1],
      ]),
    });
    await soft.interceptor.intercept(soft.context, soft.next);
    expect(soft.next.handle).toHaveBeenCalled();
  });
});
