/**
 * billing seed (docs/DATABASE.md §11, docs/BILLING.md §6.1) — idempotent, safe to run repeatedly.
 *
 * Seeds:
 *   1. Core feature catalog (CORE_FEATURES). Code-defined → name/type/unit are kept in sync.
 *   2. Default plans free / starter / business, their monthly USD (Stripe) and ETB (Chapa/ArifPay)
 *      prices and plan entitlements. Amounts are illustrative and admin-editable, so existing plans,
 *      active prices and entitlements are created when missing but never overwritten.
 *   3. billing_settings defaults (created when missing, never overwritten).
 *
 * Not yet seeded (later phases): module features from bundled manifests (FeatureCatalogSync, P5-1),
 * dev billing account for the demo org (needs the core demo org, P3/P5-0).
 *
 * Runs with the billing runtime role (BILLING_DATABASE_URL → nexus_billing): DML only.
 */
import { CORE_FEATURES, type CoreFeatureKey } from '@nexuscore/contracts';

import {
  BillingInterval,
  FeatureType,
  MeterResetPeriod,
  type Prisma,
  PrismaClient,
} from '../src/generated/client/index.js';

interface FeatureDefinition {
  key: CoreFeatureKey;
  name: string;
  description: string;
  type: FeatureType;
  unit: string | null;
  resetPeriod: MeterResetPeriod | null;
  moduleKey: string | null;
}

const FEATURES: readonly FeatureDefinition[] = [
  {
    key: CORE_FEATURES.LIMIT_MEMBERS,
    name: 'Members',
    description: 'Active members plus pending invitations',
    type: FeatureType.LIMIT,
    unit: 'members',
    resetPeriod: null,
    moduleKey: null,
  },
  {
    key: CORE_FEATURES.LIMIT_PROJECTS,
    name: 'Projects',
    description: 'Projects in the project-management module',
    type: FeatureType.LIMIT,
    unit: 'projects',
    resetPeriod: null,
    moduleKey: null,
  },
  {
    key: CORE_FEATURES.LIMIT_STORAGE_MB,
    name: 'Storage',
    description: 'Stored object size',
    type: FeatureType.LIMIT,
    unit: 'MB',
    resetPeriod: null,
    moduleKey: null,
  },
  {
    key: CORE_FEATURES.LIMIT_INSTALLED_MODULES,
    name: 'Installed modules',
    description: 'Modules installed (installing, active or inactive)',
    type: FeatureType.LIMIT,
    unit: 'modules',
    resetPeriod: null,
    moduleKey: null,
  },
  {
    key: CORE_FEATURES.METER_API_REQUESTS,
    name: 'API requests',
    description: 'Authenticated API calls per billing period',
    type: FeatureType.METERED,
    unit: 'requests',
    resetPeriod: MeterResetPeriod.BILLING_PERIOD,
    moduleKey: null,
  },
  {
    key: CORE_FEATURES.FLAG_CUSTOM_ROLES,
    name: 'Custom roles',
    description: 'Create organization-specific roles',
    type: FeatureType.BOOLEAN,
    unit: null,
    resetPeriod: null,
    moduleKey: null,
  },
  {
    key: CORE_FEATURES.FLAG_ADVANCED_REPORTING,
    name: 'Advanced reporting',
    description: 'Premium reporting widgets',
    type: FeatureType.BOOLEAN,
    unit: null,
    resetPeriod: null,
    moduleKey: null,
  },
  {
    key: CORE_FEATURES.FLAG_AUDIT_EXPORT,
    name: 'Audit log export',
    description: 'Export audit logs',
    type: FeatureType.BOOLEAN,
    unit: null,
    resetPeriod: null,
    moduleKey: null,
  },
  {
    key: CORE_FEATURES.MODULE_PROJECT_MANAGEMENT,
    name: 'Project management module',
    description: 'Allows installing the project-management module',
    type: FeatureType.BOOLEAN,
    unit: null,
    resetPeriod: null,
    moduleKey: 'project-management',
  },
  {
    key: CORE_FEATURES.MODULE_REPORTING_ANALYTICS,
    name: 'Reporting & analytics module',
    description: 'Allows installing the reporting-analytics module',
    type: FeatureType.BOOLEAN,
    unit: null,
    resetPeriod: null,
    moduleKey: 'reporting-analytics',
  },
];

/** `true` = enabled without limit, `false` = disabled, number = enabled with that limit (BILLING.md §6.1). */
type EntitlementValue = boolean | number;

interface PlanDefinition {
  key: string;
  name: string;
  description: string;
  trialDays: number;
  sortOrder: number;
  /** Monthly prices in minor units. */
  prices: Readonly<Record<'USD' | 'ETB', number>>;
  entitlements: Readonly<Record<CoreFeatureKey, EntitlementValue>>;
}

