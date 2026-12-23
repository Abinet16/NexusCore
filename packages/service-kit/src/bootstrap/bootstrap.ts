/**
 * HTTP service bootstrap shared by core-api and billing-service (ARCHITECTURE §5.4, ADR-0014).
 *
 * One Nest application (one DI container: one Prisma client, one Redis connection) served by two
 * listeners on the same Express instance:
 *   public   :PORT           /api/v1/**, /health/*, /api/docs (Swagger, non-production)
 *   internal :INTERNAL_PORT  /internal/v1/** (ServiceTokenGuard) and /health/*
 * A listener-gating middleware runs first: `/internal/**` on the public listener and anything except
 * `/internal/**` + `/health/*` on the internal listener answer 404 — internal routes are unreachable
 * from the edge even if a proxy forwarded the public port.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

import type { DynamicModule, INestApplication, Type } from '@nestjs/common';
import { MODULE_PATH } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { API_BASE_PATH, HEADERS, INTERNAL_BASE_PATH } from '@nexuscore/contracts';
import { httpMetricsMiddleware, type Logger } from '@nexuscore/observability';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { cleanupOpenApiDoc } from 'nestjs-zod';

import type { BaseServiceConfig } from '../config/config.js';
import { requestContextMiddleware } from '../context/request-context.middleware.js';
import { RequestContext } from '../context/request-context.js';
import { AppException } from '../http/app-exception.js';
import { mapException } from '../http/exception.filter.js';
import { accessLogMiddleware, PinoNestLogger } from '../logging/logger.js';
import { uuidv7 } from '../util/ids.js';

const INTERNAL_SOCKET = Symbol.for('nexuscore.internal-listener');
export const SWAGGER_PATH = 'api/docs';

export interface SwaggerInfo {
  title: string;
  description: string;
  version: string;
}

export interface ConfigureOptions {
  /**
   * `APP_URL` activates the {@link originGuard} CSRF defence (SECURITY §3.2); `bootstrapService` always passes the
   * full config, so production always has it on. `TRUSTED_PROXIES` (CIDRs/IPs of the reverse proxies in front of
   * the service) enables Express `trust proxy` so `req.ip` is the real client address (rate limits, audit).
   */
  config: Pick<BaseServiceConfig, 'NODE_ENV' | 'SWAGGER_ENABLED'> & { APP_URL?: string };
  trustedProxies?: readonly string[];
  logger: Logger;
  swagger?: SwaggerInfo;
  /**
   * Additional routes served outside the `/api/v1` prefix (Nest route patterns), e.g. core-api's
   * Better Auth handler `api/auth/{*path}` (API-CONTRACTS §1).
   */
  globalPrefixExclude?: string[];
}

const isInternalSocket = (socket: Socket): boolean =>
  (socket as Socket & { [INTERNAL_SOCKET]?: true })[INTERNAL_SOCKET] === true;

function notFound(req: Request, res: Response): void {
  const requestId = RequestContext.requestId() ?? uuidv7();
  const { status, body } = mapException(
    new AppException('NOT_FOUND', 'The requested resource was not found.'),
    requestId,
  );
  res.setHeader(HEADERS.REQUEST_ID, requestId);
  res.status(status).json(body);
  void req;
}

/** Listener gating (see file header). Exported for tests. */
export function listenerGate(req: Request, res: Response, next: NextFunction): void {
  // Express routing is case-insensitive, so the gate must be too (`/Internal/v1/...` must not slip through).
  const path = req.path.toLowerCase();
  const internalPath =
    path === INTERNAL_BASE_PATH || path.startsWith(`${INTERNAL_BASE_PATH}/`) || path.startsWith('/internal/');
  if (isInternalSocket(req.socket)) {
    if (internalPath || path.startsWith('/health/')) return next();
    return notFound(req, res);
  }
  if (internalPath || path === '/internal') return notFound(req, res);
  next();
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const originOf = (value: string | undefined): string | null => {
  if (!value) return null;
  try {
    const origin = new URL(value).origin;
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
};

/**
 * CSRF defence in depth for cookie-authenticated mutations (SECURITY §3.2): on the public listener, a
 * state-changing request whose `Origin` (else `Referer`) is not the web app's origin, or that the browser marks
 * `Sec-Fetch-Site: cross-site`, answers 403. Requests carrying none of these headers are non-browser clients
 * (cookie CSRF needs a browser) and pass. Provider webhooks are exempt (signature-authenticated, no cookies).
 * Exported for tests.
 */
export function originGuard(appUrl: string) {
  const allowed = originOf(appUrl);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!allowed || !UNSAFE_METHODS.has(req.method) || isInternalSocket(req.socket)) return next();
    if (req.path.startsWith(`${API_BASE_PATH}/webhooks/`)) return next();
    const originHeader = req.header('origin');
    const refererHeader = req.header('referer');
    const claimed = originHeader !== undefined ? originOf(originHeader) : originOf(refererHeader);
    const present = originHeader !== undefined || refererHeader !== undefined;
    const crossSite = req.header('sec-fetch-site') === 'cross-site';
    if ((present && claimed !== allowed) || (!present && crossSite)) {
      const requestId = RequestContext.requestId() ?? uuidv7();
      const { status, body } = mapException(
        new AppException('PERMISSION_DENIED', 'Cross-origin requests are not allowed.', {
          meta: { reason: 'ORIGIN_NOT_ALLOWED' },
        }),
        requestId,
      );
      res.setHeader(HEADERS.REQUEST_ID, requestId);
      res.status(status).json(body);
      return;
    }
    next();
  };
}

