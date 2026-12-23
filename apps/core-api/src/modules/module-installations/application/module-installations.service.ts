/**
 * ModuleInstallationsService (P8-3, PLUGIN-ARCHITECTURE §4/§5; API-CONTRACTS §6.15): install / activate /
 * deactivate / uninstall / configure + reads, with the lifecycle state machine, entitlement (fail closed),
 * dependency and dependent rules, audit of every change and an `authz_version` bump whenever the set of
 * effective module permissions changes (only ACTIVE installations make a module's permissions effective).
 */
import { Injectable } from '@nestjs/common';
import { EVENT_TYPES, type ModuleInstallationStatus, type ModuleManifest } from '@nexuscore/contracts';
import { AppException, writeOutboxEvent } from '@nexuscore/service-kit';

import { TransactionHost } from '../../../database/transaction-host.js';
import { AuditService } from '../../audit-logs/application/audit.service.js';
import type { RequestTenant } from '../../auth/auth.types.js';
import { AuthzChangeService } from '../../authorization/application/authz-change.service.js';
import { EntitlementsClient, type ResolvedEntitlements } from '../../entitlements/application/entitlements.client.js';
import {
  activeDependents,
  applyDefaults,
  canTransition,
  type InstalledRef,
  OCCUPIED_STATUSES,
  unmetDependencies,
  validateConfiguration,
} from '../domain/installation-rules.js';
import {
  type InstallationRow,
  ModuleInstallationsRepository,
} from '../infrastructure/module-installations.repository.js';
import { uninstallModuleSchema } from '../dto/module-installations.dto.js';
import { HookFailedError, ModuleLifecycleRunner } from './module-lifecycle.runner.js';

export interface ModuleInstallationView {
  moduleKey: string;
  name: string;
  version: string;
  status: ModuleInstallationStatus;
  installedById: string | null;
  installedAt: Date | null;
  activatedAt: Date | null;
  deactivatedAt: Date | null;
  uninstalledAt: Date | null;
  failureReason: string | null;
}

export interface ModuleInstallationDetailView extends ModuleInstallationView {
  requiredFeatures: string[];
  dependencies: { id: string; version: string }[];
  permissions: string[];
  configuration: { values: Record<string, unknown>; schema: Record<string, unknown> | null };
}

const manifestOf = (row: InstallationRow) => row.moduleVersion.manifest as unknown as ModuleManifest;
const lower = (s: string) => s.toLowerCase() as ModuleInstallationStatus;
const invalidTransition = (from: string, to: string) =>
  new AppException('INVALID_STATE_TRANSITION', `A module in state "${from.toLowerCase()}" cannot become "${to}".`, {
    meta: { from: from.toLowerCase(), to },
  });

const toView = (row: InstallationRow): ModuleInstallationView => ({
  moduleKey: row.module.key,
  name: row.module.name,
  version: row.moduleVersion.version,
  status: lower(row.status),
  installedById: row.installedById,
  installedAt: row.installedAt,
  activatedAt: row.activatedAt,
  deactivatedAt: row.deactivatedAt,
  uninstalledAt: row.uninstalledAt,
  failureReason: row.failureReason,
});

const refOf = (row: InstallationRow): InstalledRef => ({
  key: row.module.key,
  status: row.status,
  version: row.moduleVersion.version,
  dependencies: manifestOf(row).dependencies,
});

@Injectable()
export class ModuleInstallationsService {
  constructor(
    private readonly repo: ModuleInstallationsRepository,
    private readonly transactions: TransactionHost,
    private readonly authzChange: AuthzChangeService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsClient,
    private readonly runner: ModuleLifecycleRunner,
  ) {}

  // ---- reads -------------------------------------------------------------------------------------

  async list(tenant: RequestTenant): Promise<ModuleInstallationView[]> {
    return (await this.repo.list(tenant.organizationId)).map(toView);
  }

  async get(tenant: RequestTenant, moduleKey: string): Promise<ModuleInstallationDetailView> {
    const row = await this.require(tenant, moduleKey);
    const m = manifestOf(row);
    return {
      ...toView(row),
      requiredFeatures: m.requiredFeatures,
      dependencies: m.dependencies,
      permissions: m.permissions.map((p) => p.key),
      configuration: {
        values: (row.configuration?.values as Record<string, unknown>) ?? {},
        schema: m.configurationSchema ?? null,
      },
    };
  }

