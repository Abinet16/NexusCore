'use client';

import { Result } from 'antd';
import type { ComponentType } from 'react';

import { checkPermission } from '../authorization/permissions';
import { useWorkspace } from '../workspace/workspace-context';
import type { DashboardWidgetDefinition } from './widget-registry';
import type { ModuleViewProps } from './module-registry';

/**
 * Structural view of `WebModuleDefinition` (`defineWebModule` of `@nexuscore/plugin-sdk/web`); the web app does not depend
 * on the SDK, component refs are the eager React components first-party modules provide.
 */
export interface WebModuleLike {
  key: string;
  routes: {
    path: string;
    component: unknown;
    requiredPermissions?: string[];
  }[];
  widgets?: { key: string; component: unknown; requiredPermissions?: string[] }[];
}

type PageComponent = ComponentType<{
  organizationId: string;
  orgSlug: string;
  moduleKey: string;
  path: string[];
  params: Record<string, string>;
  permissions: readonly string[];
}>;

/** Matches `segments` against a route pattern (`/projects/:projectId`); returns the params, or null. */
export function matchRoute(pattern: string, segments: string[]): Record<string, string> | null {
  const parts = pattern.split('/').filter(Boolean);
  if (parts.length !== segments.length) return null;
  const params: Record<string, string> = {};
  for (const [i, part] of parts.entries()) {
    const segment = segments[i]!;
    if (part.startsWith(':')) params[part.slice(1)] = decodeURIComponent(segment);
    else if (part !== segment) return null;
  }
  return params;
}

/** Module route host view for a web module: picks the route for the path below `/m/<key>`, enforces its UX permissions. */
export function viewFromWebModule(def: WebModuleLike): ComponentType<ModuleViewProps> {
  function WebModuleView({ orgId, orgSlug, moduleKey, path }: ModuleViewProps) {
    const { context } = useWorkspace();
    for (const route of def.routes) {
      const params = matchRoute(route.path, path);
      if (!params) continue;
      const allowed = (route.requiredPermissions ?? []).every((p) => checkPermission(context, { permission: p }));
      if (!allowed)
        return <Result status="403" title="Not allowed" subTitle="You do not have permission to view this page." />;
      const Page = route.component as PageComponent;
      return (
        <Page
          organizationId={orgId}
          orgSlug={orgSlug}
          moduleKey={moduleKey}
          path={path}
          params={params}
          permissions={context.permissions}
        />
      );
    }
    return <Result status="404" title="Page not found" subTitle="This module has no such page." />;
  }
  WebModuleView.displayName = `ModuleView(${def.key})`;
  return WebModuleView;
}

export const widgetsFromWebModule = (def: WebModuleLike): DashboardWidgetDefinition[] =>
  (def.widgets ?? []).map((w) => ({
    key: w.key,
    component: w.component as DashboardWidgetDefinition['component'],
    ...(w.requiredPermissions ? { requiredPermissions: w.requiredPermissions } : {}),
  }));
