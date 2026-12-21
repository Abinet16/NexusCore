/**
 * Web extension points. Framework-light: component refs are structural so the SDK needs no React
 * dependency; `@types/react` components satisfy them.
 */

export interface ModulePageProps {
  organizationId: string;
  orgSlug: string;
  moduleKey: string;
  /** Remaining path segments below `/o/[orgSlug]/m/<moduleKey>`. */
  path: string[];
  params: Record<string, string>;
  /** The caller's effective org permission keys (UX gating only; the module API enforces). */
  permissions?: readonly string[];
}

export interface ModuleSettingsProps {
  organizationId: string;
  configuration: Readonly<Record<string, unknown>>;
}

/** A React component (or anything callable with props returning renderable output). */
export type ComponentRef<P = Record<string, never>> = (props: P) => unknown;
/** Eager or lazy (`() => import('./pages/x')` with default export) component reference. */
export type LazyComponentRef<P = Record<string, never>> =
  ComponentRef<P> | (() => Promise<{ default: ComponentRef<P> }>);

export interface WebRouteDefinition {
  /** Relative to `/o/[orgSlug]/m/<key>`; supports `:param` segments, e.g. "/projects/:projectId". */
  path: string;
  component: LazyComponentRef<ModulePageProps>;
  requiredPermissions?: string[];
}

/** Props the host hands to a dashboard widget. */
export interface WidgetProps {
  orgId: string;
  orgSlug: string;
  moduleKey: string;
}

export interface WebWidgetDefinition {
  key: string;
  component: LazyComponentRef<WidgetProps>;
  requiredPermissions?: string[];
}

export interface WebNavItem {
  key: string;
  label: string;
  path: string;
  icon?: string;
  order?: number;
  /** ALL required (UX only; server enforces). */
  requiredPermissions?: string[];
}

export interface WebModuleDefinition {
  key: string;
  routes: WebRouteDefinition[];
  widgets?: WebWidgetDefinition[];
  nav?: WebNavItem[];
  /** Else an auto-form is rendered from the manifest's configurationSchema. */
  settingsPage?: LazyComponentRef<ModuleSettingsProps>;
}

const ROUTE_PATH = /^\/(?:[a-z0-9-_]+|:[a-zA-Z][a-zA-Z0-9]*)?(?:\/(?:[a-z0-9-_]+|:[a-zA-Z][a-zA-Z0-9]*))*$/;

export function defineWebModule(def: WebModuleDefinition): WebModuleDefinition {
  if (!def.key) throw new Error('defineWebModule: key is required');
  const paths = new Set<string>();
  for (const r of def.routes) {
    if (!ROUTE_PATH.test(r.path)) throw new Error(`defineWebModule(${def.key}): invalid route path "${r.path}"`);
    if (paths.has(r.path)) throw new Error(`defineWebModule(${def.key}): duplicate route "${r.path}"`);
    paths.add(r.path);
  }
  const widgets = new Set<string>();
  for (const w of def.widgets ?? []) {
    if (widgets.has(w.key)) throw new Error(`defineWebModule(${def.key}): duplicate widget "${w.key}"`);
    widgets.add(w.key);
  }
  for (const n of def.nav ?? []) {
    if (!paths.has(n.path))
      throw new Error(`defineWebModule(${def.key}): nav item "${n.key}" points to undeclared route "${n.path}"`);
  }
  return def;
}