/** Global `/api/v1` prefix; health, internal and any `extraExclude` routes stay outside it. */
function applyApiPrefix(app: NestExpressApplication, extraExclude: readonly string[] = []): void {
  app.setGlobalPrefix(API_BASE_PATH.replace(/^\//, ''), {
    exclude: ['health/{*path}', 'internal/{*path}', ...extraExclude],
  });
}

/** The OpenAPI document served at `/api/docs` (controllers marked `@ApiExcludeController()` — internal APIs — are not in it). */
export function buildOpenApiDocument(app: NestExpressApplication, info: SwaggerInfo): OpenAPIObject {
  const doc = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle(info.title)
      .setDescription(info.description)
      .setVersion(info.version)
      .addCookieAuth('better-auth.session_token')
      .build(),
  );
  return declareMissingPathParameters(cleanupOpenApiDoc(doc));
}

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

/**
 * Routes whose `:param` comes from a controller prefix (`orgs/:orgId/...`, module routes) or a `@Param()` without a
 * schema decorator have no OpenAPI parameter; every `{name}` of a path template must be declared (OpenAPI 3.0), so the
 * missing ones are added as required string path parameters.
 */
function declareMissingPathParameters(doc: OpenAPIObject): OpenAPIObject {
  for (const [path, item] of Object.entries(doc.paths)) {
    const names = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (!operation) continue;
      const declared = new Set(
        (operation.parameters ?? []).flatMap((p) => ('name' in p && p.in === 'path' ? [p.name] : [])),
      );
      for (const name of names)
        if (!declared.has(name))
          operation.parameters = [
            ...(operation.parameters ?? []),
            { name, in: 'path', required: true, schema: { type: 'string' } },
          ];
    }
  }
  return doc;
}

/**
 * Generates the OpenAPI document of a service WITHOUT infrastructure (`pnpm docs:openapi`): the Nest module graph is
 * built in preview mode (`NestFactory` `preview: true` — dependency graph only, no provider is instantiated, so no
 * database, Redis or network connection is opened) and the same prefix/document builder as the running service is applied.
 */
export async function generateOpenApiDocument(options: {
  module: Type<unknown> | DynamicModule;
  info: SwaggerInfo;
  globalPrefixExclude?: string[];
  /**
   * Route prefixes that `RouterModule.register` applies at runtime (e.g. core-api's `orgs/:orgId/m/<key>` per plugin
   * module). `RouterModule` is not instantiated in preview mode, so its module paths are registered here instead.
   */
  modulePaths?: readonly { module: Type<unknown>; path: string }[];
}): Promise<OpenAPIObject> {
  const app = await NestFactory.create<NestExpressApplication>(options.module, {
    preview: true,
    logger: false,
    abortOnError: false,
  });
  try {
    for (const { module, path } of options.modulePaths ?? []) Reflect.defineMetadata(MODULE_PATH, path, module);
    applyApiPrefix(app, options.globalPrefixExclude);
    return buildOpenApiDocument(app, options.info);
  } finally {
    await app.close();
  }
}

