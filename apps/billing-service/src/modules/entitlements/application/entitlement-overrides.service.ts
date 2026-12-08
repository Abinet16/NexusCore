/**
 * Platform-admin entitlement overrides (API-CONTRACTS §6.16 (B), BILLING §6.2): an override wins over the
 * plan for one feature of one organization. Each change bumps the org's entitlements version (unit of work)
 * and is audited (`entitlement_override.set|removed`, actor platform_admin, organization set).
 */
import { Injectable } from '@nestjs/common';
import {
  BILLING_RULES,
  type EntitlementOverrideView,
  type UpsertEntitlementOverrideRequest,
} from '@nexuscore/contracts';
import { AppException } from '@nexuscore/service-kit';

import { CatalogRepository } from '../../catalog/infrastructure/catalog.repository.js';
import { type BillingActor, requestAudit } from '../../shared/billing-actor.js';
import { iso, optionalLimit } from '../../shared/billing-mappers.js';
import { OverridesRepository } from '../infrastructure/overrides.repository.js';
import { EntitlementChangeService } from './entitlement-change.service.js';

type OverrideRow = Awaited<ReturnType<OverridesRepository['list']>>[number];

export const toOverrideView = (o: OverrideRow): EntitlementOverrideView => ({
  featureKey: o.feature.key,
  enabled: o.enabled,
  limit: optionalLimit(o.limitValue),
  reason: o.reason,
  expiresAt: iso(o.expiresAt),
  createdById: o.createdById,
  updatedAt: o.updatedAt.toISOString(),
});

@Injectable()
export class EntitlementOverridesService {
  constructor(
    private readonly overrides: OverridesRepository,
    private readonly catalog: CatalogRepository,
    private readonly change: EntitlementChangeService,
  ) {}

  async list(organizationId: string): Promise<EntitlementOverrideView[]> {
    return (await this.overrides.list(organizationId)).map(toOverrideView);
  }

  async upsert(
    organizationId: string,
    input: UpsertEntitlementOverrideRequest,
    actor: BillingActor & { type: 'platform_admin' },
  ) {
    const feature = await this.catalog.featureByKey(input.featureKey);
    if (!feature)
      throw new AppException('BUSINESS_RULE_VIOLATION', 'Unknown feature.', {
        meta: { rule: BILLING_RULES.UNKNOWN_FEATURE, feature: input.featureKey },
      });
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    if (expiresAt && expiresAt.getTime() <= Date.now())
      throw new AppException('VALIDATION_FAILED', 'expiresAt must be in the future.', {
        details: [{ field: 'expiresAt', code: 'too_small', message: 'must be in the future' }],
      });
    const limitValue =
      feature.type === 'BOOLEAN'
        ? null
        : input.limitValue !== null && input.limitValue !== undefined
          ? BigInt(input.limitValue)
          : null;
    const { result } = await this.change.run(organizationId, actor, async (tx) => {
      const before = await this.overrides.find(tx, organizationId, feature.id);
      const row = await this.overrides.upsert(tx, organizationId, feature.id, {
        enabled: input.enabled,
        limitValue,
        reason: input.reason,
        expiresAt,
        createdById: actor.userId,
      });
      await requestAudit(tx, {
        organizationId,
        actor,
        action: 'entitlement_override.set',
        resourceType: 'entitlement_override',
        resourceId: input.featureKey,
        metadata: { before: before ? toOverrideView(before) : null, after: toOverrideView(row) },
      });
      return row;
    });
    return toOverrideView(result);
  }

  async remove(
    organizationId: string,
    featureKey: string,
    actor: BillingActor & { type: 'platform_admin' },
  ): Promise<void> {
    const feature = await this.catalog.featureByKey(featureKey);
    if (!feature) throw new AppException('NOT_FOUND', 'Override not found.');
    await this.change.run(organizationId, actor, async (tx) => {
      const before = await this.overrides.find(tx, organizationId, feature.id);
      if (!before || !(await this.overrides.delete(tx, organizationId, feature.id)))
        throw new AppException('NOT_FOUND', 'Override not found.');
      await requestAudit(tx, {
        organizationId,
        actor,
        action: 'entitlement_override.removed',
        resourceType: 'entitlement_override',
        resourceId: featureKey,
        metadata: { before: toOverrideView(before) },
      });
    });
  }
}
