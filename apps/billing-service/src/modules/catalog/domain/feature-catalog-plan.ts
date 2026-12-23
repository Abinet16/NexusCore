/** Pure planning for FeatureCatalogSync (PLUGIN-ARCHITECTURE §3b). Never plans deletes or disables. */
import type { ModuleManifest } from '@nexuscore/contracts';

export type PlannedFeatureType = 'BOOLEAN' | 'LIMIT' | 'METERED';
export type PlannedResetPeriod = 'BILLING_PERIOD' | 'CALENDAR_MONTH' | 'NEVER';

export interface DesiredFeature {
  key: string;
  name: string;
  description: string | null;
  type: PlannedFeatureType;
  unit: string | null;
  resetPeriod: PlannedResetPeriod | null;
  moduleKey: string;
}

export interface ExistingFeature {
  key: string;
  name: string;
  description: string | null;
  type: string;
  unit: string | null;
  resetPeriod: string | null;
  moduleKey: string | null;
}

export interface FeatureSyncPlan {
  create: DesiredFeature[];
  update: DesiredFeature[];
  unchanged: string[];
  /** Keys skipped because they are owned by a core/other-module feature, duplicated, or malformed. */
  conflicts: { key: string; reason: string }[];
}

const TYPES = { boolean: 'BOOLEAN', limit: 'LIMIT', metered: 'METERED' } as const;
const RESETS = { billing_period: 'BILLING_PERIOD', calendar_month: 'CALENDAR_MONTH', never: 'NEVER' } as const;
const DECLARED_KEY = /^(limit|meter|flag)\./;

/** Desired catalog rows for the manifests, in a stable order, plus conflicts found within the manifests. */
export function desiredFeatures(manifests: readonly ModuleManifest[]): {
  desired: DesiredFeature[];
  conflicts: FeatureSyncPlan['conflicts'];
} {
  const desired: DesiredFeature[] = [];
  const conflicts: FeatureSyncPlan['conflicts'] = [];
  const seen = new Set<string>();
  const add = (f: DesiredFeature): void => {
    if (seen.has(f.key)) conflicts.push({ key: f.key, reason: `duplicate declaration (module ${f.moduleKey})` });
    else {
      seen.add(f.key);
      desired.push(f);
    }
  };
  for (const m of manifests) {
    add({
      key: `module.${m.id}`,
      name: m.name,
      description: m.description,
      type: 'BOOLEAN',
      unit: null,
      resetPeriod: null,
      moduleKey: m.id,
    });
    for (const f of m.features ?? []) {
      if (!DECLARED_KEY.test(f.key)) {
        conflicts.push({ key: f.key, reason: 'declared feature key must start with limit., meter. or flag.' });
        continue;
      }
      add({
        key: f.key,
        name: f.name,
        description: null,
        type: TYPES[f.type],
        unit: f.unit ?? null,
        resetPeriod: f.type === 'metered' && f.resetPeriod ? RESETS[f.resetPeriod] : null,
        moduleKey: m.id,
      });
    }
  }
  return { desired, conflicts };
}

export function planFeatureSync(
  manifests: readonly ModuleManifest[],
  existing: readonly ExistingFeature[],
): FeatureSyncPlan {
  const { desired, conflicts } = desiredFeatures(manifests);
  const byKey = new Map(existing.map((e) => [e.key, e]));
  const plan: FeatureSyncPlan = { create: [], update: [], unchanged: [], conflicts };
  for (const d of desired) {
    const cur = byKey.get(d.key);
    if (!cur) plan.create.push(d);
    else if (cur.moduleKey !== d.moduleKey) {
      plan.conflicts.push({ key: d.key, reason: `owned by ${cur.moduleKey ?? 'core'}; not modified` });
    } else if (
      cur.name === d.name &&
      // A null desired description means "manifest has none": keep whatever is stored.
      (d.description === null || cur.description === d.description) &&
      cur.type === d.type &&
      cur.unit === d.unit &&
      cur.resetPeriod === d.resetPeriod
    ) {
      plan.unchanged.push(d.key);
    } else plan.update.push(d);
  }
  return plan;
}
