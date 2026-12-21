/**
 * Manifests of the first-party modules bundled into this billing-service build (docs/PLUGIN-ARCHITECTURE.md §3b): pure
 * data (`/manifest` entry of each plugin package — no server code is loaded). Keep in step with core-api's `modules.generated.ts`.
 */
import type { ModuleManifest } from '@nexuscore/contracts';
import projectManagement from '@nexuscore/module-project-management/manifest';
import reportingAnalytics from '@nexuscore/module-reporting-analytics/manifest';

export const BUNDLED_MODULE_MANIFESTS: readonly ModuleManifest[] = [projectManagement, reportingAnalytics];