/** Applies prefix, middleware, body limits and Swagger. Call before `app.init()`/listen. */
export function configureServiceApp(app: NestExpressApplication, options: ConfigureOptions): void {
  applyApiPrefix(app, options.globalPrefixExclude);
  // Webhook routes need the exact bytes for signature verification (SECURITY §3.6): keep `req.rawBody`.
  app.useBodyParser('json', {
    limit: '1mb',
    verify: (req: { url?: string; rawBody?: Buffer }, _res: unknown, buf: Buffer) => {
      if (req.url?.includes('/webhooks/')) req.rawBody = buf;
    },
  });
  app.disable('x-powered-by');
  app.set('query parser', 'simple');
  if (options.trustedProxies?.length) app.set('trust proxy', [...options.trustedProxies]);

  app.use(httpMetricsMiddleware()); // RED metrics (docs/OPERATIONS.md §6); no-op until the OTel MeterProvider exists
  app.use(requestContextMiddleware);
  app.use(listenerGate);
  if (options.config.APP_URL) app.use(originGuard(options.config.APP_URL));
  const securityHeaders = helmet();
  app.use((req: Request, res: Response, next: NextFunction) =>
    req.path.startsWith(`/${SWAGGER_PATH}`) ? next() : securityHeaders(req, res, next),
  );
  app.use(accessLogMiddleware(options.logger));

  const swaggerEnabled =
    options.swagger &&
    (options.config.SWAGGER_ENABLED
      ? options.config.SWAGGER_ENABLED === 'true'
      : options.config.NODE_ENV !== 'production');
  if (options.swagger && swaggerEnabled) {
    SwaggerModule.setup(SWAGGER_PATH, app, buildOpenApiDocument(app, options.swagger), {
      jsonDocumentUrl: `${SWAGGER_PATH}/openapi.json`,
    });
  }
}

export interface Listeners {
  publicServer: Server;
  internalServer: Server;
  publicPort: number;
  internalPort: number;
  close(): Promise<void>;
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

const closeServer = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    if (!server.listening) return resolve();
    server.close(() => resolve());
    server.closeIdleConnections();
  });

/**
 * Initializes the app and starts both listeners (port 0 → ephemeral, for tests). The internal listener
 * binds to `internalHost` when given (else `host`).
 * `INTERNAL_TLS_ENABLED` (mTLS) is not implemented yet and is rejected at boot.
 */
export async function startServiceListeners(
  app: INestApplication,
  options: { host: string; port: number; internalPort: number; internalHost?: string; internalTls?: boolean },
): Promise<Listeners> {
  if (options.internalTls)
    throw new Error('INTERNAL_TLS_ENABLED=true is not supported yet (planned with deployment hardening)');
  await app.init();
  const handler = app.getHttpAdapter().getInstance() as (req: IncomingMessage, res: unknown) => void;

  const publicServer = createServer(handler);
  const internalServer = createServer(handler);
  internalServer.on('connection', (socket: Socket) => {
    (socket as Socket & { [INTERNAL_SOCKET]?: true })[INTERNAL_SOCKET] = true;
  });
  for (const server of [publicServer, internalServer]) {
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
    server.requestTimeout = 30_000;
  }

  const publicPort = await listen(publicServer, options.port, options.host);
  const internalPort = await listen(internalServer, options.internalPort, options.internalHost ?? options.host);

  let closed = false;
  return {
    publicServer,
    internalServer,
    publicPort,
    internalPort,
    close: async () => {
      if (closed) return;
      closed = true;
      await Promise.all([closeServer(publicServer), closeServer(internalServer)]);
      await app.close();
    },
  };
}

export interface BootstrapOptions extends ConfigureOptions {
  module: Type<unknown> | DynamicModule;
  config: BaseServiceConfig;
}

/** Entry point helper for `main.ts`: create → configure → listen → graceful shutdown on SIGTERM/SIGINT. */
export async function bootstrapService(
  options: BootstrapOptions & { onShutdown?: () => Promise<void> },
): Promise<Listeners> {
  const app = await NestFactory.create<NestExpressApplication>(options.module, {
    logger: new PinoNestLogger(options.logger),
    bodyParser: true,
    abortOnError: false,
  });
  configureServiceApp(app, options);
  const listeners = await startServiceListeners(app, {
    host: options.config.HOST,
    port: options.config.PORT,
    internalPort: options.config.INTERNAL_PORT,
    ...(options.config.INTERNAL_HOST ? { internalHost: options.config.INTERNAL_HOST } : {}),
    internalTls: options.config.INTERNAL_TLS_ENABLED,
  });
  options.logger.info(
    { publicPort: listeners.publicPort, internalPort: listeners.internalPort, service: options.config.SERVICE_NAME },
    'service listening',
  );

  const shutdown = (signal: string) => {
    options.logger.info({ signal }, 'shutting down');
    void listeners
      .close()
      .then(() => options.onShutdown?.())
      .then(
        () => process.exit(0),
        (error: unknown) => {
          options.logger.error({ err: error }, 'shutdown failed');
          process.exit(1);
        },
      );
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
  return listeners;
}
