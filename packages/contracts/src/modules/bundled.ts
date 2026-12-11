import type { ModuleManifest } from './manifest.js';

/**
 * Manifests of modules bundled into this build (docs/PLUGIN-ARCHITECTURE.md §3). core-api's registry sync and
 * billing-service's FeatureCatalogSync both read this list. Empty until plugins land (Phase 8); the future
 * generated `modules.generated.ts` replaces it.
 */
export const BUNDLED_MODULE_MANIFESTS: readonly ModuleManifest[] = [];
