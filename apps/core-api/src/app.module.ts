import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { Logger } from '@nexuscore/observability';
import {
  HealthModule,
  PeerServiceHealthIndicator,
  REDIS_CLIENT,
  Redis,
  RedisHealthIndicator,
  RedisModule,
  RedisReplayStore,
  ServiceAuthModule,
  ServiceConfigModule,
  ServiceKitCoreModule,
} from '@nexuscore/service-kit';

import type { ServerModuleDefinition } from '@nexuscore/plugin-sdk/server';

import type { CoreApiConfig } from './config/core-api.config.js';
import { DatabaseModule } from './database/database.module.js';
import { CoreDbHealthIndicator } from './database/prisma.service.js';
import { InternalModule } from './internal/internal.module.js';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { SessionGuard } from './modules/auth/guards/session.guard.js';
import { AuthorizationModule } from './modules/authorization/authorization.module.js';
import { EntitlementsModule } from './modules/entitlements/entitlements.module.js';
import { EntitlementGuard } from './modules/entitlements/guards/entitlement.guard.js';
import { PermissionsGuard } from './modules/authorization/guards/permissions.guard.js';
import { PlatformRoleGuard } from './modules/authorization/guards/platform-role.guard.js';
import { TenantContextGuard } from './modules/organizations/guards/tenant-context.guard.js';
import { InvitationsModule } from './modules/invitations/invitations.module.js';
import { MembershipsModule } from './modules/memberships/memberships.module.js';
import { OrganizationsModule } from './modules/organizations/organizations.module.js';
import { PermissionsModule } from './modules/permissions/permissions.module.js';
import { RolesModule } from './modules/roles/roles.module.js';
import { ModuleInstallationsModule } from './modules/module-installations/module-installations.module.js';
import { ModuleActiveGuard } from './modules/module-host/guards/module-active.guard.js';
import { ModuleHostModule } from './modules/module-host/module-host.module.js';
import { ModulesRegistryModule } from './modules/modules-registry/modules-registry.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { SettingsModule } from './modules/settings/settings.module.js';
import { UsersModule } from './modules/users/users.module.js';

/**
 * core-api root module.
 * L0 infra: Config, Core (logger/pipe/envelope/filter), Database (db-core only), Redis, ServiceAuth,
 * Health (public listener), Internal (internal listener).
 * L1/L2: AuditLogs, Auth (Better Auth), Authorization (compiled-set resolver, P4-2/3), Users, Organizations,
 * Memberships, Invitations, Roles, Permissions (P4-4…P4-7). Startup fails when a tenant route declares no
 * permission (TenantRouteCheckModule).
 *
 * Global guard chain (registration order = execution order, ARCHITECTURE §5.4):
 *   SessionGuard (default-deny, `@Public()` opts out) → PlatformRoleGuard (`/admin/*`) →
 *   TenantContextGuard (`:orgId` routes) → ModuleActiveGuard (`/m/<key>` routes) → PermissionsGuard (`@RequirePermissions` / `@MemberOnly`) →
 *   EntitlementGuard (`@RequireFeature`, P5-3).
 */
@Module({})
export class AppModule {
  static forRoot(
    config: CoreApiConfig,
    logger: Logger,
    options: { serverModules?: readonly ServerModuleDefinition[] } = {},
  ): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ServiceConfigModule.forRoot(config),
        ServiceKitCoreModule.forRoot({ logger }),
        RedisModule.forRootAsync({ useFactory: () => ({ url: config.REDIS_URL, connectionName: 'core-api' }) }),
        ServiceAuthModule.forRootAsync({
          inject: [REDIS_CLIENT],
          useFactory: (redis: Redis) => ({
            service: 'core-api',
            privateKey: config.SERVICE_PRIVATE_KEY,
            ...(config.SERVICE_KEY_ID ? { keyId: config.SERVICE_KEY_ID } : {}),
            trustedKeys: config.SERVICE_TRUSTED_KEYS,
            replayStore: new RedisReplayStore(redis),
          }),
        }),
        DatabaseModule,
        HealthModule.forRoot({
          indicators: [CoreDbHealthIndicator, RedisHealthIndicator],
          // billing-service down → readiness "degraded", never "down" (ARCHITECTURE §6.5, §11)
          instances: [new PeerServiceHealthIndicator('billing-service', config.BILLING_INTERNAL_URL)],
        }),
        InternalModule,
        AuditLogsModule,
        AuthModule,
        AuthorizationModule,
        EntitlementsModule,
        UsersModule,
        OrganizationsModule,
        MembershipsModule,
        InvitationsModule,
        RolesModule,
        PermissionsModule,
        SettingsModule,
        ModulesRegistryModule,
        ModuleHostModule.forRoot(options.serverModules),
        ModuleInstallationsModule,
        NotificationsModule,
      ],
      providers: [
        { provide: APP_GUARD, useExisting: SessionGuard },
        { provide: APP_GUARD, useExisting: PlatformRoleGuard },
        { provide: APP_GUARD, useExisting: TenantContextGuard },
        { provide: APP_GUARD, useExisting: ModuleActiveGuard },
        { provide: APP_GUARD, useExisting: PermissionsGuard },
        { provide: APP_GUARD, useExisting: EntitlementGuard },
      ],
    };
  }
}
