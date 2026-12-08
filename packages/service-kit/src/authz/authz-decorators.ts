/**
 * Tenant-route authorization decorators shared by core-api (PermissionsGuard) and billing-service
 * (PrincipalGuard) — AUTHORIZATION §8, §10 ("same algorithm, same decorators").
 *
 *   @RequirePermissions('members.update')                       ALL listed, org scope
 *   @RequirePermissions('pm.projects.update', { resource: { type: 'pm.project', idParam: 'projectId' } })
 *   @RequireAnyPermission('billing.read', 'billing.manage')     ANY listed
 *   @MemberOnly()                                               explicit "any ACTIVE member"
 *   @AllowSuspendedOrg()                                        route stays available while the org is SUSPENDED
 *
 * Every route with an `:orgId` path parameter must carry one of the first three; services enforce this at
 * boot ({@link findUndecoratedTenantRoutes}) and guards deny undecorated tenant routes (default deny).
 */
import { SetMetadata } from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';

export const REQUIRED_PERMISSIONS_KEY = 'nexuscore:required-permissions';
export const MEMBER_ONLY_KEY = 'nexuscore:member-only';
export const ALLOW_SUSPENDED_ORG_KEY = 'nexuscore:allow-suspended-org';

/** Path parameter that carries the tenant on every tenant route (ADR-0003). */
export const TENANT_ROUTE_PARAM = 'orgId';

export interface PermissionResourceSpec {
  /** Resource type (must be in the permission's `scopable_resource_types`). */
  type: string;
  /** Route parameter holding the resource id. */
  idParam: string;
}

export interface RequirePermissionsOptions {
  resource?: PermissionResourceSpec;
}

/** Metadata stored under {@link REQUIRED_PERMISSIONS_KEY}. */
export interface PermissionRequirement {
  mode: 'all' | 'any';
  permissions: string[];
  resource?: PermissionResourceSpec;
}

function requirement(
  mode: PermissionRequirement['mode'],
  args: (string | RequirePermissionsOptions)[],
): PermissionRequirement {
  const permissions = args.filter((a): a is string => typeof a === 'string');
  const options = args.find((a): a is RequirePermissionsOptions => typeof a === 'object' && a !== null);
  if (permissions.length === 0) throw new Error(`@Require${mode === 'all' ? 'Permissions' : 'AnyPermission'}: no keys`);
  return { mode, permissions, ...(options?.resource ? { resource: options.resource } : {}) };
}

/** ALL listed permissions (org scope, or the given resource scope). */
export const RequirePermissions = (
  ...args: [string, ...(string | RequirePermissionsOptions)[]]
): MethodDecorator & ClassDecorator => SetMetadata(REQUIRED_PERMISSIONS_KEY, requirement('all', args));

/** ANY of the listed permissions. */
export const RequireAnyPermission = (
  ...args: [string, ...(string | RequirePermissionsOptions)[]]
): MethodDecorator & ClassDecorator => SetMetadata(REQUIRED_PERMISSIONS_KEY, requirement('any', args));

/** Explicit "any active member" for a tenant route. */
export const MemberOnly = (): MethodDecorator & ClassDecorator => SetMetadata(MEMBER_ONLY_KEY, true);

/** Tenant route stays available while the organization is SUSPENDED (MULTI-TENANCY §7). */
export const AllowSuspendedOrg = (): MethodDecorator & ClassDecorator => SetMetadata(ALLOW_SUSPENDED_ORG_KEY, true);

// ---- route metadata scanning (boot-time check, test harnesses) ---------------------------------------

export interface DeclaredRoute {
  controller: string;
  handler: string;
  method: string;
  /** Controller path + method path, without global prefix, leading `/`. */
  path: string;
  requirement: PermissionRequirement | undefined;
  memberOnly: boolean;
}

type AnyClass = abstract new (...args: never[]) => unknown;

const joinPath = (...parts: string[]) =>
  `/${parts
    .flatMap((p) => p.split('/'))
    .filter(Boolean)
    .join('/')}`;

/** All routes a controller class declares (every controller path × method path). */
export function declaredRoutes(controller: AnyClass): DeclaredRoute[] {
  const routes: DeclaredRoute[] = [];
  const controllerPaths = ([] as string[]).concat(
    (Reflect.getMetadata(PATH_METADATA, controller) as string | string[] | undefined) ?? '',
  );
  const proto = controller.prototype as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(proto)) {
    const handler = proto[name];
    if (name === 'constructor' || typeof handler !== 'function') continue;
    const methodPaths = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
    if (methodPaths === undefined) continue;
    const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod] ?? 'ALL';
    const meta = <T>(key: string): T | undefined =>
      (Reflect.getMetadata(key, handler) as T | undefined) ?? (Reflect.getMetadata(key, controller) as T | undefined);
    for (const cp of controllerPaths)
      for (const mp of ([] as string[]).concat(methodPaths))
        routes.push({
          controller: controller.name,
          handler: name,
          method,
          path: joinPath(cp, mp),
          requirement: meta<PermissionRequirement>(REQUIRED_PERMISSIONS_KEY),
          memberOnly: meta<boolean>(MEMBER_ONLY_KEY) === true,
        });
  }
  return routes;
}

export const isTenantRoutePath = (path: string): boolean =>
  path.split('/').some((segment) => segment === `:${TENANT_ROUTE_PARAM}`);

/** Tenant routes (`:orgId` in the path) declaring neither a permission requirement nor `@MemberOnly()`. */
export function findUndecoratedTenantRoutes(controllers: readonly AnyClass[]): DeclaredRoute[] {
  return controllers
    .flatMap((c) => declaredRoutes(c))
    .filter((r) => isTenantRoutePath(r.path) && !r.requirement?.permissions.length && !r.memberOnly);
}

/** Throws (fails startup) when any tenant route is undecorated (AUTHORIZATION §8). */
export function assertTenantRoutesDeclarePermissions(controllers: readonly AnyClass[]): void {
  const undecorated = findUndecoratedTenantRoutes(controllers);
  if (undecorated.length === 0) return;
  const list = undecorated.map((r) => `${r.method} ${r.path} (${r.controller}.${r.handler})`).join(', ');
  throw new Error(
    `Tenant routes must declare @RequirePermissions, @RequireAnyPermission or @MemberOnly (AUTHORIZATION §8): ${list}`,
  );
}
