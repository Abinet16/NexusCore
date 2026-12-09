/** Public / tenant plan catalog views (API-CONTRACTS §6.1, §6.9). */
import { Injectable } from '@nestjs/common';
import type { FeatureView, PlanWithPrices, PublicPlan } from '@nexuscore/contracts';

import { hardMetersOf } from '../../entitlements/infrastructure/entitlements.repository.js';
import { optionalLimit, toFeatureType, toPriceView, toResetPeriod } from '../../shared/billing-mappers.js';
import { CatalogRepository } from '../infrastructure/catalog.repository.js';

type PlanRow = Awaited<ReturnType<CatalogRepository['plans']>>[number];

export function toPublicPlan(p: PlanRow, currency?: string, includeInactivePrices = false): PublicPlan {
  const hard = hardMetersOf(p.metadata);
  return {
    id: p.id,
    key: p.key,
    name: p.name,
    description: p.description,
    trialDays: p.trialDays,
    sortOrder: p.sortOrder,
    prices: p.prices
      .filter((x) => (includeInactivePrices || x.isActive) && (!currency || x.currency === currency))
      .map(toPriceView),
    entitlements: p.entitlements
      .map((e) => ({
        featureKey: e.feature.key,
        featureName: e.feature.name,
        type: toFeatureType(e.feature.type),
        enabled: e.enabled,
        limit: optionalLimit(e.limitValue),
        ...(e.feature.type === 'METERED' ? { hard: hard.includes(e.feature.key) } : {}),
      }))
      .sort((a, b) => a.featureKey.localeCompare(b.featureKey)),
  };
}

@Injectable()
export class CatalogService {
  constructor(private readonly catalog: CatalogRepository) {}

  async publicPlans(currency?: string): Promise<PublicPlan[]> {
    return (await this.catalog.plans({ publicOnly: true })).map((p) => toPublicPlan(p, currency));
  }

  async adminPlans(includeInactive: boolean): Promise<PublicPlan[]> {
    return (await this.catalog.plans({ publicOnly: false, includeInactive })).map((p) =>
      toPublicPlan(p),
    );
  }

  async plansFor(currentPlanKey: string | null, currency?: string): Promise<PlanWithPrices[]> {
    return (await this.catalog.plans({ publicOnly: true })).map((p) => ({
      ...toPublicPlan(p, currency),
      isCurrent: p.key === currentPlanKey,
    }));
  }

  async features(): Promise<FeatureView[]> {
    return (await this.catalog.features()).map((f) => ({
      id: f.id,
      key: f.key,
      name: f.name,
      description: f.description,
      type: toFeatureType(f.type),
      unit: f.unit,
      resetPeriod: toResetPeriod(f.resetPeriod),
      moduleKey: f.moduleKey,
    }));
  }
}
