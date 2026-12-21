import { Injectable } from '@nestjs/common';
import type { ModuleManifest } from '@nexuscore/contracts';
import type { ModuleStatus, Prisma } from '@nexuscore/db-core';
import { compareSemver } from '@nexuscore/plugin-sdk';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';
import type { CoreTx } from '../../../database/transaction-host.js';
import type { StoredModuleState } from '../domain/registry-rules.js';

/** `modules.disabled_reason` of a module whose manifest left the bundle (re-enabled by sync when it returns). */
export const REGISTRY_SYNC_REASON = 'registry_sync';

export interface SyncOutcome {
  /** A permission row or a system-role grant was created/changed/deprecated. */
  permissionsChanged: boolean;
  /** System-role (`admin`/`member`) grants changed → every org's compiled permissions may change. */
  grantsChanged: boolean;
  versionRegistered: boolean;
  moduleCreated: boolean;
}

@Injectable()
export class ModulesRegistryRepository extends TenantRepository {
  constructor(private readonly db_: PrismaService) {
    super(db_);
  }

  async storedState(tx?: CoreTx): Promise<Map<string, StoredModuleState>> {
    const rows = await this.unscoped(tx).module.findMany({
      select: { key: true, versions: { select: { version: true, manifestChecksum: true } } },
    });
    const out = new Map<string, StoredModuleState>();
    for (const r of rows) {
      if (!r.versions.length) continue;
      const latest = r.versions
        .map((v) => v.version)
        .sort(compareSemver)
        .at(-1)!;
      out.set(r.key, {
        latestVersion: latest,
        checksums: new Map(r.versions.map((v) => [v.version, v.manifestChecksum])),
      });
    }
    return out;
  }

  async permissionOwners(tx?: CoreTx): Promise<Map<string, string | null>> {
    const rows = await this.unscoped(tx).permission.findMany({
      select: { key: true, module: { select: { key: true } } },
    });
    return new Map(rows.map((r) => [r.key, r.module?.key ?? null]));
  }

  /** Upserts one module, its (immutable) version, dependencies, permissions and system-role grants. */
  async syncModule(tx: CoreTx, m: ModuleManifest, checksum: string): Promise<SyncOutcome> {
    const outcome: SyncOutcome = {
      permissionsChanged: false,
      grantsChanged: false,
      versionRegistered: false,
      moduleCreated: false,
    };

    const existing = await tx.module.findUnique({ where: { key: m.id }, select: { id: true } });
    const data = { name: m.name, description: m.description, category: m.category };
    const mod = existing
      ? await tx.module.update({ where: { id: existing.id }, data })
      : await tx.module.create({ data: { key: m.id, ...data, isFirstParty: true } });
    outcome.moduleCreated = !existing;

    const version = await tx.moduleVersion.findUnique({
      where: { moduleId_version: { moduleId: mod.id, version: m.version } },
    });
    if (!version) {
      const created = await tx.moduleVersion.create({
        data: {
          moduleId: mod.id,
          version: m.version,
          manifest: m as unknown as Prisma.InputJsonValue,
          manifestChecksum: checksum,
          minPlatformVersion: m.platform.minVersion,
          isPublished: true,
          releasedAt: new Date(),
        },
      });
      outcome.versionRegistered = true;
      for (const dep of m.dependencies) {
        const target = await tx.module.findUniqueOrThrow({ where: { key: dep.id }, select: { id: true } });
        await tx.moduleDependency.create({
          data: { moduleVersionId: created.id, dependsOnModuleId: target.id, versionRange: dep.version },
        });
      }
    }

    // permissions
    const desired = new Map(m.permissions.map((p) => [p.key, p]));
    const current = await tx.permission.findMany({ where: { moduleId: mod.id } });
    const currentByKey = new Map(current.map((p) => [p.key, p]));
    for (const p of m.permissions) {
      const scopable = p.scopableResourceTypes ?? [];
      const old = currentByKey.get(p.key);
      if (!old) {
        await tx.permission.create({
          data: { key: p.key, description: p.description, moduleId: mod.id, scopableResourceTypes: scopable },
        });
        outcome.permissionsChanged = true;
      } else if (
        old.description !== p.description ||
        old.isDeprecated ||
        old.scopableResourceTypes.join('\u0000') !== scopable.join('\u0000')
      ) {
        await tx.permission.update({
          where: { id: old.id },
          data: { description: p.description, isDeprecated: false, scopableResourceTypes: scopable },
        });
        outcome.permissionsChanged = true;
      }
    }
    // §2.1 rule 8: removed permissions are deprecated, never deleted
    for (const old of current) {
      if (!desired.has(old.key) && !old.isDeprecated) {
        await tx.permission.update({ where: { id: old.id }, data: { isDeprecated: true } });
        outcome.permissionsChanged = true;
      }
    }

    // defaultRoleGrants → system role_permissions (owner is computed at resolution time)
    const permissionIds = new Map(
      (
        await tx.permission.findMany({
          where: { moduleId: mod.id, isDeprecated: false },
          select: { id: true, key: true },
        })
      ).map((p) => [p.key, p.id]),
    );
    const coreIds = new Map(
      (await tx.permission.findMany({ where: { moduleId: null }, select: { id: true, key: true } })).map((p) => [
        p.key,
        p.id,
      ]),
    );
    for (const roleKey of ['admin', 'member'] as const) {
      const role = await tx.role.findFirst({
        where: { organizationId: null, key: roleKey, isSystem: true },
        select: { id: true },
      });
      if (!role) continue;
      const wanted = (m.defaultRoleGrants?.[roleKey] ?? [])
        .map((k) => permissionIds.get(k) ?? coreIds.get(k))
        .filter((id): id is string => !!id);
      const added = await tx.rolePermission.createMany({
        data: wanted.map((permissionId) => ({ roleId: role.id, permissionId })),
        skipDuplicates: true,
      });
      // stale grants of this module's permissions only (core grants belong to the seed)
      const removed = await tx.rolePermission.deleteMany({
        where: { roleId: role.id, permission: { moduleId: mod.id }, permissionId: { notIn: wanted } },
      });
      if (added.count + removed.count > 0) outcome.grantsChanged = true;
    }
    if (outcome.grantsChanged) outcome.permissionsChanged = true;
    return outcome;
  }

