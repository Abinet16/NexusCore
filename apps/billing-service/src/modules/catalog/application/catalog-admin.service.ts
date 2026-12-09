/**
 * Platform-admin catalog writes (API-CONTRACTS §6.16 (B), BILLING §6.1): plans (archived, never deleted),
 * immutable prices, plan entitlements. Every change is audited through the outbox (`plan.*`, `plan_price.*`).
 * A plan-entitlement change bumps `entitlements_version` of every organization on that plan in the same
 * transaction, emits `entitlements.changed` per organization and publishes `ent:ver` after commit.
 */
import { Injectable } from '@nestjs/common';
import {
  type AddPlanPriceRequest,
  BILLING_RULES,
  type CreatePlanRequest,
  type EntitlementsChangedEvent,
  EVENT_TYPES,
  type PlanPriceView,
  type SetPlanEntitlementsRequest,
  type UpdatePlanRequest,
} from '@nexuscore/contracts';
import { Prisma } from '@nexuscore/db-billing';
import { AppException, writeOutboxEvent } from '@nexuscore/service-kit';

import { BillingTransactionHost } from '../../../domain/tokens.js';
import { diffFeatures } from '../../entitlements/domain/entitlement-resolver.js';
import { EntitlementsVersionPublisher } from '../../entitlements/infrastructure/entitlements-version.adapter.js';
import { EntitlementsRepository } from '../../entitlements/infrastructure/entitlements.repository.js';
import { BillingSettingsRepository } from '../../settings/infrastructure/billing-settings.repository.js';
import { type BillingActor, eventActorOf, requestAudit } from '../../shared/billing-actor.js';
import { toPriceView, upper } from '../../shared/billing-mappers.js';
import { validatePlanEntitlements } from '../domain/plan-entitlements.js';
import { CatalogAdminRepository } from '../infrastructure/catalog-admin.repository.js';
import { toPublicPlan } from './catalog.service.js';

type Admin = BillingActor & { type: 'platform_admin' };

export type AdminPlanView = ReturnType<typeof toPublicPlan> & { isPublic: boolean; isActive: boolean };

const notFound = (what: string) => new AppException('NOT_FOUND', `${what} not found.`);

@Injectable()
export class CatalogAdminService {
  constructor(
    private readonly tx: BillingTransactionHost,
    private readonly repo: CatalogAdminRepository,
    private readonly entitlements: EntitlementsRepository,
    private readonly settings: BillingSettingsRepository,
    private readonly publisher: EntitlementsVersionPublisher,
  ) {}

  private async view(tx: Parameters<CatalogAdminRepository['planById']>[0], id: string): Promise<AdminPlanView> {
    const row = await this.repo.planById(tx, id);
    if (!row) throw notFound('Plan');
    return { ...toPublicPlan(row, undefined, true), isPublic: row.isPublic, isActive: row.isActive };
  }

  async createPlan(input: CreatePlanRequest, actor: Admin): Promise<AdminPlanView> {
    return this.tx.run(async (tx) => {
      if (await this.repo.planByKey(tx, input.key))
        throw new AppException('CONFLICT', 'A plan with this key already exists.', {
          meta: { rule: 'plan_key_taken', key: input.key },
        });
      const { id } = await this.repo.createPlan(tx, {
        key: input.key,
        name: input.name,
        description: input.description ?? null,
        isPublic: input.isPublic,
        trialDays: input.trialDays,
        sortOrder: input.sortOrder,
        ...(input.metadata ? { metadata: input.metadata as Prisma.InputJsonValue } : {}),
      });
      await requestAudit(tx, {
        organizationId: null,
        actor,
        action: 'plan.created',
        resourceType: 'plan',
        resourceId: id,
        metadata: { key: input.key },
      });
      return this.view(tx, id);
    });
  }

  /** `isActive: false` archives the plan (existing subscriptions keep it; it leaves the public catalog). */
  async updatePlan(planId: string, input: UpdatePlanRequest, actor: Admin): Promise<AdminPlanView> {
    const { view, versions } = await this.tx.run(async (tx) => {
      const before = await this.repo.planById(tx, planId);
      if (!before) throw notFound('Plan');
      const { fallbackPlanKey } = await this.settings.read(tx);
      if (input.isActive === false && before.key === fallbackPlanKey)
        throw new AppException('BUSINESS_RULE_VIOLATION', 'The fallback plan cannot be archived.', {
          meta: { rule: BILLING_RULES.PLAN_IN_USE, planKey: before.key },
        });
      const data: Prisma.PlanUpdateInput = {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.isPublic !== undefined ? { isPublic: input.isPublic } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.trialDays !== undefined ? { trialDays: input.trialDays } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        ...(input.metadata !== undefined
          ? { metadata: input.metadata === null ? Prisma.JsonNull : (input.metadata as Prisma.InputJsonValue) }
          : {}),
      };
      await this.repo.updatePlan(tx, planId, data);
      await requestAudit(tx, {
        organizationId: null,
        actor,
        action: input.isActive === false ? 'plan.archived' : 'plan.updated',
        resourceType: 'plan',
        resourceId: planId,
        metadata: { key: before.key, fields: Object.keys(input) },
      });
      // hardMeters (plan metadata) changes how limits are enforced: refresh the affected organizations.
      const versions =
        input.metadata !== undefined
          ? await this.bumpOrganizations(tx, planId, before.key === fallbackPlanKey, new Set(), new Set())
          : new Map<string, number>();
      return { view: await this.view(tx, planId), versions };
    });
    await this.publisher.publishMany(versions);
    return view;
  }

