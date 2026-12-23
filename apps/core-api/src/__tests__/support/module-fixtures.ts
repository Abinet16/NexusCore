/** Test-only manifest fixtures (demo modules are Phase 10; BUNDLED_MODULE_MANIFESTS stays empty). */
import { Body, Controller, Get, Inject, Module, Post } from '@nestjs/common';
import type { ModuleManifest } from '@nexuscore/contracts';
import {
  defineServerModule,
  type ModuleContext,
  PLUGIN_AUDIT,
  PLUGIN_DB,
  PLUGIN_SETTINGS,
  type PluginAudit,
  type PluginDb,
  type PluginSettings,
} from '@nexuscore/plugin-sdk/server';
import { RequirePermissions } from '@nexuscore/service-kit';

import { CurrentModuleContext } from '../../modules/module-host/module-context.js';

export function fixtureManifest(id: string, overrides: Partial<ModuleManifest> = {}): ModuleManifest {
  return {
    manifestVersion: 1,
    id,
    name: `Fixture ${id}`,
    version: '1.0.0',
    description: `Fixture module ${id}`,
    author: 'NexusCore tests',
    category: 'other',
    platform: { minVersion: '0.1.0' },
    dependencies: [],
    permissions: [
      { key: `${id}.items.read`, description: 'Read items', group: 'Items' },
      { key: `${id}.items.write`, description: 'Write items', group: 'Items' },
    ],
    defaultRoleGrants: { admin: [`${id}.items.read`, `${id}.items.write`], member: [`${id}.items.read`] },
    navigation: [{ key: 'items', label: 'Items', path: '/items', requiredPermissions: [`${id}.items.read`] }],
    requiredFeatures: [`module.${id}`],
    uninstall: { dataRetentionDays: 30 },
    ...overrides,
  };
}

/**
 * Tiny server module: GET `/items` (`<id>.items.read`) reports what PLUGIN_SETTINGS / PLUGIN_DB expose; POST `/items`
 * (`<id>.items.write`) writes a namespaced audit row through PLUGIN_AUDIT. `undeclared: true` adds a route without permission metadata.
 */
export function fixtureServerModule(
  id: string,
  opts: { undeclared?: boolean; manifest?: Partial<ModuleManifest> } = {},
) {
  @Controller('items')
  class FixtureItemsController {
    constructor(
      @Inject(PLUGIN_DB) private readonly db: PluginDb,
      @Inject(PLUGIN_AUDIT) private readonly audit: PluginAudit,
      @Inject(PLUGIN_SETTINGS) private readonly settings: PluginSettings,
    ) {}

    @Get()
    @RequirePermissions(`${id}.items.read`)
    async list(@CurrentModuleContext() ctx: ModuleContext) {
      let coreModelBlocked = false;
      try {
        void (this.db.tenantClient(ctx) as { auditLog: unknown }).auditLog;
      } catch {
        coreModelBlocked = true;
      }
      return {
        moduleKey: ctx.moduleKey,
        organizationId: ctx.organizationId,
        configuration: await this.settings.getConfiguration(ctx),
        coreModelBlocked,
      };
    }

    @Post()
    @RequirePermissions(`${id}.items.write`)
    async create(@CurrentModuleContext() ctx: ModuleContext, @Body() body: { name?: string }) {
      await this.audit.record(ctx, {
        action: `${id}.item_created`,
        resourceType: `${id}.item`,
        metadata: { name: body?.name ?? null },
      });
      return { created: true };
    }

    @Get('open')
    leaky() {
      return {};
    }
  }
  if (!opts.undeclared) Reflect.deleteProperty(FixtureItemsController.prototype, 'leaky');
  @Module({ controllers: [FixtureItemsController] })
  class FixtureModule {}
  return defineServerModule({ manifest: fixtureManifest(id, opts.manifest), nestModule: FixtureModule });
}
