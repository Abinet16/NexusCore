import projectManagement from '@nexuscore/module-project-management/web';
import reportingAnalytics from '@nexuscore/module-reporting-analytics/web';
import type { ComponentType } from 'react';

import { viewFromWebModule } from './web-module-adapter';

/** Props handed to a module's web UI by the module route host. */
export interface ModuleViewProps {
  orgId: string;
  orgSlug: string;
  moduleKey: string;
  /** Path segments below `/o/:slug/m/:moduleKey`. */
  path: string[];
}

/**
 * Extension point for module web UIs (`defineWebModule`): map a module key to the component that renders its pages.
 * The host renders it inside the host shell once the module is installed, active and entitled. Modules without an
 * entry get the placeholder. Bundled first-party modules (plugins/*) are registered here.
 */
export const MODULE_VIEWS: Record<string, ComponentType<ModuleViewProps>> = {
  [projectManagement.key]: viewFromWebModule(projectManagement),
  [reportingAnalytics.key]: viewFromWebModule(reportingAnalytics),
};
