/**
 * ModuleLifecycleRunner — executes installation lifecycle jobs (PLUGIN-ARCHITECTURE §4/§5): INSTALLING →
 * onInstall + onActivate → ACTIVE (or FAILED), UNINSTALLING → onUninstall → UNINSTALLED. Runs in-process right
 * after the request's commit (the request returns 201/202 with the transitional status); a boot-time sweep
 * re-runs jobs stuck by a crash. Hooks are idempotent by contract, so a re-run is safe; a Redis lock keeps one
 * runner per installation, and every status change is a guarded transition (exactly-once outcome).
 */
import { Inject, Injectable, type OnApplicationBootstrap, Optional } from '@nestjs/common';
import { EVENT_TYPES, type ModuleManifest } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import type { ModuleContext, ModuleLifecycleHooks } from '@nexuscore/plugin-sdk/server';
import { LOGGER, REDIS_CLIENT, type Redis, writeOutboxEvent } from '@nexuscore/service-kit';

import { TransactionHost } from '../../../database/transaction-host.js';
import { AuditService } from '../../audit-logs/application/audit.service.js';
import { AuthzChangeService } from '../../authorization/application/authz-change.service.js';
import {
  type InstallationRow,
  ModuleInstallationsRepository,
} from '../infrastructure/module-installations.repository.js';
import { ServerModuleRegistry } from './server-modules.registry.js';

export const HOOK_TIMEOUT_MS = Symbol.for('core-api.module-installations.hook-timeout');
const DEFAULT_HOOK_TIMEOUT_MS = 60_000;
const LOCK_TTL_SECONDS = 180;
const STUCK_AFTER_MS = 2 * 60_000;

export type HookName = 'onInstall' | 'onActivate' | 'onDeactivate' | 'onUninstall';

export class HookFailedError extends Error {
  constructor(
    readonly hook: HookName,
    cause: unknown,
  ) {
    super(`${hook} failed: ${cause instanceof Error ? cause.message : String(cause)}`.slice(0, 500));
  }
}

@Injectable()
export class ModuleLifecycleRunner implements OnApplicationBootstrap {
  private readonly pending = new Set<Promise<void>>();

  constructor(
    private readonly repo: ModuleInstallationsRepository,
    private readonly transactions: TransactionHost,
    private readonly authzChange: AuthzChangeService,
    private readonly audit: AuditService,
    private readonly servers: ServerModuleRegistry,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(LOGGER) private readonly logger: Logger,
    @Optional() @Inject(HOOK_TIMEOUT_MS) private readonly hookTimeoutMs: number = DEFAULT_HOOK_TIMEOUT_MS,
  ) {}

  onApplicationBootstrap(): void {
    void this.repo
      .stuck(new Date(Date.now() - STUCK_AFTER_MS))
      .then((rows) => rows.forEach((r) => this.dispatch(r.organizationId, r.id)))
      .catch((err) => this.logger.warn({ err }, 'module lifecycle recovery scan failed'));
  }

