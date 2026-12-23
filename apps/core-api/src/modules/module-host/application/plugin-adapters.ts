/**
 * Core-side implementations of the SDK service tokens (PLUGIN-ARCHITECTURE §6): thin adapters over core services,
 * scoped to the calling module (audit actions `module.<key>.<verb>`, namespaced events/notifications).
 */
import { Injectable } from '@nestjs/common';
import type { AccessibleScopes } from '@nexuscore/contracts';
import type {
  ActivityInsights,
  FeatureSnapshot,
  InsightsRange,
  MemberInsights,
  PluginInsights,
  PluginAudit,
  PluginAuditRecord,
  PluginAuthz,
  PluginDb,
  PluginEntitlements,
  PluginEvents,
  PluginMembers,
  PluginMemberSummary,
  PluginNotifications,
  PluginSettings,
  ResourceRef,
} from '@nexuscore/plugin-sdk/server';
import type { ModuleContext } from '@nexuscore/plugin-sdk';
import { AppException, resolveAccessibleScopes, RequestContext, writeOutboxEvent } from '@nexuscore/service-kit';

import { TransactionHost } from '../../../database/transaction-host.js';
import { AuditService } from '../../audit-logs/application/audit.service.js';
import { AuthorizationService } from '../../authorization/application/authorization.service.js';
import { EntitlementsClient } from '../../entitlements/application/entitlements.client.js';
import { ModuleInstallationsRepository } from '../../module-installations/infrastructure/module-installations.repository.js';
import { ServerModuleRegistry } from '../../module-installations/application/server-modules.registry.js';
import { restrictToModuleModels } from '../domain/restricted-db.js';
import { ModuleHostRepository } from '../infrastructure/module-host.repository.js';
import { tenantOf } from '../module-context.js';

const requireTenant = (ctx: ModuleContext) => {
  const tenant = tenantOf(ctx);
  if (!tenant) throw new Error('PLUGIN_AUTHZ is only available inside a module HTTP request');
  return tenant;
};

const assertPrefix = (ctx: ModuleContext, name: string, what: string) => {
  if (!name.startsWith(`${ctx.moduleKey}.`))
    throw new AppException('VALIDATION_FAILED', `${what} must start with "${ctx.moduleKey}."`, { meta: { name } });
};

@Injectable()
export class PluginAuthzAdapter implements PluginAuthz {
  constructor(private readonly authz: AuthorizationService) {}
  assert(ctx: ModuleContext, permission: string, resource?: ResourceRef) {
    return this.authz.assert(requireTenant(ctx), permission, resource);
  }
  async can(ctx: ModuleContext, permission: string, resource?: ResourceRef) {
    return (await this.authz.can(requireTenant(ctx), permission, resource)).allowed;
  }
  async resolveAccessibleScopes(
    ctx: ModuleContext,
    permission: string,
    resourceType: string,
  ): Promise<'all' | string[]> {
    const tenant = requireTenant(ctx);
    const scopes: AccessibleScopes = resolveAccessibleScopes(
      await this.authz.permissionSet(tenant),
      permission,
      resourceType,
    );
    return scopes.all ? 'all' : scopes.ids;
  }
}

@Injectable()
export class PluginEntitlementsAdapter implements PluginEntitlements {
  constructor(private readonly client: EntitlementsClient) {}
  assertFeature(ctx: ModuleContext, featureKey: string) {
    return this.client.requireFeature(ctx.organizationId, featureKey);
  }
  async assertWithinLimit(ctx: ModuleContext, featureKey: string, increment = 1) {
    const { response } = await this.client.resolve(ctx.organizationId, { mode: 'write' });
    this.client.assertFeature(response.snapshot, featureKey);
    const f = response.snapshot.features[featureKey];
    if (f?.limit !== null && f?.limit !== undefined && (f.used ?? 0) + increment > f.limit)
      throw new AppException('LIMIT_EXCEEDED', 'Your plan limit has been reached.', {
        meta: { feature: featureKey, limit: f.limit, current: f.used ?? 0 },
      });
  }
  async getSnapshot(ctx: ModuleContext) {
    const resolved = await this.client.resolve(ctx.organizationId, { mode: 'read' });
    const out: Record<string, FeatureSnapshot> = {};
    for (const [k, f] of Object.entries(resolved?.response.snapshot.features ?? {}))
      out[k] = { enabled: f.enabled, limit: f.limit, ...(f.used !== undefined ? { used: f.used } : {}) };
    return out;
  }
  async consume(): Promise<void> {
    throw new AppException('INTERNAL_ERROR', 'Metered usage consumption is not available yet.');
  }
}

@Injectable()
export class PluginAuditAdapter implements PluginAudit {
  constructor(
    private readonly transactions: TransactionHost,
    private readonly audit: AuditService,
  ) {}
  async record(ctx: ModuleContext, entry: PluginAuditRecord): Promise<void> {
    assertPrefix(ctx, entry.action, 'Audit action');
    const tenant = tenantOf(ctx);
    await this.transactions.run((tx) =>
      this.audit.record(tx, {
        organizationId: ctx.organizationId,
        actor: ctx.actor.userId
          ? { type: 'USER', userId: ctx.actor.userId, membershipId: tenant?.membershipId ?? null }
          : { type: 'SYSTEM' },
        action: `module.${entry.action}`,
        resource: { type: entry.resourceType, id: entry.resourceId ?? ctx.installationId },
        metadata: { moduleKey: ctx.moduleKey, ...(entry.metadata ?? {}) },
      }),
    );
  }
}