  async getConfiguration(tenant: RequestTenant, moduleKey: string) {
    const row = await this.require(tenant, moduleKey);
    return {
      values: (row.configuration?.values as Record<string, unknown>) ?? {},
      schema: manifestOf(row).configurationSchema ?? null,
    };
  }

  private async require(tenant: RequestTenant, moduleKey: string): Promise<InstallationRow> {
    const row = await this.repo.find(tenant.organizationId, moduleKey);
    if (!row || row.status === 'UNINSTALLED') throw new AppException('NOT_FOUND', 'The module is not installed.');
    return row;
  }

  // ---- checks ------------------------------------------------------------------------------------

  /** Required features must be enabled in a CURRENT snapshot (fail closed: billing down → 503). */
  private async assertEntitled(tenant: RequestTenant, manifest: ModuleManifest): Promise<ResolvedEntitlements> {
    const resolved = await this.entitlements.resolve(tenant.organizationId, {
      mode: 'write',
      mirrorVersion: tenant.entitlementsVersion,
    });
    for (const feature of new Set([`module.${manifest.id}`, ...manifest.requiredFeatures]))
      this.entitlements.assertFeature(resolved.response.snapshot, feature);
    return resolved;
  }

  private async assertDependencies(organizationId: string, manifest: ModuleManifest): Promise<void> {
    const installed = new Map((await this.repo.listAll(organizationId)).map((r) => [r.module.key, refOf(r)]));
    const unmet = unmetDependencies(manifest, installed);
    if (unmet.length)
      throw new AppException(
        'BUSINESS_RULE_VIOLATION',
        `Required modules must be installed and active first: ${unmet.map((u) => u.module).join(', ')}.`,
        {
          meta: { rule: 'dependency_not_active', modules: unmet.map((u) => `${u.module}@${u.range}`).join(',') },
        },
      );
  }

  private async assertNoActiveDependents(organizationId: string, moduleKey: string): Promise<void> {
    const dependents = activeDependents(moduleKey, (await this.repo.listAll(organizationId)).map(refOf));
    if (dependents.length)
      throw new AppException('CONFLICT', `Active modules depend on this module: ${dependents.join(', ')}.`, {
        meta: { rule: 'active_dependents', modules: dependents.join(',') },
      });
  }

  private hookFailure(error: unknown): never {
    if (error instanceof HookFailedError)
      throw new AppException('BUSINESS_RULE_VIOLATION', 'The module lifecycle hook failed.', {
        meta: { rule: 'module_hook_failed', hook: error.hook },
        cause: error,
      });
    throw error;
  }

  // ---- commands ----------------------------------------------------------------------------------

  async install(
    tenant: RequestTenant,
    moduleKey: string,
    body: { version?: string | undefined; configuration?: Record<string, unknown> | undefined },
  ): Promise<ModuleInstallationView> {
    const org = tenant.organizationId;
    const published = await this.repo.findPublished(moduleKey, body.version);
    if (!published || published.status !== 'ACTIVE')
      throw new AppException('NOT_FOUND', 'The module (or version) was not found.');
    const manifest = published.manifest;

    const existing = await this.repo.find(org, moduleKey);
    if (existing && (OCCUPIED_STATUSES as readonly string[]).includes(existing.status))
      throw new AppException('CONFLICT', 'The module is already installed.', {
        meta: { rule: 'already_installed', status: lower(existing.status) },
      });

    const { response } = await this.assertEntitled(tenant, manifest);
    await this.assertDependencies(org, manifest);

    const values = applyDefaults(manifest.configurationSchema, manifest.defaultConfiguration, body.configuration);
    const issues = validateConfiguration(manifest.configurationSchema, values);
    if (issues.length)
      throw new AppException('VALIDATION_FAILED', 'The module configuration is invalid.', {
        details: issues.map((i) => ({
          field: i.field ? `configuration.${i.field}` : 'configuration',
          code: i.code,
          message: i.message,
        })),
      });

    const id = await this.authzChange.run(org, async ({ tx }) => {
      await this.entitlements.assertWithinLimit(tx, response.snapshot, 'limit.installed_modules', (inner) =>
        this.repo.occupied(org, inner),
      );
      // re-read under the org lock: a concurrent install of the same module must not both pass
      const current = await this.repo.find(org, moduleKey, tx);
      if (current && (OCCUPIED_STATUSES as readonly string[]).includes(current.status))
        throw new AppException('CONFLICT', 'The module is already installed.', {
          meta: { rule: 'already_installed', status: lower(current.status) },
        });
      const installationId = await this.repo.startInstall(tx, {
        organizationId: org,
        moduleId: published.moduleId,
        moduleVersionId: published.versionId,
        version: published.version,
        userId: tenant.userId,
        values,
        ...(current ? { existingId: current.id } : {}),
      });
      await this.audit.record(tx, {
        organizationId: org,
        actor: { type: 'USER', userId: tenant.userId, membershipId: tenant.membershipId },
        action: 'modules.install_requested',
        resource: { type: 'module_installation', id: installationId },
        metadata: { moduleKey, version: published.version, retry: current?.status === 'FAILED' },
      });
      await writeOutboxEvent(tx, {
        source: 'core-api',
        type: EVENT_TYPES.MODULE_INSTALLING,
        aggregateType: 'module_installation',
        aggregateId: installationId,
        organizationId: org,
        payload: { organizationId: org, moduleKey, version: published.version, installationId },
      });
      return installationId;
    });
    this.runner.dispatch(org, id);
    return toView((await this.repo.findById(org, id))!);
  }

