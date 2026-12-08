import { HEADERS } from '@nexuscore/contracts';
import type { NextFunction, Request, Response } from 'express';

import { isSafeRequestId, uuidv7 } from '../util/ids.js';
import { RequestContext } from './request-context.js';

/**
 * Establishes the request context: honours a safe client/upstream `X-Request-Id` (internal callers
 * forward theirs), otherwise generates one; always echoes it on the response.
 */
export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header(HEADERS.REQUEST_ID);
  const requestId = isSafeRequestId(incoming) ? incoming : uuidv7();
  res.setHeader(HEADERS.REQUEST_ID, requestId);
  const userAgent = req.header('user-agent')?.slice(0, 512);
  RequestContext.run({ requestId, ...(req.ip ? { ipAddress: req.ip } : {}), ...(userAgent ? { userAgent } : {}) }, () =>
    next(),
  );
}
