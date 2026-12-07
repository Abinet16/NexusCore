/**
 * pino logger wired to the request context + a NestJS LoggerService adapter, and an HTTP access-log
 * middleware (path only — query strings may carry tokens and are never logged).
 */
import type { LoggerService } from '@nestjs/common';
import { createLogger, type Logger, type LogLevel } from '@nexuscore/observability';
import type { NextFunction, Request, Response } from 'express';

import { RequestContext } from '../context/request-context.js';

export const LOGGER = Symbol.for('nexuscore.logger');

export function createServiceLogger(service: string, level: LogLevel = 'info'): Logger {
  return createLogger({ service, level, context: () => RequestContext.logFields() });
}

/** Routes Nest framework logs into pino. */
export class PinoNestLogger implements LoggerService {
  constructor(private readonly logger: Logger) {}

  log(message: unknown, ...optional: unknown[]): void {
    this.write('info', message, optional);
  }
  error(message: unknown, ...optional: unknown[]): void {
    this.write('error', message, optional);
  }
  warn(message: unknown, ...optional: unknown[]): void {
    this.write('warn', message, optional);
  }
  debug(message: unknown, ...optional: unknown[]): void {
    this.write('debug', message, optional);
  }
  verbose(message: unknown, ...optional: unknown[]): void {
    this.write('trace', message, optional);
  }
  fatal(message: unknown, ...optional: unknown[]): void {
    this.write('fatal', message, optional);
  }

  private write(level: 'info' | 'error' | 'warn' | 'debug' | 'trace' | 'fatal', message: unknown, optional: unknown[]) {
    // Nest passes the context (class name) as the last string argument; errors may pass a stack first.
    const context = typeof optional.at(-1) === 'string' ? (optional.at(-1) as string) : undefined;
    const stack = optional.length > 1 && typeof optional[0] === 'string' ? optional[0] : undefined;
    const fields: Record<string, unknown> = {};
    if (context) fields.context = context;
    if (stack) fields.stack = stack;
    if (message instanceof Error) {
      this.logger[level]({ ...fields, err: message }, message.message);
    } else if (typeof message === 'object' && message !== null) {
      this.logger[level]({ ...fields, ...(message as Record<string, unknown>) });
    } else {
      this.logger[level](fields, String(message));
    }
  }
}

/** Access log: one line per completed request. */
export function accessLogMiddleware(
  logger: Logger,
  ignorePaths: readonly string[] = ['/health/live', '/health/ready'],
) {
  const ignored = new Set(ignorePaths);
  return (req: Request, res: Response, next: NextFunction): void => {
    const path = (req.originalUrl ?? req.url).split('?')[0] ?? '';
    if (ignored.has(path)) return next();
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      logger[level](
        { http: { method: req.method, path, status: res.statusCode, durationMs: Math.round(durationMs * 10) / 10 } },
        'request completed',
      );
    });
    next();
  };
}
