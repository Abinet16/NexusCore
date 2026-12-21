import projectManagement from '@nexuscore/module-project-management/web';
import reportingAnalytics from '@nexuscore/module-reporting-analytics/web';
import type { ComponentType } from 'react';

import { widgetsFromWebModule } from './web-module-adapter';

/** Props handed to a module's dashboard widget. */
export interface DashboardWidgetProps {
  orgId: string;
  orgSlug: string;
  moduleKey: string;
}

/** Mirrors `WebWidgetDefinition` of `@nexuscore/plugin-sdk` (`defineWebModule({ widgets })`). */
export interface DashboardWidgetDefinition {
  key: string;
  component: ComponentType<DashboardWidgetProps>;
  /** ALL required (UX only; the module's API enforces). */
  requiredPermissions?: string[];
}

/**
 * Extension point for overview dashboard widgets (Phase 10): module key → the widgets it contributes.
 * The overview renders them only for modules that are `active` in the workspace `/context`; modules
 * without an entry contribute nothing. Bundled first-party modules (plugins/*) are registered here.
 */
export const MODULE_WIDGETS: Record<string, DashboardWidgetDefinition[]> = {
  [projectManagement.key]: widgetsFromWebModule(projectManagement),
  [reportingAnalytics.key]: widgetsFromWebModule(reportingAnalytics),
};
