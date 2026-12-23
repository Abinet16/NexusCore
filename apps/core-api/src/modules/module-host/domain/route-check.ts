/**
 * Boot-time check of a server module's HTTP routes (PLUGIN-ARCHITECTURE §8). Module controllers are mounted under
 * `/orgs/:orgId/m/<key>` by RouterModule, so the generic TenantRouteCheckModule (which only sees the controller's own
 * path) cannot see them as tenant routes. Here every route of a module must declare `@RequirePermissions` /
 * `@RequireAnyPermission` (no `@MemberOnly`), and every key must belong to the module's manifest.
 */
import { declaredRoutes } from '@nexuscore/service-kit';
import type { ServerModuleDefinition } from '@nexuscore/plugin-sdk/server';

type AnyClass = abstract new (...args: never[]) => unknown;

/** Controllers declared by a Nest module class and (recursively) by the module classes it imports. */
export function collectControllers(nestModule: unknown, seen = new Set<unknown>()): AnyClass[] {
  if (typeof nestModule !== 'function' || seen.has(nestModule)) return [];
  seen.add(nestModule);
  const own = (Reflect.getMetadata('controllers', nestModule) as AnyClass[] | undefined) ?? [];
  const imports = (Reflect.getMetadata('imports', nestModule) as unknown[] | undefined) ?? [];
  return [...own, ...imports.flatMap((i) => collectControllers(i, seen))];
}

export function moduleRouteProblems(def: ServerModuleDefinition): string[] {
  const owned = new Set(def.manifest.permissions.map((p) => p.key));
  const problems: string[] = [];
  for (const controller of collectControllers(def.nestModule))
    for (const route of declaredRoutes(controller)) {
      const label = `${route.method} /m/${def.manifest.id}${route.path} (${route.controller}.${route.handler})`;
      const permissions = route.requirement?.permissions ?? [];
      if (permissions.length === 0) problems.push(`${label}: no @RequirePermissions`);
      else
        for (const p of permissions)
          if (!owned.has(p))
            problems.push(`${label}: permission "${p}" is not declared in the manifest of "${def.manifest.id}"`);
    }
  return problems;
}

export function assertModuleRoutesDeclarePermissions(modules: readonly ServerModuleDefinition[]): void {
  const problems = modules.flatMap(moduleRouteProblems);
  if (problems.length)
    throw new Error(
      `Module routes must declare their module's permissions (PLUGIN-ARCHITECTURE §8): ${problems.join('; ')}`,
    );
}
