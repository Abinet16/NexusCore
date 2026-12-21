import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { ModuleManifest } from '@nexuscore/contracts';
import type { ModuleContext } from './context.js';

export type { ModuleContext } from './context.js';

/** Any class (NestJS module class) — keeps the SDK free of a @nestjs/common dependency. */
export type Constructor<T = unknown> = new (...args: any[]) => T; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface DomainEvent<P = unknown> {
  type: string;
  organizationId: string;
  payload: P;
  occurredAt: string;
}

export interface ModuleLifecycleHooks {
  /** Seed defaults; must be idempotent (timeout 60s). */
  onInstall?(ctx: ModuleContext): Promise<void>;
  onActivate?(ctx: ModuleContext): Promise<void>;
  onDeactivate?(ctx: ModuleContext): Promise<void>;
  onUninstall?(ctx: ModuleContext): Promise<void>;
  onConfigurationChanged?(ctx: ModuleContext, previous: unknown, next: unknown): Promise<void>;
}

export interface ServerModuleDefinition {
  manifest: ModuleManifest;
  /** NestJS module with the module's controllers/services. */
  nestModule: Constructor;
  hooks?: ModuleLifecycleHooks;
  eventHandlers?: Record<string, (event: DomainEvent, ctx: ModuleContext) => Promise<void>>;
  /** Delete the module's data for an org after the retention period. */
  purge?: (ctx: ModuleContext) => Promise<void>;
}

const HOOK_NAMES = ['onInstall', 'onActivate', 'onDeactivate', 'onUninstall'] as const;

/**
 * Declare a module's server part. Checks that manifest `lifecycle` flags and provided hooks agree,
 * and that event handlers are declared in `events.subscribes`.
 */
export function defineServerModule(def: ServerModuleDefinition): ServerModuleDefinition {
  const id = def.manifest.id;
  if (typeof def.nestModule !== 'function') throw new Error(`defineServerModule(${id}): nestModule must be a class`);
  for (const h of HOOK_NAMES) {
    const declared = def.manifest.lifecycle?.[h] === true;
    const provided = typeof def.hooks?.[h] === 'function';
    if (declared && !provided)
      throw new Error(`defineServerModule(${id}): manifest.lifecycle.${h} is true but hooks.${h} is missing`);
    if (provided && !declared)
      throw new Error(`defineServerModule(${id}): hooks.${h} is provided but manifest.lifecycle.${h} is not true`);
  }
  const subscribed = new Set(def.manifest.events?.subscribes ?? []);
  for (const e of Object.keys(def.eventHandlers ?? {})) {
    if (!subscribed.has(e))
      throw new Error(`defineServerModule(${id}): handler for "${e}" requires it in manifest.events.subscribes`);
  }
  return def;
}

/* ------------------------------------------------------------------ */
/* SDK service tokens (provided by core; the only API modules may use) */
/* ------------------------------------------------------------------ */

export const PLUGIN_AUTHZ = Symbol.for('nexuscore.plugin.authz');
export const PLUGIN_ENTITLEMENTS = Symbol.for('nexuscore.plugin.entitlements');
export const PLUGIN_AUDIT = Symbol.for('nexuscore.plugin.audit');
export const PLUGIN_NOTIFICATIONS = Symbol.for('nexuscore.plugin.notifications');
export const PLUGIN_SETTINGS = Symbol.for('nexuscore.plugin.settings');
export const PLUGIN_DB = Symbol.for('nexuscore.plugin.db');
export const PLUGIN_EVENTS = Symbol.for('nexuscore.plugin.events');
export const PLUGIN_MEMBERS = Symbol.for('nexuscore.plugin.members');
export const PLUGIN_INSIGHTS = Symbol.for('nexuscore.plugin.insights');

/** Aliases using the "module context" naming. */
export const MODULE_AUTHZ = PLUGIN_AUTHZ;
export const MODULE_ENTITLEMENTS = PLUGIN_ENTITLEMENTS;
export const MODULE_AUDIT = PLUGIN_AUDIT;
export const MODULE_SETTINGS = PLUGIN_SETTINGS;
export const MODULE_DB = PLUGIN_DB;
export const MODULE_EVENTS = PLUGIN_EVENTS;
/** Request/hook-scoped {@link ModuleContext} provider. */
export const MODULE_CONTEXT = Symbol.for('nexuscore.plugin.context');

