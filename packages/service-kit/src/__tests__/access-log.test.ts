import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';

import { createLogger } from '@nexuscore/observability';
import type { Request, Response } from 'express';

import { accessLogMiddleware } from '../logging/logger.js';

/** SECURITY §3.5 / #10: query strings (ArifPay notify token, reset/verify tokens) are never written to logs. */
describe('access log', () => {
  it('logs method, path, status and duration only — never the query string, cookies or authorization', () => {
    const lines: string[] = [];
    const logger = createLogger({
      service: 'test',
      destination: new Writable({
        write(chunk: Buffer, _enc, cb) {
          lines.push(chunk.toString());
          cb();
        },
      }),
    });
    const res = Object.assign(new EventEmitter(), { statusCode: 200 }) as unknown as Response;
    const req = {
      method: 'POST',
      originalUrl: '/api/v1/webhooks/arifpay?token=SECRET-NOTIFY-TOKEN&x=1',
      headers: { cookie: 'better-auth.session_token=SECRET-SESSION', authorization: 'Service SECRET-JWT' },
    } as unknown as Request;
    accessLogMiddleware(logger)(req, res, () => undefined);
    res.emit('finish');
    expect(lines).toHaveLength(1);
    const text = lines[0]!;
    expect(JSON.parse(text).http).toMatchObject({ method: 'POST', path: '/api/v1/webhooks/arifpay', status: 200 });
    expect(text).not.toMatch(/SECRET|token=|cookie|authorization/i);
  });
});
