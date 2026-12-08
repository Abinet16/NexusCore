/**
 * Boot-time default-deny check (AUTHORIZATION §8): every controller route with an `:orgId` path parameter
 * must declare `@RequirePermissions`, `@RequireAnyPermission` or `@MemberOnly()`. Runs in `onModuleInit`
 * over all discovered controllers, so an undecorated tenant route fails application startup.
 */
import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';

import { assertTenantRoutesDeclarePermissions } from './authz-decorators.js';

type AnyClass = abstract new (...args: never[]) => unknown;

@Injectable()
export class TenantRouteAuthorizationCheck implements OnModuleInit {
  constructor(private readonly discovery: DiscoveryService) {}

  onModuleInit(): void {
    const controllers = this.discovery
      .getControllers()
      .map((wrapper) => wrapper.metatype as AnyClass | null | undefined)
      .filter((c): c is AnyClass => typeof c === 'function');
    assertTenantRoutesDeclarePermissions(controllers);
  }
}

@Module({ imports: [DiscoveryModule], providers: [TenantRouteAuthorizationCheck] })
export class TenantRouteCheckModule {}
