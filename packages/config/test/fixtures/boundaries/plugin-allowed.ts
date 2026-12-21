import { defineServerModule } from '@nexuscore/plugin-sdk/server';
import { defineWebModule } from '@nexuscore/plugin-sdk/web';
import { RequirePermissions } from '@nexuscore/service-kit';
import type { ModuleManifest } from '@nexuscore/contracts';

export const x = [defineServerModule, defineWebModule, RequirePermissions];
export type M = ModuleManifest;
