/**
 * ModulesRegistryService (P8-2, PLUGIN-ARCHITECTURE §2.1/§3): validates the statically bundled manifests and
 * idempotently syncs `modules`, `module_versions`, `module_dependencies`, module `permissions` and system-role
 * grants. Nothing is ever deleted: removed manifests are marked DISABLED (`disabled_reason='registry_sync'`) and re-enabled when bundled again — a
 * platform admin's DISABLED is never undone by sync — removed permissions are deprecated.
 * `authz_version` is bumped (once) only when permissions/grants actually changed.
 */
import { Inject, Injectable, type OnApplicationBootstrap, Optional } from '@nestjs/common';
import {
  type AdminUpdateModuleRequest,
  BUNDLED_MODULE_MANIFESTS,
  type EntitlementSnapshot,
  type ModuleManifest,
} from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import { compareSemver as cmp } from '@nexuscore/plugin-sdk';
import { AppException, InjectConfig, LOGGER } from '@nexuscore/service-kit';

import type { CoreApiConfig } from '../../../config/core-api.config.js';
import { TransactionHost } from '../../../database/transaction-host.js';
import { AuditService } from '../../audit-logs/application/audit.service.js';
import type { RequestTenant } from '../../auth/auth.types.js';
import { AuthzVersionPublisher } from '../../authorization/application/authz-version.publisher.js';
import { EntitlementsClient } from '../../entitlements/application/entitlements.client.js';
import { manifestChecksum, type RegistryIssue, validateRegistry } from '../domain/registry-rules.js';
import { satisfiesRange } from '../domain/semver-range.js';
import { ModulesRegistryRepository } from '../infrastructure/modules-registry.repository.js';

/** DI token for the manifest list (defaults to BUNDLED_MODULE_MANIFESTS; tests inject fixtures). */
export const MODULE_MANIFESTS = Symbol.for('core-api.modules-registry.manifests');

const SYNC_LOCK_KEY = 727_001;

export interface SyncResult {
  registered: string[];
  disabled: string[];
  /** Previously sync-disabled modules whose manifest is bundled again. */
  reenabled: string[];
  skipped: RegistryIssue[];
  permissionsChanged: boolean;
  authzBumpedOrganizations: number;
}

export type BlockedReason =
  | { code: 'FEATURE_MISSING'; feature: string }
  | { code: 'DEPENDENCY_NOT_ACTIVE'; module: string; range: string }
  | { code: 'ENTITLEMENTS_UNAVAILABLE' }
  | { code: 'ALREADY_INSTALLED' };

export interface AdminModuleDetail {
  key: string;
  name: string;
  description: string;
  category: string | null;
  status: string;
  isFirstParty: boolean;
  installationCount: number;
  versions: {
    version: string;
    manifestChecksum: string;
    isPublished: boolean;
    releasedAt: Date | null;
    manifest: unknown;
  }[];
  permissions: { key: string; description: string; scopableResourceTypes: string[]; isDeprecated: boolean }[];
}

export interface CatalogModule {
  key: string;
  name: string;
  description: string;
  category: string | null;
  icon: string | null;
  author: string | null;
  version: string;
  requiredFeatures: string[];
  /** `entitled`: all required features enabled; `missing`: at least one is not; `unknown`: billing unreachable, nothing cached. */
  entitlementStatus: 'entitled' | 'missing' | 'unknown';
  features: { key: string; enabled: boolean | null }[];
  installation: { status: string; version: string } | null;
  installable: boolean;
  blockedReasons: BlockedReason[];
}

