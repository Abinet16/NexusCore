import { Injectable } from '@nestjs/common';
import type { ModuleManifest } from '@nexuscore/contracts';
import type { ModuleInstallationStatus, Prisma } from '@nexuscore/db-core';
import { compareSemver } from '@nexuscore/plugin-sdk';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';
import type { CoreTx } from '../../../database/transaction-host.js';

const INSTALLATION_SELECT = {
  id: true,
  organizationId: true,
  status: true,
  installedById: true,
  installedAt: true,
  activatedAt: true,
  deactivatedAt: true,
  uninstalledAt: true,
  failureReason: true,
  updatedAt: true,
  module: { select: { key: true, name: true, status: true } },
  moduleVersion: { select: { id: true, version: true, manifest: true } },
  configuration: { select: { values: true, schemaVersion: true } },
} satisfies Prisma.ModuleInstallationSelect;

export type InstallationRow = Prisma.ModuleInstallationGetPayload<{ select: typeof INSTALLATION_SELECT }>;

export interface PublishedModule {
  moduleId: string;
  key: string;
  status: string;
  versionId: string;
  version: string;
  manifest: ModuleManifest;
}

@Injectable()
export class ModuleInstallationsRepository extends TenantRepository {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  /** A module's published version (latest, or exactly `version`); null when module/version is unknown. */
  async findPublished(key: string, version?: string, tx?: CoreTx): Promise<PublishedModule | null> {
    const mod = await this.unscoped(tx).module.findUnique({
      where: { key },
      select: {
        id: true,
        key: true,
        status: true,
        versions: { where: { isPublished: true }, select: { id: true, version: true, manifest: true } },
      },
    });
    if (!mod) return null;
    const pick = version
      ? mod.versions.find((v) => v.version === version)
      : [...mod.versions].sort((a, b) => compareSemver(b.version, a.version))[0];
    if (!pick) return null;
    return {
      moduleId: mod.id,
      key: mod.key,
      status: mod.status,
      versionId: pick.id,
      version: pick.version,
      manifest: pick.manifest as unknown as ModuleManifest,
    };
  }

  list(organizationId: string, tx?: CoreTx): Promise<InstallationRow[]> {
    return this.db({ organizationId }, tx).moduleInstallation.findMany({
      where: { organizationId, status: { not: 'UNINSTALLED' } },
      orderBy: { module: { key: 'asc' } },
      select: INSTALLATION_SELECT,
    });
  }

  /** Every installation row of the org (any status), e.g. dependency checks. */
  listAll(organizationId: string, tx?: CoreTx): Promise<InstallationRow[]> {
    return this.db({ organizationId }, tx).moduleInstallation.findMany({
      where: { organizationId },
      select: INSTALLATION_SELECT,
    });
  }

  find(organizationId: string, moduleKey: string, tx?: CoreTx): Promise<InstallationRow | null> {
    return this.db({ organizationId }, tx).moduleInstallation.findFirst({
      where: { organizationId, module: { key: moduleKey } },
      select: INSTALLATION_SELECT,
    });
  }

  findById(organizationId: string, id: string, tx?: CoreTx): Promise<InstallationRow | null> {
    return this.db({ organizationId }, tx).moduleInstallation.findFirst({
      where: { id, organizationId },
      select: INSTALLATION_SELECT,
    });
  }

  /** Installations stuck in INSTALLING/UNINSTALLING since before `olderThan` (crash recovery; all orgs). */
  stuck(olderThan: Date): Promise<{ id: string; organizationId: string }[]> {
    return this.unscoped().moduleInstallation.findMany({
      where: { status: { in: ['INSTALLING', 'UNINSTALLING'] }, updatedAt: { lt: olderThan } },
      select: { id: true, organizationId: true },
      take: 100,
    });
  }

  /** Gauge for `limit.installed_modules`: installations that are not FAILED / UNINSTALLED. */
  occupied(organizationId: string, tx: CoreTx): Promise<number> {
    return this.db({ organizationId }, tx).moduleInstallation.count({
      where: { organizationId, status: { in: ['INSTALLING', 'ACTIVE', 'INACTIVE', 'UNINSTALLING'] } },
    });
  }

  /** (Re)starts an installation: creates the row, or reuses it after FAILED / UNINSTALLED (same row). */
  async startInstall(
    tx: CoreTx,
    input: {
      organizationId: string;
      moduleId: string;
      moduleVersionId: string;
      version: string;
      userId: string;
      values: Record<string, unknown>;
      existingId?: string;
    },
  ): Promise<string> {
    const db = this.db({ organizationId: input.organizationId }, tx);
    const data = {
      moduleVersionId: input.moduleVersionId,
      status: 'INSTALLING' as const,
      installedById: input.userId,
      installedAt: null,
      activatedAt: null,
      deactivatedAt: null,
      uninstalledAt: null,
      failureReason: null,
    };
    let id = input.existingId;
    if (id) await db.moduleInstallation.update({ where: { id }, data });
    else
      id = (
        await db.moduleInstallation.create({
          data: { ...data, organizationId: input.organizationId, moduleId: input.moduleId },
          select: { id: true },
        })
      ).id;
    await db.moduleConfiguration.upsert({
      where: { installationId: id },
      create: {
        installationId: id,
        organizationId: input.organizationId,
        values: input.values as Prisma.InputJsonValue,
        schemaVersion: input.version,
        updatedById: input.userId,
      },
      update: {
        values: input.values as Prisma.InputJsonValue,
        schemaVersion: input.version,
        updatedById: input.userId,
      },
    });
    return id;
  }

  /** Guarded transition: applies `data` only while the installation is in one of `from`; true when it did. */
  async transition(
    tx: CoreTx,
    organizationId: string,
    id: string,
    from: readonly ModuleInstallationStatus[],
    to: ModuleInstallationStatus,
    data: Prisma.ModuleInstallationUncheckedUpdateManyInput = {},
  ): Promise<boolean> {
    const res = await this.db({ organizationId }, tx).moduleInstallation.updateMany({
      where: { id, organizationId, status: { in: [...from] } },
      data: { ...data, status: to },
    });
    return res.count === 1;
  }

  setFailureReason(tx: CoreTx, organizationId: string, id: string, reason: string | null): Promise<unknown> {
    return this.db({ organizationId }, tx).moduleInstallation.updateMany({
      where: { id, organizationId },
      data: { failureReason: reason },
    });
  }

  async saveConfiguration(
    tx: CoreTx,
    organizationId: string,
    installationId: string,
    values: Record<string, unknown>,
    version: string,
    userId: string,
  ) {
    await this.db({ organizationId }, tx).moduleConfiguration.upsert({
      where: { installationId },
      create: {
        installationId,
        organizationId,
        values: values as Prisma.InputJsonValue,
        schemaVersion: version,
        updatedById: userId,
      },
      update: { values: values as Prisma.InputJsonValue, schemaVersion: version, updatedById: userId },
    });
  }
}
