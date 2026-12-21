import type { ModuleManifest } from './manifest.js';

/**
 * Empty default of the manifest list. contracts cannot depend on the plugin packages (they depend on the SDK, which
 * depends on contracts), so the real bundles are `apps/core-api/src/modules.generated.ts` and
 * `apps/billing-service/src/modules.generated.ts` (docs/PLUGIN-ARCHITECTURE.md §3).
 */
export const BUNDLED_MODULE_MANIFESTS: readonly ModuleManifest[] = [];