@Injectable()
export class ModulesRegistryService implements OnApplicationBootstrap {
  constructor(
    private readonly repo: ModulesRegistryRepository,
    private readonly transactions: TransactionHost,
    private readonly audit: AuditService,
    private readonly publisher: AuthzVersionPublisher,
    private readonly entitlements: EntitlementsClient,
    @InjectConfig() private readonly config: CoreApiConfig,
    @Inject(LOGGER) private readonly logger: Logger,
    @Optional() @Inject(MODULE_MANIFESTS) private readonly manifests: readonly unknown[] = BUNDLED_MODULE_MANIFESTS,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.MODULE_REGISTRY_SYNC_ENABLED) return;
    // Invalid manifests / registry conflicts propagate: boot fails (dev/test) — production skips (see sync()).
    const result = await this.sync();
    this.logger.info(
      {
        registered: result.registered,
        disabled: result.disabled,
        reenabled: result.reenabled,
        skipped: result.skipped.length,
      },
      'module registry synced',
    );
  }

  async sync(actor?: { userId: string }): Promise<SyncResult> {
    const strict = this.config.NODE_ENV !== 'production';
    let toPublish: { id: string; authzVersion: number }[] = [];
    const result = await this.transactions.run(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SYNC_LOCK_KEY})`;
        const [stored, owners] = await Promise.all([this.repo.storedState(tx), this.repo.permissionOwners(tx)]);
        const { valid, issues } = validateRegistry(this.manifests, { stored, storedPermissionOwners: owners });
        // Same version, different content is always a boot error (§3 step 2).
        const immutable = issues.filter((i) => i.code === 'CHECKSUM_MISMATCH');
        if (immutable.length || (strict && issues.length)) {
          throw new Error(
            `Module registry sync rejected:\n${issues.map((i) => `  - [${i.moduleId}] ${i.code}: ${i.message}`).join('\n')}`,
          );
        }
        for (const i of issues)
          this.logger.error({ moduleId: i.moduleId, code: i.code }, `manifest skipped: ${i.message}`);

        const registered: string[] = [];
        const changedModules: string[] = [];
        let grantsChanged = false;
        let permissionsChanged = false;
        for (const m of dependencyOrder(valid)) {
          const outcome = await this.repo.syncModule(tx, m, manifestChecksum(m));
          if (outcome.versionRegistered) registered.push(`${m.id}@${m.version}`);
          if (outcome.permissionsChanged) changedModules.push(m.id);
          grantsChanged ||= outcome.grantsChanged;
          permissionsChanged ||= outcome.permissionsChanged;
        }
        const bundledIds = this.manifests
          .map((m) => (m as { id?: unknown } | null)?.id)
          .filter((x): x is string => typeof x === 'string');
        const disabled = await this.repo.disableRemoved(tx, bundledIds);
        const reenabled = await this.repo.reenableReturned(tx, bundledIds);

        let bumped: { id: string; authzVersion: number }[] = [];
        if (permissionsChanged) bumped = await this.repo.bumpAuthz(tx, grantsChanged ? null : changedModules);
        if (registered.length || permissionsChanged || disabled.length || reenabled.length) {
          await this.audit.record(tx, {
            organizationId: null,
            actor: actor ? { type: 'PLATFORM_ADMIN', userId: actor.userId } : { type: 'SYSTEM' },
            action: 'modules.registry_synced',
            metadata: {
              registered,
              disabled,
              reenabled,
              permissionsChanged,
              skipped: issues.map((i) => `${i.moduleId}:${i.code}`),
            },
          });
        }
        toPublish = bumped;
        return {
          registered,
          disabled,
          reenabled,
          skipped: issues,
          permissionsChanged,
          authzBumpedOrganizations: bumped.length,
        };
      },
      { timeout: 60_000, maxWait: 30_000 },
    );
    for (const o of toPublish) await this.publisher.publish(o.id, o.authzVersion);
    return result;
  }

  // ---- platform reads -------------------------------------------------------------------------

  async adminList() {
    return (await this.repo.listModules()).map((m) => ({
      key: m.key,
      name: m.name,
      description: m.description,
      category: m.category,
      status: m.status,
      /** Only ACTIVE modules are offered in org catalogs and installable. */
      platformEnabled: m.status === 'ACTIVE',
      isFirstParty: m.isFirstParty,
      latestVersion: latestOf(m.versions)?.version ?? null,
      versions: m.versions.map((v) => v.version),
      permissionCount: m._count.permissions,
      installationCount: m._count.installations,
      updatedAt: m.updatedAt,
    }));
  }

  async adminDetail(key: string): Promise<AdminModuleDetail> {
    const m = await this.repo.findModule(key);
    if (!m) throw new AppException('NOT_FOUND', 'Module not found.');
    return {
      key: m.key,
      name: m.name,
      description: m.description,
      category: m.category,
      status: m.status,
      isFirstParty: m.isFirstParty,
      installationCount: m._count.installations,
      versions: m.versions.map((v) => ({
        version: v.version,
        manifestChecksum: v.manifestChecksum,
        isPublished: v.isPublished,
        releasedAt: v.releasedAt,
        manifest: v.manifest,
      })),
      permissions: m.permissions,
    };
  }

  /**
   * PATCH /admin/modules/:moduleKey (PLATFORM_ADMIN): platform-wide enable/disable/deprecate. Non-active modules drop out
   * of the org catalog and cannot be installed; existing installations are untouched. Idempotent; audited on change.
   */
  async adminSetStatus(
    actor: { userId: string },
    key: string,
    input: AdminUpdateModuleRequest,
  ): Promise<AdminModuleDetail> {
    const to = input.status.toUpperCase() as 'ACTIVE' | 'DEPRECATED' | 'DISABLED';
    await this.transactions.run(async (tx) => {
      const from = await this.repo.setStatus(tx, key, to);
      if (from === null) throw new AppException('NOT_FOUND', 'Module not found.');
      if (from === to) return;
      await this.audit.record(tx, {
        organizationId: null,
        actor: { type: 'PLATFORM_ADMIN', userId: actor.userId },
        action: 'platform.module_status_changed',
        resource: { type: 'module', id: key },
        metadata: { from: from.toLowerCase(), to: to.toLowerCase() },
      });
    });
    return this.adminDetail(key);
  }

  // ---- org marketplace --------------------------------------------------------------------------

  async catalog(tenant: RequestTenant): Promise<CatalogModule[]> {
    const [modules, installations, resolved] = await Promise.all([
      this.repo.listModules('ACTIVE'),
      this.repo.orgInstallations(tenant.organizationId),
      this.entitlements.resolve(tenant.organizationId, { mode: 'read', mirrorVersion: tenant.entitlementsVersion }),
    ]);
    const snapshot: EntitlementSnapshot | null = resolved?.response.snapshot ?? null;
    const installed = new Map(installations.map((i) => [i.module.key, i]));

    return modules.flatMap((m): CatalogModule[] => {
      const latest = latestOf(m.versions);
      if (!latest?.isPublished) return [];
      const manifest = latest.manifest as unknown as ModuleManifest;
      const features = manifest.requiredFeatures.map((key) => ({
        key,
        enabled: snapshot ? (snapshot.features[key]?.enabled ?? false) : null,
      }));
      const blocked: BlockedReason[] = [];
      if (!snapshot) blocked.push({ code: 'ENTITLEMENTS_UNAVAILABLE' });
      else for (const f of features) if (!f.enabled) blocked.push({ code: 'FEATURE_MISSING', feature: f.key });
      for (const d of manifest.dependencies) {
        const dep = installed.get(d.id);
        if (dep?.status !== 'ACTIVE' || !satisfiesRange(dep.moduleVersion.version, d.version)) {
          blocked.push({ code: 'DEPENDENCY_NOT_ACTIVE', module: d.id, range: d.version });
        }
      }
      const own = installed.get(m.key);
      if (own && own.status !== 'UNINSTALLED' && own.status !== 'FAILED') blocked.push({ code: 'ALREADY_INSTALLED' });
      return [
        {
          key: m.key,
          name: m.name,
          description: m.description,
          category: m.category,
          icon: manifest.icon ?? null,
          author: manifest.author ?? null,
          version: latest.version,
          requiredFeatures: manifest.requiredFeatures,
          entitlementStatus: !snapshot ? 'unknown' : features.every((f) => f.enabled) ? 'entitled' : 'missing',
          features,
          installation: own ? { status: own.status, version: own.moduleVersion.version } : null,
          installable: blocked.length === 0,
          blockedReasons: blocked,
        },
      ];
    });
  }
}

function latestOf<T extends { version: string }>(versions: T[]): T | undefined {
  return [...versions].sort((a, b) => cmp(b.version, a.version))[0];
}

/** Dependencies before dependents (the registry has already rejected cycles). */
function dependencyOrder(manifests: ModuleManifest[]): ModuleManifest[] {
  const byId = new Map(manifests.map((m) => [m.id, m]));
  const out: ModuleManifest[] = [];
  const seen = new Set<string>();
  const visit = (m: ModuleManifest) => {
    if (seen.has(m.id)) return;
    seen.add(m.id);
    for (const d of m.dependencies) {
      const dep = byId.get(d.id);
      if (dep) visit(dep);
    }
    out.push(m);
  };
  [...manifests].sort((a, b) => (a.id < b.id ? -1 : 1)).forEach(visit);
  return out;
}