  async activate(tenant: RequestTenant, moduleKey: string): Promise<ModuleInstallationView> {
    const org = tenant.organizationId;
    const row = await this.require(tenant, moduleKey);
    if (!canTransition(lower(row.status), 'active') || row.status !== 'INACTIVE')
      throw invalidTransition(row.status, 'active');
    if (row.module.status !== 'ACTIVE')
      throw new AppException('BUSINESS_RULE_VIOLATION', 'This module is disabled platform-wide.', {
        meta: { rule: 'module_disabled' },
      });
    const manifest = manifestOf(row);
    await this.assertEntitled(tenant, manifest);
    await this.assertDependencies(org, manifest);
    await this.runHookOrFail(row, 'onActivate', tenant);
    await this.authzChange.run(org, async ({ tx }) => {
      const moved = await this.repo.transition(tx, org, row.id, ['INACTIVE'], 'ACTIVE', {
        activatedAt: new Date(),
        failureReason: null,
      });
      if (!moved) throw invalidTransition('changed concurrently', 'active');
      await this.recordChange(tx, tenant, row, 'modules.activated', EVENT_TYPES.MODULE_ACTIVATED);
    });
    return toView((await this.repo.findById(org, row.id))!);
  }

  async deactivate(tenant: RequestTenant, moduleKey: string): Promise<ModuleInstallationView> {
    const org = tenant.organizationId;
    const row = await this.require(tenant, moduleKey);
    if (row.status !== 'ACTIVE') throw invalidTransition(row.status, 'inactive');
    await this.assertNoActiveDependents(org, moduleKey);
    await this.runHookOrFail(row, 'onDeactivate', tenant);
    await this.authzChange.run(org, async ({ tx }) => {
      const moved = await this.repo.transition(tx, org, row.id, ['ACTIVE'], 'INACTIVE', {
        deactivatedAt: new Date(),
        failureReason: null,
      });
      if (!moved) throw invalidTransition('changed concurrently', 'inactive');
      await this.recordChange(tx, tenant, row, 'modules.deactivated', EVENT_TYPES.MODULE_DEACTIVATED, {
        reason: 'manual',
      });
    });
    return toView((await this.repo.findById(org, row.id))!);
  }

  async uninstall(tenant: RequestTenant, moduleKey: string, body: unknown): Promise<ModuleInstallationView> {
    const org = tenant.organizationId;
    const row = await this.require(tenant, moduleKey);
    if (!uninstallModuleSchema.safeParse(body).success)
      throw new AppException('VALIDATION_FAILED', 'Uninstalling requires { "confirm": true }.', {
        details: [{ field: 'confirm', code: 'literal', message: 'must be true' }],
      });
    if (row.status === 'UNINSTALLING') {
      this.runner.dispatch(org, row.id); // retry of a stuck/failed uninstall
      return toView(row);
    }
    if (row.status === 'FAILED') {
      // abandon: nothing ran to completion, nothing to clean up
      await this.transactions.run(async (tx) => {
        if (!(await this.repo.transition(tx, org, row.id, ['FAILED'], 'UNINSTALLED', { uninstalledAt: new Date() })))
          throw invalidTransition('changed concurrently', 'uninstalled');
        await this.recordChange(tx, tenant, row, 'modules.install_abandoned', EVENT_TYPES.MODULE_UNINSTALLED);
      });
      return toView((await this.repo.findById(org, row.id))!);
    }
    if (row.status !== 'ACTIVE' && row.status !== 'INACTIVE') throw invalidTransition(row.status, 'uninstalling');
    await this.assertNoActiveDependents(org, moduleKey);
    await this.authzChange.run(org, async ({ tx }) => {
      const moved = await this.repo.transition(tx, org, row.id, ['ACTIVE', 'INACTIVE'], 'UNINSTALLING', {
        failureReason: null,
      });
      if (!moved) throw invalidTransition('changed concurrently', 'uninstalling');
      await this.audit.record(tx, {
        organizationId: org,
        actor: { type: 'USER', userId: tenant.userId, membershipId: tenant.membershipId },
        action: 'modules.uninstall_requested',
        resource: { type: 'module_installation', id: row.id },
        metadata: { moduleKey, from: lower(row.status) },
      });
    });
    this.runner.dispatch(org, row.id);
    return toView((await this.repo.findById(org, row.id))!);
  }

