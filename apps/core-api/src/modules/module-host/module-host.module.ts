import { type DynamicModule, Global, Module } from '@nestjs/common';
import { RouterModule } from '@nestjs/core';
import {
  PLUGIN_AUDIT,
  PLUGIN_AUTHZ,
  PLUGIN_DB,
  PLUGIN_ENTITLEMENTS,
  PLUGIN_EVENTS,
  PLUGIN_INSIGHTS,
  PLUGIN_MEMBERS,
  PLUGIN_NOTIFICATIONS,
  PLUGIN_SETTINGS,
  type ServerModuleDefinition,
} from '@nexuscore/plugin-sdk/server';

import { ModuleInstallationsModule } from '../module-installations/module-installations.module.js';
import { SERVER_MODULES } from '../module-installations/application/server-modules.registry.js';
import {
  PluginAuditAdapter,
  PluginAuthzAdapter,
  PluginDbAdapter,
  PluginEntitlementsAdapter,
  PluginEventsAdapter,
  PluginInsightsAdapter,
  PluginMembersAdapter,
  PluginNotificationsAdapter,
  PluginSettingsAdapter,
} from './application/plugin-adapters.js';
import { ModuleNavigationService } from './application/module-navigation.service.js';
import { assertModuleRoutesDeclarePermissions } from './domain/route-check.js';
import { ModuleActiveGuard } from './guards/module-active.guard.js';
import { ModuleHostRepository } from './infrastructure/module-host.repository.js';

const TOKENS = [
  [PLUGIN_AUTHZ, PluginAuthzAdapter],
  [PLUGIN_ENTITLEMENTS, PluginEntitlementsAdapter],
  [PLUGIN_AUDIT, PluginAuditAdapter],
  [PLUGIN_NOTIFICATIONS, PluginNotificationsAdapter],
  [PLUGIN_SETTINGS, PluginSettingsAdapter],
  [PLUGIN_DB, PluginDbAdapter],
  [PLUGIN_EVENTS, PluginEventsAdapter],
  [PLUGIN_MEMBERS, PluginMembersAdapter],
  [PLUGIN_INSIGHTS, PluginInsightsAdapter],
] as const;

/**
 * Module route host (P8-4, PLUGIN-ARCHITECTURE §8): imports each compiled-in server module and mounts its controllers
 * under `orgs/:orgId/m/<moduleKey>` (RouterModule); provides SERVER_MODULES and the SDK service tokens; startup fails
 * when a module route declares no (or a foreign) permission.
 */
@Global()
@Module({})
export class ModuleHostModule {
  static forRoot(serverModules: readonly ServerModuleDefinition[] = []): DynamicModule {
    assertModuleRoutesDeclarePermissions(serverModules);
    return {
      module: ModuleHostModule,
      imports: [
        ModuleInstallationsModule,
        ...serverModules.map((m) => m.nestModule),
        RouterModule.register(
          serverModules.map((m) => ({ path: `orgs/:orgId/m/${m.manifest.id}`, module: m.nestModule })),
        ),
      ],
      providers: [
        { provide: SERVER_MODULES, useValue: serverModules },
        ModuleHostRepository,
        ModuleActiveGuard,
        ModuleNavigationService,
        ...TOKENS.map(([token, cls]) => ({ provide: token, useClass: cls })),
      ],
      exports: [SERVER_MODULES, ModuleActiveGuard, ModuleNavigationService, ...TOKENS.map(([token]) => token)],
    };
  }
}