  /** Full replacement of the plan's entitlements (removing a feature = omitting it). */
  async setEntitlements(planId: string, input: SetPlanEntitlementsRequest, actor: Admin): Promise<AdminPlanView> {
    const { view, versions } = await this.tx.run(
      async (tx) => {
        const before = await this.repo.planById(tx, planId);
        if (!before) throw notFound('Plan');
        const rows = validatePlanEntitlements(input.entitlements, await this.repo.features(tx));
        await this.repo.replaceEntitlements(tx, planId, rows);
        const enabledBefore = new Set(before.entitlements.filter((e) => e.enabled).map((e) => e.feature.key));
        const enabledAfter = new Set(rows.filter((r) => r.enabled).map((r) => r.featureKey));
        const { fallbackPlanKey } = await this.settings.read(tx);
        const versions = await this.bumpOrganizations(
          tx,
          planId,
          before.key === fallbackPlanKey,
          enabledBefore,
          enabledAfter,
        );
        await requestAudit(tx, {
          organizationId: null,
          actor,
          action: 'plan.entitlements_set',
          resourceType: 'plan',
          resourceId: planId,
          metadata: {
            key: before.key,
            before: before.entitlements.map((e) => ({
              featureKey: e.feature.key,
              enabled: e.enabled,
              limit: e.limitValue === null ? null : Number(e.limitValue),
            })),
            after: rows.map((r) => ({
              featureKey: r.featureKey,
              enabled: r.enabled,
              limit: r.limitValue === null ? null : Number(r.limitValue),
            })),
            organizationsAffected: versions.size,
          },
        });
        return { view: await this.view(tx, planId), versions };
      },
      { timeout: 30_000 },
    );
    await this.publisher.publishMany(versions);
    return view;
  }

  /** New immutable price; replaces the active price of the same (currency, interval, intervalCount). */
  async addPrice(planId: string, input: AddPlanPriceRequest, actor: Admin): Promise<PlanPriceView> {
    return this.tx.run(async (tx) => {
      if (!(await this.repo.planById(tx, planId))) throw notFound('Plan');
      const interval = upper(input.interval);
      const replaced = await this.repo.deactivateActiveKind(tx, planId, {
        currency: input.currency,
        interval,
        intervalCount: input.intervalCount,
      });
      const price = await this.repo.createPrice(tx, {
        planId,
        currency: input.currency,
        amountMinor: BigInt(input.amountMinor),
        interval,
        intervalCount: input.intervalCount,
      });
      await requestAudit(tx, {
        organizationId: null,
        actor,
        action: 'plan_price.created',
        resourceType: 'plan_price',
        resourceId: price.id,
        metadata: { planId, ...input, replacedActive: replaced.count },
      });
      return toPriceView(price);
    });
  }

  /** Idempotent; existing subscriptions keep their price row (prices are never edited or deleted). */
  async deactivatePrice(priceId: string, actor: Admin): Promise<PlanPriceView> {
    return this.tx.run(async (tx) => {
      const price = await this.repo.priceById(tx, priceId);
      if (!price) throw notFound('Price');
      if (!price.isActive) return toPriceView(price);
      const updated = await this.repo.deactivatePrice(tx, priceId);
      await requestAudit(tx, {
        organizationId: null,
        actor,
        action: 'plan_price.deactivated',
        resourceType: 'plan_price',
        resourceId: priceId,
        metadata: { planId: price.planId },
      });
      return toPriceView(updated);
    });
  }

  /** Bumps every organization on the plan and emits `entitlements.changed` (plan-level feature diff). */
  private async bumpOrganizations(
    tx: Parameters<CatalogAdminRepository['planById']>[0],
    planId: string,
    isFallback: boolean,
    before: Set<string>,
    after: Set<string>,
  ): Promise<Map<string, number>> {
    const orgIds = await this.entitlements.organizationsUsingPlan(tx, planId, isFallback);
    const versions = await this.entitlements.bumpMany(tx, orgIds);
    const { lost, gained } = diffFeatures(before, after);
    for (const [organizationId, version] of versions)
      await writeOutboxEvent<EntitlementsChangedEvent['type'], EntitlementsChangedEvent['payload']>(tx, {
        source: 'billing-service',
        type: EVENT_TYPES.ENTITLEMENTS_CHANGED,
        aggregateType: 'billing_account',
        aggregateId: organizationId,
        organizationId,
        actor: eventActorOf({ type: 'system' }),
        payload: { organizationId, version, lostFeatures: lost, gainedFeatures: gained },
      });
    return versions;
  }
}
