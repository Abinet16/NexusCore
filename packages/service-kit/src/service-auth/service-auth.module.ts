import {
  type CanActivate,
  createParamDecorator,
  type DynamicModule,
  type ExecutionContext,
  Inject,
  Injectable,
  Module,
  type ModuleMetadata,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { HEADERS, type InternalScope, type ServiceName, type ServiceTokenClaims } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import type { Request } from 'express';

import { RequestContext } from '../context/request-context.js';
import { AppException } from '../http/app-exception.js';
import { LOGGER } from '../logging/logger.js';
import { parsePrivateKey, parseTrustedKeys } from './keys.js';
import type { ReplayStore } from './replay-store.js';
import { ServiceTokenError, ServiceTokenSigner, ServiceTokenVerifier } from './service-token.js';

export interface ServiceAuthOptions {
  service: ServiceName;
  /** PKCS#8 PEM (SERVICE_PRIVATE_KEY). */
  privateKey: string;
  keyId?: string;
  /** SERVICE_TRUSTED_KEYS (JSON string or parsed object). */
  trustedKeys: string | Record<string, Record<string, string>>;
  replayStore: ReplayStore;
}

export const SERVICE_AUTH_OPTIONS = Symbol.for('nexuscore.service-auth.options');
export const REQUIRED_SERVICE_SCOPES_KEY = 'nexuscore:required-service-scopes';

/** Scopes the calling service's token must carry for this handler (in addition to a valid token). */
export const RequireServiceScopes = (...scopes: InternalScope[]): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_SERVICE_SCOPES_KEY, scopes);

type ServiceRequest = Request & { serviceToken?: ServiceTokenClaims };

/** Injects the verified caller claims into an internal handler. */
export const ServiceCaller = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): ServiceTokenClaims | undefined =>
    ctx.switchToHttp().getRequest<ServiceRequest>().serviceToken,
);

const unauthorized = (): AppException => new AppException('SERVICE_UNAUTHORIZED', 'Service authentication failed.');

/** Internal listener guard: valid `Authorization: Service <jwt>` + required scopes, else 401 SERVICE_UNAUTHORIZED. */
@Injectable()
export class ServiceTokenGuard implements CanActivate {
  constructor(
    private readonly verifier: ServiceTokenVerifier,
    private readonly reflector: Reflector,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<ServiceRequest>();
    const header = req.header('authorization') ?? '';
    const [scheme, token, ...rest] = header.trim().split(/\s+/);
    if (scheme !== HEADERS.SERVICE_AUTHORIZATION_SCHEME || !token || rest.length) {
      this.logger.warn({ reason: 'missing_or_bad_scheme' }, 'internal call rejected');
      throw unauthorized();
    }

    let claims: ServiceTokenClaims;
    try {
      ({ claims } = await this.verifier.verify(token));
    } catch (error) {
      if (error instanceof ServiceTokenError) {
        this.logger.warn({ reason: error.reason }, 'internal call rejected');
        throw unauthorized();
      }
      throw error; // e.g. Redis down → 500 (fail closed)
    }

    const required =
      this.reflector.getAllAndOverride<InternalScope[] | undefined>(REQUIRED_SERVICE_SCOPES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    const missing = required.filter((s) => !claims.scope.includes(s));
    if (missing.length) {
      this.logger.warn({ reason: 'missing_scope', caller: claims.iss, missing }, 'internal call rejected');
      throw unauthorized();
    }

    req.serviceToken = claims;
    RequestContext.set('caller', claims.iss);
    return true;
  }
}

@Module({})
export class ServiceAuthModule {
  static forRootAsync(options: {
    imports?: ModuleMetadata['imports'];
    inject?: (string | symbol | (abstract new (...args: never[]) => unknown))[];
    useFactory: (...args: never[]) => ServiceAuthOptions | Promise<ServiceAuthOptions>;
  }): DynamicModule {
    return {
      module: ServiceAuthModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        { provide: SERVICE_AUTH_OPTIONS, useFactory: options.useFactory, inject: options.inject ?? [] },
        {
          provide: ServiceTokenSigner,
          inject: [SERVICE_AUTH_OPTIONS],
          useFactory: (o: ServiceAuthOptions) =>
            new ServiceTokenSigner(o.service, parsePrivateKey(o.privateKey), o.keyId ? { kid: o.keyId } : {}),
        },
        {
          provide: ServiceTokenVerifier,
          inject: [SERVICE_AUTH_OPTIONS],
          useFactory: (o: ServiceAuthOptions) =>
            new ServiceTokenVerifier({
              audience: o.service,
              trustedKeys: parseTrustedKeys(o.trustedKeys),
              replayStore: o.replayStore,
            }),
        },
        ServiceTokenGuard,
      ],
      exports: [ServiceTokenSigner, ServiceTokenVerifier, ServiceTokenGuard],
    };
  }
}
