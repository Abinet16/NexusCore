import { Injectable } from '@nestjs/common';
import type { EntitlementSnapshot, InstalledModuleSummary, ModuleManifest, NavigationItem } from '@nexuscore/contracts';

import { ModuleInstallationsRepository } from '../../module-installations/infrastructure/module-installations.repository.js';
import { composeModuleNavigation } from '../domain/navigation.js';

/** `modules` + `navigation` sections of GET /orgs/:orgId/context (read fresh on every call → deactivation is immediate). */
@Injectable()
export class ModuleNavigationService {
  constructor(private readonly installations: ModuleInstallationsRepository) {}

  async compose(
    organizationId: string,
    permissions: readonly string[],
    snapshot: EntitlementSnapshot | null,
  ): Promise<{ modules: InstalledModuleSummary[]; navigation: NavigationItem[] }> {
    const rows = await this.installations.list(organizationId);
    const modules = rows.map((r) => ({
      key: r.module.key,
      name: r.module.name,
      version: r.moduleVersion.version,
      status: r.status.toLowerCase() as InstalledModuleSummary['status'],
    }));
    const active = rows
      .filter((r) => r.status === 'ACTIVE')
      .map((r) => r.moduleVersion.manifest as unknown as ModuleManifest);
    return { modules, navigation: composeModuleNavigation(active, new Set(permissions), snapshot) };
  }
}