  /** ACTIVE modules whose manifest is no longer bundled → DISABLED (never deleted). Returns their keys. */
  async disableRemoved(tx: CoreTx, bundledKeys: string[]): Promise<string[]> {
    const gone = await tx.module.findMany({
      where: { status: 'ACTIVE', key: { notIn: bundledKeys } },
      select: { id: true, key: true },
    });
    if (gone.length)
      await tx.module.updateMany({
        where: { id: { in: gone.map((g) => g.id) } },
        data: { status: 'DISABLED', disabledReason: REGISTRY_SYNC_REASON },
      });
    return gone.map((g) => g.key);
  }

  /**
   * Bundled modules that an earlier sync disabled (their manifest was missing then) → ACTIVE again. Modules disabled by a
   * platform admin (`disabled_reason` NULL, see `setStatus`) are never touched. Returns their keys.
   */
  async reenableReturned(tx: CoreTx, bundledKeys: string[]): Promise<string[]> {
    const back = await tx.module.findMany({
      where: { status: 'DISABLED', disabledReason: REGISTRY_SYNC_REASON, key: { in: bundledKeys } },
      select: { id: true, key: true },
    });
    if (back.length)
      await tx.module.updateMany({
        where: { id: { in: back.map((b) => b.id) } },
        data: { status: 'ACTIVE', disabledReason: null },
      });
    return back.map((b) => b.key);
  }

  /** Platform-wide status switch; returns the previous status (null when the module does not exist). */
  async setStatus(tx: CoreTx, key: string, status: ModuleStatus): Promise<ModuleStatus | null> {
    const existing = await tx.module.findUnique({
      where: { key },
      select: { id: true, status: true, disabledReason: true },
    });
    if (!existing) return null;
    // an admin decision takes ownership of the status: registry sync no longer manages it (clears `disabled_reason`)
    if (existing.status !== status || existing.disabledReason !== null)
      await tx.module.update({ where: { id: existing.id }, data: { status, disabledReason: null } });
    return existing.status;
  }

  /** Bumps `authz_version` of the given orgs (all when `moduleKeys` is null); returns the new versions. */
  async bumpAuthz(tx: CoreTx, moduleKeys: string[] | null): Promise<{ id: string; authzVersion: number }[]> {
    const where: Prisma.OrganizationWhereInput | undefined = moduleKeys
      ? { moduleInstallations: { some: { module: { key: { in: moduleKeys } }, status: { not: 'UNINSTALLED' } } } }
      : undefined;
    const orgs = await tx.organization.findMany({ ...(where ? { where } : {}), select: { id: true } });
    if (!orgs.length) return [];
    await tx.organization.updateMany({
      where: { id: { in: orgs.map((o) => o.id) } },
      data: { authzVersion: { increment: 1 } },
    });
    return tx.organization.findMany({
      where: { id: { in: orgs.map((o) => o.id) } },
      select: { id: true, authzVersion: true },
    });
  }

  // ---- reads ----------------------------------------------------------------------------------

  async listModules(status?: ModuleStatus) {
    return this.unscoped().module.findMany({
      ...(status ? { where: { status } } : {}),
      orderBy: { key: 'asc' },
      select: {
        key: true,
        name: true,
        description: true,
        category: true,
        status: true,
        isFirstParty: true,
        updatedAt: true,
        versions: {
          orderBy: { createdAt: 'desc' },
          select: { version: true, manifest: true, manifestChecksum: true, isPublished: true, releasedAt: true },
        },
        _count: { select: { installations: true, permissions: true } },
      },
    });
  }

  async findModule(key: string) {
    const rows = await this.listModules();
    const row = rows.find((r) => r.key === key);
    if (!row) return null;
    const permissions = await this.unscoped().permission.findMany({
      where: { module: { key } },
      orderBy: { key: 'asc' },
      select: { key: true, description: true, scopableResourceTypes: true, isDeprecated: true },
    });
    return { ...row, permissions };
  }

  async orgInstallations(organizationId: string) {
    return this.db({ organizationId }).moduleInstallation.findMany({
      where: { organizationId },
      select: { status: true, module: { select: { key: true } }, moduleVersion: { select: { version: true } } },
    });
  }
}
