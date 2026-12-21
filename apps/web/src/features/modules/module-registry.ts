import type { ComponentType } from 'react';

/** Props handed to a module's web UI by the module route host. */
export interface ModuleViewProps {
  orgId: string;
  orgSlug: string;
  moduleKey: string;
  /** Path segments below `/o/:slug/m/:moduleKey`. */
  path: string[];
}

/**
 * Extension point for module web UIs (Phase 10, `defineWebModule`): map a module key to the component that
 * renders its pages. The host renders it inside the host shell once the module is installed, active and
 * entitled. Empty until real module UIs land; modules without an entry get the placeholder.
 */
export const MODULE_VIEWS: Record<string, ComponentType<ModuleViewProps>> = {};
