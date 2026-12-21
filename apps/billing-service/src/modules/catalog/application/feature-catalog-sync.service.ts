import { Inject, Injectable, Logger, type OnApplicationBootstrap, Optional } from '@nestjs/common';
import type { ModuleManifest } from '@nexuscore/contracts';
import { InjectConfig } from '@nexuscore/service-kit';

import type { BillingServiceConfig } from '../../../config/billing-service.config.js';
import { BUNDLED_MODULE_MANIFESTS } from '../../../modules.generated.js';
import { FeatureCatalogSyncRepository } from '../infrastructure/feature-catalog-sync.repository.js';
import { type FeatureSyncPlan, planFeatureSync } from '../domain/feature-catalog-plan.js';

export const FEATURE_CATALOG_MANIFESTS = Symbol('FEATURE_CATALOG_MANIFESTS');

/**
 * Idempotent upsert of `billing.features` for `module.<id>` and manifest-declared features (PLUGIN-ARCHITECTURE §3b).
 * Only name/description/type/unit/resetPeriod/moduleKey of manifest-owned rows are written; nothing is deleted.
 */
@Injectable()
export class FeatureCatalogSyncService implements OnApplicationBootstrap {
  private readonly logger = new Logger(FeatureCatalogSyncService.name);

  constructor(
    private readonly repo: FeatureCatalogSyncRepository,
    @InjectConfig() private readonly config: BillingServiceConfig,
    @Optional()
    @Inject(FEATURE_CATALOG_MANIFESTS)
    private readonly manifests: readonly ModuleManifest[] = BUNDLED_MODULE_MANIFESTS,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.FEATURE_CATALOG_SYNC_ENABLED) return;
    try {
      await this.sync();
    } catch (err) {
      // Never block boot: the catalog is re-synced on the next start.
      this.logger.error(`FeatureCatalogSync failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async sync(): Promise<FeatureSyncPlan> {
    if (this.manifests.length === 0) return { create: [], update: [], unchanged: [], conflicts: [] };
    const existing = await this.repo.all();
    const plan = planFeatureSync(this.manifests, existing);
    for (const f of plan.create) await this.repo.create(f);
    for (const f of plan.update) await this.repo.update(f);
    for (const c of plan.conflicts) this.logger.warn(`FeatureCatalogSync skipped ${c.key}: ${c.reason}`);
    this.logger.log(
      `FeatureCatalogSync: ${plan.create.length} created, ${plan.update.length} updated, ${plan.unchanged.length} unchanged`,
    );
    return plan;
  }
}