export interface ResourceRef {
  type: string;
  id: string;
}

export interface PluginAuthz {
  /** Throws 403 when the actor lacks `permission` (optionally on `resource`). */
  assert(ctx: ModuleContext, permission: string, resource?: ResourceRef): Promise<void>;
  can(ctx: ModuleContext, permission: string, resource?: ResourceRef): Promise<boolean>;
  /** Resource ids of `resourceType` the actor may access with `permission`; `'all'` when org-wide. */
  resolveAccessibleScopes(ctx: ModuleContext, permission: string, resourceType: string): Promise<'all' | string[]>;
}

export interface FeatureSnapshot {
  enabled: boolean;
  limit: number | null;
  used?: number;
}

export interface PluginEntitlements {
  assertFeature(ctx: ModuleContext, featureKey: string): Promise<void>;
  assertWithinLimit(ctx: ModuleContext, featureKey: string, increment?: number): Promise<void>;
  getSnapshot(ctx: ModuleContext): Promise<Readonly<Record<string, FeatureSnapshot>>>;
  /** Consume metered usage (Redis UsageMeter). */
  consume(ctx: ModuleContext, featureKey: string, amount?: number): Promise<void>;
}

export interface PluginAuditRecord {
  /** `<moduleKey>.<verb>`; the prefix is enforced by core. */
  action: string;
  resourceType: string;
  resourceId?: string;
  metadata?: Record<string, unknown>;
}

export interface PluginAudit {
  record(ctx: ModuleContext, entry: PluginAuditRecord): Promise<void>;
}

export interface PluginNotifications {
  /** `type` must be `<moduleKey>.<x>`. */
  notify(
    userIds: string[],
    notification: { type: string; title: string; body?: string; data?: Record<string, unknown> },
  ): Promise<void>;
}

export interface PluginSettings {
  /** The org's current module configuration (defaults merged). */
  getConfiguration<T = Record<string, unknown>>(ctx: ModuleContext): Promise<Readonly<T>>;
}

/** Tenant-scoped data access restricted to the module's own models (opaque to the SDK; Prisma-shaped in core). */
export interface PluginDb<Client = unknown> {
  tenantClient(ctx: ModuleContext): Client;
}

export interface PluginEvents {
  /** Event name must be `<moduleKey>.<event>`; published through the outbox. */
  emit(name: string, payload: unknown, ctx: ModuleContext): Promise<void>;
}

export interface PluginMemberSummary {
  id: string;
  name: string;
  avatarUrl?: string | null;
}

export interface PluginMembers {
  getMembers(ctx: ModuleContext, ids: string[]): Promise<PluginMemberSummary[]>;
}

/** Half-open window `[from, to)` of an insights query; core caps it (max 366 days) and rejects `from >= to`. */
export interface InsightsRange {
  from: Date;
  to: Date;
}

export interface DailyCount {
  /** UTC day, `YYYY-MM-DD`. */
  date: string;
  count: number;
}

export interface ActivityInsights {
  total: number;
  byDay: DailyCount[];
  /** Most frequent audit actions of the window, descending (at most 20). */
  byAction: { action: string; count: number }[];
}

export interface MemberInsights {
  /** Current members (active + suspended; removed memberships are not counted). */
  total: number;
  active: number;
  suspended: number;
  /** Memberships created within the window (any status), per UTC day. */
  joinedByDay: DailyCount[];
}

/**
 * Read-only, aggregated, tenant-scoped analytics over core data (always the calling org — `ctx.organizationId`, never a
 * parameter). Aggregates only: no rows, actor identities, resource ids or metadata leave core.
 */
export interface PluginInsights {
  getActivity(ctx: ModuleContext, range: InsightsRange): Promise<ActivityInsights>;
  getMemberStats(ctx: ModuleContext, range: InsightsRange): Promise<MemberInsights>;
}

/**
 * Route-handler parameter: the {@link ModuleContext} of the current module request (`/orgs/:orgId/m/<key>/**`), created by
 * core's ModuleActiveGuard. Throws when used on a route that is not a module route.
 */
export const CurrentModuleContext = createParamDecorator((_data: unknown, host: ExecutionContext): ModuleContext => {
  const ctx = host.switchToHttp().getRequest<{ moduleContext?: ModuleContext }>().moduleContext;
  if (!ctx) throw new Error('CurrentModuleContext used on a route that is not a module route');
  return ctx;
});