  /** Starts a job without blocking the caller. */
  dispatch(organizationId: string, installationId: string): void {
    const p: Promise<void> = this.run(organizationId, installationId)
      .catch((err) => this.logger.error({ err, installationId }, 'module lifecycle job crashed'))
      .finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  /** Resolves when all in-flight jobs finished (tests, graceful shutdown). */
  async idle(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  contextFor(row: InstallationRow, actor: { userId?: string | null } = {}): ModuleContext {
    return {
      organizationId: row.organizationId,
      moduleKey: row.module.key,
      installationId: row.id,
      configuration: (row.configuration?.values as Record<string, unknown> | undefined) ?? {},
      actor: actor.userId ? { type: 'user', userId: actor.userId } : { type: 'system' },
    };
  }

  /** Runs one hook (if the module's server part provides it) with the timeout; throws {@link HookFailedError}. */
  async runHook(row: InstallationRow, hook: HookName, actor: { userId?: string | null } = {}): Promise<void> {
    const fn = this.servers.get(row.module.key)?.hooks?.[hook] as ModuleLifecycleHooks[HookName];
    if (!fn) return;
    const hooks = this.servers.get(row.module.key)!.hooks!;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        fn.call(hooks, this.contextFor(row, actor)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`timed out after ${this.hookTimeoutMs}ms`)), this.hookTimeoutMs);
        }),
      ]);
    } catch (error) {
      throw new HookFailedError(hook, error);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Optional `onConfigurationChanged` hook; best effort (the change is already committed): failures are logged. */
  async configurationChanged(
    row: InstallationRow,
    previous: unknown,
    next: unknown,
    actor: { userId?: string | null },
  ): Promise<void> {
    const hooks = this.servers.get(row.module.key)?.hooks;
    if (!hooks?.onConfigurationChanged) return;
    try {
      await hooks.onConfigurationChanged(
        this.contextFor({ ...row, configuration: { values: next as never, schemaVersion: '' } }, actor),
        previous,
        next,
      );
    } catch (err) {
      this.logger.warn({ err, moduleKey: row.module.key }, 'onConfigurationChanged failed');
    }
  }

  async run(organizationId: string, installationId: string): Promise<void> {
    const lockKey = `modlife:${installationId}`;
    if ((await this.redis.set(lockKey, '1', 'EX', LOCK_TTL_SECONDS, 'NX')) !== 'OK') return;
    try {
      const row = await this.repo.findById(organizationId, installationId);
      if (!row) return;
      if (row.status === 'INSTALLING') await this.install(row);
      else if (row.status === 'UNINSTALLING') await this.uninstall(row);
    } finally {
      await this.redis.del(lockKey).catch(() => undefined);
    }
  }

  private eventPayload(row: InstallationRow) {
    return {
      organizationId: row.organizationId,
      moduleKey: row.module.key,
      version: row.moduleVersion.version,
      installationId: row.id,
    };
  }

  private async install(row: InstallationRow): Promise<void> {
    const actor = { userId: row.installedById };
    const auditActor = row.installedById
      ? { type: 'USER' as const, userId: row.installedById }
      : { type: 'SYSTEM' as const };
    const resource = { type: 'module_installation', id: row.id };
    try {
      await this.runHook(row, 'onInstall', actor);
      await this.runHook(row, 'onActivate', actor);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await this.transactions.run(async (tx) => {
        const moved = await this.repo.transition(tx, row.organizationId, row.id, ['INSTALLING'], 'FAILED', {
          failureReason: reason,
        });
        if (!moved) return;
        await this.audit.record(tx, {
          organizationId: row.organizationId,
          actor: auditActor,
          action: 'modules.install_failed',
          outcome: 'FAILURE',
          resource,
          metadata: { moduleKey: row.module.key, version: row.moduleVersion.version, reason },
        });
      });
      this.logger.warn({ installationId: row.id, moduleKey: row.module.key, reason }, 'module install failed');
      return;
    }
    await this.authzChange.run(row.organizationId, async ({ tx }) => {
      const now = new Date();
      const moved = await this.repo.transition(tx, row.organizationId, row.id, ['INSTALLING'], 'ACTIVE', {
        installedAt: now,
        activatedAt: now,
        failureReason: null,
      });
      if (!moved) return;
      await this.audit.record(tx, {
        organizationId: row.organizationId,
        actor: auditActor,
        action: 'modules.installed',
        resource,
        metadata: { moduleKey: row.module.key, version: row.moduleVersion.version },
      });
      await writeOutboxEvent(tx, {
        source: 'core-api',
        type: EVENT_TYPES.MODULE_INSTALLED,
        aggregateType: 'module_installation',
        aggregateId: row.id,
        organizationId: row.organizationId,
        payload: this.eventPayload(row),
      });
      if (row.installedById) {
        const name = row.module.name;
        await writeOutboxEvent(tx, {
          source: 'core-api',
          type: EVENT_TYPES.NOTIFICATION_REQUESTED,
          aggregateType: 'module_installation',
          aggregateId: row.id,
          organizationId: row.organizationId,
          payload: {
            recipients: { kind: 'users', userIds: [row.installedById] },
            type: 'module.installed',
            title: `${name} installed`,
            body: `${name} is now installed and active.`,
            actionUrl: '/settings/modules',
            data: { moduleKey: row.module.key },
            channels: ['in_app'],
          },
        });
      }
    });
  }

  private async uninstall(row: InstallationRow): Promise<void> {
    const auditActor = row.installedById
      ? { type: 'USER' as const, userId: row.installedById }
      : { type: 'SYSTEM' as const };
    const resource = { type: 'module_installation', id: row.id };
    try {
      await this.runHook(row, 'onUninstall', { userId: row.installedById });
    } catch (error) {
      // stays UNINSTALLING (retried by recovery / a repeated DELETE); the failure is recorded
      const reason = error instanceof Error ? error.message : String(error);
      await this.transactions.run(async (tx) => {
        await this.repo.setFailureReason(tx, row.organizationId, row.id, reason);
        await this.audit.record(tx, {
          organizationId: row.organizationId,
          actor: auditActor,
          action: 'modules.uninstall_failed',
          outcome: 'FAILURE',
          resource,
          metadata: { moduleKey: row.module.key, reason },
        });
      });
      return;
    }
    await this.authzChange.run(row.organizationId, async ({ tx }) => {
      const moved = await this.repo.transition(tx, row.organizationId, row.id, ['UNINSTALLING'], 'UNINSTALLED', {
        uninstalledAt: new Date(),
        failureReason: null,
      });
      if (!moved) return;
      await this.audit.record(tx, {
        organizationId: row.organizationId,
        actor: auditActor,
        action: 'modules.uninstalled',
        resource,
        metadata: {
          moduleKey: row.module.key,
          dataRetentionDays: (row.moduleVersion.manifest as unknown as ModuleManifest).uninstall.dataRetentionDays,
        },
      });
      await writeOutboxEvent(tx, {
        source: 'core-api',
        type: EVENT_TYPES.MODULE_UNINSTALLED,
        aggregateType: 'module_installation',
        aggregateId: row.id,
        organizationId: row.organizationId,
        payload: this.eventPayload(row),
      });
    });
  }
}