  async configure(
    tenant: RequestTenant,
    moduleKey: string,
    input: Record<string, unknown>,
  ): Promise<{ values: Record<string, unknown> }> {
    const org = tenant.organizationId;
    const row = await this.require(tenant, moduleKey);
    if (row.status !== 'ACTIVE' && row.status !== 'INACTIVE') throw invalidTransition(row.status, 'configured');
    const manifest = manifestOf(row);
    const values = applyDefaults(manifest.configurationSchema, manifest.defaultConfiguration, input);
    const issues = validateConfiguration(manifest.configurationSchema, values);
    if (issues.length)
      throw new AppException('VALIDATION_FAILED', 'The module configuration is invalid.', {
        details: issues.map((i) => ({
          field: i.field ? `values.${i.field}` : 'values',
          code: i.code,
          message: i.message,
        })),
      });
    const previous = (row.configuration?.values as Record<string, unknown>) ?? {};
    await this.transactions.run(async (tx) => {
      await this.repo.saveConfiguration(tx, org, row.id, values, row.moduleVersion.version, tenant.userId);
      const changed = [...new Set([...Object.keys(previous), ...Object.keys(values)])]
        .filter((k) => JSON.stringify(previous[k]) !== JSON.stringify(values[k]))
        .sort();
      await this.audit.record(tx, {
        organizationId: org,
        actor: { type: 'USER', userId: tenant.userId, membershipId: tenant.membershipId },
        action: 'modules.configured',
        resource: { type: 'module_installation', id: row.id },
        metadata: { moduleKey, changedKeys: changed },
      });
    });
    if (row.status === 'ACTIVE')
      await this.runner.configurationChanged(row, previous, values, { userId: tenant.userId });
    return { values };
  }

  // ---- helpers -----------------------------------------------------------------------------------

  private async runHookOrFail(
    row: InstallationRow,
    hook: 'onActivate' | 'onDeactivate',
    tenant: RequestTenant,
  ): Promise<void> {
    try {
      await this.runner.runHook(row, hook, { userId: tenant.userId });
    } catch (error) {
      await this.transactions.run((tx) =>
        this.audit.record(tx, {
          organizationId: tenant.organizationId,
          actor: { type: 'USER', userId: tenant.userId, membershipId: tenant.membershipId },
          action: `modules.${hook === 'onActivate' ? 'activate' : 'deactivate'}_failed`,
          outcome: 'FAILURE',
          resource: { type: 'module_installation', id: row.id },
          metadata: { moduleKey: row.module.key, reason: error instanceof Error ? error.message : String(error) },
        }),
      );
      this.hookFailure(error);
    }
  }

  private async recordChange(
    tx: Parameters<Parameters<TransactionHost['run']>[0]>[0],
    tenant: RequestTenant,
    row: InstallationRow,
    action: string,
    eventType: (typeof EVENT_TYPES)[keyof typeof EVENT_TYPES],
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    await this.audit.record(tx, {
      organizationId: tenant.organizationId,
      actor: { type: 'USER', userId: tenant.userId, membershipId: tenant.membershipId },
      action,
      resource: { type: 'module_installation', id: row.id },
      metadata: { moduleKey: row.module.key, version: row.moduleVersion.version, ...extra },
    });
    await writeOutboxEvent(tx, {
      source: 'core-api',
      type: eventType,
      aggregateType: 'module_installation',
      aggregateId: row.id,
      organizationId: tenant.organizationId,
      payload: {
        organizationId: tenant.organizationId,
        moduleKey: row.module.key,
        version: row.moduleVersion.version,
        installationId: row.id,
      },
    });
  }
}