@Injectable()
export class PluginNotificationsAdapter implements PluginNotifications {
  constructor(
    private readonly repo: ModuleHostRepository,
    private readonly servers: ServerModuleRegistry,
  ) {}
  async notify(userIds: string[], n: { type: string; title: string; body?: string; data?: Record<string, unknown> }) {
    const key = n.type.split('.')[0]!;
    const organizationId = RequestContext.get()?.organizationId;
    if (!this.servers.get(key) || !organizationId)
      throw new AppException(
        'VALIDATION_FAILED',
        'Notification type must be "<moduleKey>.<x>" of a registered module, sent from a module request.',
      );
    const members = await this.repo.activeMembers(organizationId, userIds);
    await this.repo.createNotifications(
      members.map((m) => ({
        organizationId,
        userId: m.userId,
        type: n.type,
        title: n.title,
        body: n.body ?? '',
        ...(n.data ? { data: n.data as never } : {}),
      })),
    );
  }
}

@Injectable()
export class PluginSettingsAdapter implements PluginSettings {
  constructor(private readonly installations: ModuleInstallationsRepository) {}
  async getConfiguration<T = Record<string, unknown>>(ctx: ModuleContext): Promise<Readonly<T>> {
    const row = await this.installations.find(ctx.organizationId, ctx.moduleKey);
    const manifest = row?.moduleVersion.manifest as { defaultConfiguration?: object } | undefined;
    return {
      ...(manifest?.defaultConfiguration ?? {}),
      ...((row?.configuration?.values as object | undefined) ?? {}),
    } as T;
  }
}

@Injectable()
export class PluginDbAdapter implements PluginDb {
  constructor(private readonly repo: ModuleHostRepository) {}
  tenantClient(ctx: ModuleContext) {
    return restrictToModuleModels(this.repo.tenantClient(ctx.organizationId), ctx.moduleKey);
  }
}

@Injectable()
export class PluginEventsAdapter implements PluginEvents {
  constructor(
    private readonly transactions: TransactionHost,
    private readonly servers: ServerModuleRegistry,
  ) {}
  async emit(name: string, payload: unknown, ctx: ModuleContext): Promise<void> {
    assertPrefix(ctx, name, 'Event name');
    const emits = this.servers.get(ctx.moduleKey)?.manifest.events?.emits ?? [];
    if (!emits.includes(name))
      throw new AppException('VALIDATION_FAILED', `Event "${name}" is not declared in manifest.events.emits`);
    await this.transactions.run((tx) =>
      writeOutboxEvent(tx, {
        source: 'core-api',
        type: name,
        aggregateType: 'module',
        aggregateId: ctx.installationId,
        organizationId: ctx.organizationId,
        payload,
      }),
    );
  }
}

@Injectable()
export class PluginMembersAdapter implements PluginMembers {
  constructor(private readonly repo: ModuleHostRepository) {}
  async getMembers(ctx: ModuleContext, ids: string[]): Promise<PluginMemberSummary[]> {
    const rows = await this.repo.activeMembers(ctx.organizationId, ids);
    return rows.map((r) => ({ id: r.userId, name: r.user.name, avatarUrl: r.user.image }));
  }
}

const MAX_INSIGHTS_DAYS = 366;

/** Aggregated, org-scoped reads over core data for analytics modules (audit activity, membership). */
@Injectable()
export class PluginInsightsAdapter implements PluginInsights {
  constructor(private readonly repo: ModuleHostRepository) {}

  private checked(range: InsightsRange): InsightsRange {
    const { from, to } = range;
    if (!(from instanceof Date) || !(to instanceof Date) || Number.isNaN(+from) || Number.isNaN(+to) || from >= to)
      throw new AppException('VALIDATION_FAILED', 'Invalid date range.');
    if (+to - +from > MAX_INSIGHTS_DAYS * 86_400_000)
      throw new AppException('VALIDATION_FAILED', `The date range may span at most ${MAX_INSIGHTS_DAYS} days.`);
    return range;
  }

  async getActivity(ctx: ModuleContext, range: InsightsRange): Promise<ActivityInsights> {
    const { from, to } = this.checked(range);
    const [byDay, byAction] = await Promise.all([
      this.repo.auditCountsByDay(ctx.organizationId, from, to),
      this.repo.auditCountsByAction(ctx.organizationId, from, to, 20),
    ]);
    return { total: byDay.reduce((n, d) => n + d.count, 0), byDay, byAction };
  }

  async getMemberStats(ctx: ModuleContext, range: InsightsRange): Promise<MemberInsights> {
    const { from, to } = this.checked(range);
    const [byStatus, joinedByDay] = await Promise.all([
      this.repo.membershipCountsByStatus(ctx.organizationId),
      this.repo.membershipJoinsByDay(ctx.organizationId, from, to),
    ]);
    const n = (s: string) => byStatus.get(s) ?? 0;
    // removed memberships are history, not members
    return { total: n('ACTIVE') + n('SUSPENDED'), active: n('ACTIVE'), suspended: n('SUSPENDED'), joinedByDay };
  }
}
