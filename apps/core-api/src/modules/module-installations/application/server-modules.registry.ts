import { Inject, Injectable, Optional } from '@nestjs/common';
import type { ServerModuleDefinition } from '@nexuscore/plugin-sdk/server';

/**
 * DI token: the server parts (lifecycle hooks) compiled into core-api (PLUGIN-ARCHITECTURE §6). Empty until
 * the first real modules exist (Phase 10); tests provide fixture modules.
 */
export const SERVER_MODULES = Symbol.for('core-api.module-installations.server-modules');

@Injectable()
export class ServerModuleRegistry {
  private readonly byKey: Map<string, ServerModuleDefinition>;

  constructor(@Optional() @Inject(SERVER_MODULES) modules: readonly ServerModuleDefinition[] = []) {
    this.byKey = new Map(modules.map((m) => [m.manifest.id, m]));
  }

  get(moduleKey: string): ServerModuleDefinition | undefined {
    return this.byKey.get(moduleKey);
  }
}
