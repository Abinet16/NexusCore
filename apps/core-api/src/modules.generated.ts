/**
 * Modules bundled into this core-api build (docs/PLUGIN-ARCHITECTURE.md §3): the server part of every first-party
 * module under `plugins/*`. Mounted by ModuleHostModule (production boot in `main.ts`); their manifests feed the registry sync.
 * Add a module here (and its manifest to billing-service's `modules.generated.ts`) when a new `plugins/<key>` package lands.
 */
import type { ModuleManifest } from '@nexuscore/contracts';
import type { ServerModuleDefinition } from '@nexuscore/plugin-sdk/server';
import projectManagement from '@nexuscore/module-project-management/server';
import reportingAnalytics from '@nexuscore/module-reporting-analytics/server';

export const BUNDLED_SERVER_MODULES: readonly ServerModuleDefinition[] = [projectManagement, reportingAnalytics];

export const BUNDLED_SERVER_MANIFESTS: readonly ModuleManifest[] = BUNDLED_SERVER_MODULES.map((m) => m.manifest);
