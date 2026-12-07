/**
 * Structured JSON logging (pino) — docs/ARCHITECTURE.md §11, docs/SECURITY.md §3.5.
 *
 * Every line carries `service`, and — when available — `traceId`/`spanId` of the active OpenTelemetry
 * span plus request-scoped fields supplied by the caller's `context` hook (service-kit adds
 * `requestId`, `userId`, `organizationId`, `membershipId`, `caller`).
 *
 * Redaction: cookies, authorization headers, passwords, tokens, secrets and keys are replaced by
 * `[REDACTED]` wherever they appear at the top level or one/two levels deep in a logged object.
 * Organization ids are *not* secret and are logged (they are the primary correlation key);
 * personal data (emails, names) must not be logged as fields — log ids instead.
 */
import { trace } from '@opentelemetry/api';
import pino, { type Logger, type LoggerOptions } from 'pino';

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
export type { Logger } from 'pino';

/** Field names that are always redacted (case-sensitive, as pino path segments). */
export const REDACTED_KEYS = [
  'password',
  'newPassword',
  'currentPassword',
  'token',
  'accessToken',
  'refreshToken',
  'idToken',
  'sessionToken',
  'secret',
  'clientSecret',
  'apiKey',
  'privateKey',
  'authorization',
  'Authorization',
  'cookie',
  'Cookie',
  'cookieHeader',
  'set-cookie',
  'x-api-key',
  'SERVICE_PRIVATE_KEY',
  'BETTER_AUTH_SECRET',
] as const;

export const REDACTION_CENSOR = '[REDACTED]';

const segment = (key: string): string => (/^[A-Za-z_$][\w$]*$/.test(key) ? key : `["${key}"]`);
const join = (prefix: string, key: string): string => {
  const s = segment(key);
  return s.startsWith('[') ? `${prefix}${s}` : `${prefix}.${s}`;
};

/** Pino redact paths: `<key>`, `*.<key>`, `*.*.<key>` plus explicit request/response header paths. */
export function buildRedactPaths(extra: readonly string[] = []): string[] {
  const paths = new Set<string>();
  for (const key of REDACTED_KEYS) {
    paths.add(segment(key)); // top level
    paths.add(join('*', key));
    paths.add(join('*.*', key));
  }
  for (const p of [
    'req.headers.authorization',
    'req.headers.cookie',
    'res.headers["set-cookie"]',
    'headers.authorization',
    'headers.cookie',
    ...extra,
  ]) {
    paths.add(p);
  }
  return [...paths];
}

export interface CreateLoggerOptions {
  /** Logical service name, e.g. `core-api`. */
  service: string;
  level?: LogLevel;
  /** Additional pino redact paths. */
  redact?: readonly string[];
  /** Request-scoped fields merged into every line (e.g. from AsyncLocalStorage). */
  context?: () => Record<string, unknown> | undefined;
  /** Output stream (tests). Defaults to stdout. */
  destination?: pino.DestinationStream;
  base?: Record<string, unknown>;
}

/** Active OpenTelemetry trace/span ids, if a span is recording in the current context. */
export function activeTraceFields(): { traceId?: string; spanId?: string } {
  const span = trace.getActiveSpan();
  if (!span) return {};
  const ctx = span.spanContext();
  if (!ctx.traceId || /^0+$/.test(ctx.traceId)) return {};
  return { traceId: ctx.traceId, spanId: ctx.spanId };
}

export function createLogger(options: CreateLoggerOptions): Logger {
  const pinoOptions: LoggerOptions = {
    level: options.level ?? 'info',
    base: { service: options.service, ...(options.base ?? {}) },
    messageKey: 'msg',
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    redact: { paths: buildRedactPaths(options.redact), censor: REDACTION_CENSOR },
    mixin: () => ({ ...activeTraceFields(), ...(options.context?.() ?? {}) }),
  };
  return options.destination ? pino(pinoOptions, options.destination) : pino(pinoOptions);
}