const PLANS: readonly PlanDefinition[] = [
  {
    key: 'free',
    name: 'Free',
    description: 'For individuals and small teams getting started.',
    trialDays: 0,
    sortOrder: 0,
    prices: { USD: 0, ETB: 0 },
    entitlements: {
      'limit.members': 3,
      'limit.projects': 2,
      'limit.storage_mb': 100,
      'limit.installed_modules': 1,
      'meter.api_requests': 10_000,
      'flag.custom_roles': false,
      'flag.advanced_reporting': false,
      'flag.audit_export': false,
      'module.project-management': true,
      'module.reporting-analytics': false,
    },
  },
  {
    key: 'starter',
    name: 'Starter',
    description: 'For growing teams that need more seats and modules.',
    trialDays: 14,
    sortOrder: 1,
    prices: { USD: 1_900, ETB: 99_900 },
    entitlements: {
      'limit.members': 10,
      'limit.projects': 20,
      'limit.storage_mb': 5_000,
      'limit.installed_modules': 3,
      'meter.api_requests': 100_000,
      'flag.custom_roles': true,
      'flag.advanced_reporting': false,
      'flag.audit_export': false,
      'module.project-management': true,
      'module.reporting-analytics': true,
    },
  },
  {
    key: 'business',
    name: 'Business',
    description: 'For organizations that need advanced reporting, audit export and scale.',
    trialDays: 14,
    sortOrder: 2,
    prices: { USD: 7_900, ETB: 399_900 },
    entitlements: {
      'limit.members': 50,
      'limit.projects': true,
      'limit.storage_mb': 50_000,
      'limit.installed_modules': true,
      'meter.api_requests': 1_000_000,
      'flag.custom_roles': true,
      'flag.advanced_reporting': true,
      'flag.audit_export': true,
      'module.project-management': true,
      'module.reporting-analytics': true,
    },
  },
];

const BILLING_SETTINGS: Readonly<Record<string, Prisma.InputJsonValue>> = {
  'billing.grace_period_days': 7,
  'billing.suspension_days': 30,
  'billing.payment_terms_days': 0,
  'billing.tax_rate_bps': 0,
  'billing.fallback_plan_key': 'free',
  'billing.default_plan_key': 'free',
  'billing.trial_reminder_days': 3,
  'billing.seller_details': { legalName: null, address: null, taxId: null, email: null },
};

async function seedBilling(prisma: PrismaClient): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // 1. Feature catalog
    const featureIds = new Map<string, string>();
    for (const f of FEATURES) {
      const data = {
        name: f.name,
        description: f.description,
        type: f.type,
        unit: f.unit,
        resetPeriod: f.resetPeriod,
        moduleKey: f.moduleKey,
      };
      const row = await tx.feature.upsert({
        where: { key: f.key },
        create: { key: f.key, ...data },
        update: data,
        select: { id: true },
      });
      featureIds.set(f.key, row.id);
    }

    // 2. Plans, prices, entitlements (create-if-missing; admin edits are preserved)
    for (const p of PLANS) {
      const plan = await tx.plan.upsert({
        where: { key: p.key },
        create: {
          key: p.key,
          name: p.name,
          description: p.description,
          trialDays: p.trialDays,
          sortOrder: p.sortOrder,
          isPublic: true,
          isActive: true,
        },
        update: {},
        select: { id: true },
      });

      for (const [currency, amountMinor] of Object.entries(p.prices)) {
        // One active price per (plan, currency, interval, interval_count): plan_prices_active_uq (partial index).
        const active = await tx.planPrice.findFirst({
          where: { planId: plan.id, currency, interval: BillingInterval.MONTH, intervalCount: 1, isActive: true },
          select: { id: true },
        });
        if (!active) {
          await tx.planPrice.create({
            data: {
              planId: plan.id,
              currency,
              amountMinor: BigInt(amountMinor),
              interval: BillingInterval.MONTH,
              intervalCount: 1,
              isActive: true,
            },
          });
        }
      }

      for (const [featureKey, value] of Object.entries(p.entitlements)) {
        const featureId = featureIds.get(featureKey);
        if (!featureId) throw new Error(`seed: feature ${featureKey} missing for plan ${p.key}`);
        const enabled = value !== false;
        const limitValue = typeof value === 'number' ? BigInt(value) : null;
        await tx.planEntitlement.upsert({
          where: { planId_featureId: { planId: plan.id, featureId } },
          create: { planId: plan.id, featureId, enabled, limitValue },
          update: {},
        });
      }
    }

    // 3. Billing settings defaults
    for (const [key, value] of Object.entries(BILLING_SETTINGS)) {
      await tx.billingSetting.upsert({ where: { key }, create: { key, value }, update: {} });
    }
  });
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    await seedBilling(prisma);
    const [features, plans, prices, entitlements, settings] = await Promise.all([
      prisma.feature.count(),
      prisma.plan.count(),
      prisma.planPrice.count(),
      prisma.planEntitlement.count(),
      prisma.billingSetting.count(),
    ]);
    console.warn(
      `[db-billing seed] features=${features} plans=${plans} planPrices=${prices} planEntitlements=${entitlements} billingSettings=${settings}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error('[db-billing seed] failed', err);
  process.exit(1);
});
