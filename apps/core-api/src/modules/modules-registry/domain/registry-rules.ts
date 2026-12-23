/**
 * Registry-level validation (PLUGIN-ARCHITECTURE §2.1) over the whole bundled manifest set: per-manifest SDK
 * validation plus everything that needs cross-module or stored state (uniqueness, dependency existence/ranges/
 * cycles, version monotonicity, checksum immutability). Pure — no I/O.
 */
import { createHash } from 'node:crypto';

import { CORE_FEATURES, CORE_PERMISSION_DEFINITIONS, type ModuleManifest } from '@nexuscore/contracts';
import { compareSemver, validateManifest } from '@nexuscore/plugin-sdk';

import { satisfiesRange } from './semver-range.js';

/** Running core version (§2.1 rule 7). */
export const CORE_PLATFORM_VERSION = '0.1.0';

export type RegistryIssueCode =
  | 'INVALID_MANIFEST'
  | 'DUPLICATE_MODULE'
  | 'DUPLICATE_PERMISSION'
  | 'PERMISSION_OWNED_ELSEWHERE'
  | 'DUPLICATE_FEATURE'
  | 'UNKNOWN_FEATURE'
  | 'UNKNOWN_DEPENDENCY'
  | 'UNSATISFIED_DEPENDENCY'
  | 'DEPENDENCY_CYCLE'
  | 'DEPENDENCY_INVALID'
  | 'VERSION_DOWNGRADE'
  | 'CHECKSUM_MISMATCH';

export interface RegistryIssue {
  moduleId: string;
  code: RegistryIssueCode;
  message: string;
}

export interface StoredModuleState {
  /** Highest registered version. */
  latestVersion: string;
  /** manifest checksum per registered version. */
  checksums: ReadonlyMap<string, string>;
}

export interface RegistryContext {
  stored?: ReadonlyMap<string, StoredModuleState>;
  /** permission key → owning module key, for permissions already in the database. */
  storedPermissionOwners?: ReadonlyMap<string, string | null>;
  coreVersion?: string;
}

export interface RegistryResult {
  valid: ModuleManifest[];
  issues: RegistryIssue[];
}

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
};

/** sha256 of the canonical (key-sorted) JSON of the manifest. */
export const manifestChecksum = (manifest: ModuleManifest): string =>
  createHash('sha256')
    .update(JSON.stringify(canonical(manifest)))
    .digest('hex');

const CORE_PERMISSION_KEYS: ReadonlySet<string> = new Set(CORE_PERMISSION_DEFINITIONS.map((d) => d.key));
const CORE_FEATURE_KEYS: ReadonlySet<string> = new Set(Object.values(CORE_FEATURES));

export function validateRegistry(inputs: readonly unknown[], ctx: RegistryContext = {}): RegistryResult {
  const issues: RegistryIssue[] = [];
  const bad = new Set<string>();
  const report = (moduleId: string, code: RegistryIssueCode, message: string) => {
    issues.push({ moduleId, code, message });
    bad.add(moduleId);
  };

  // 1. per-manifest validation (SDK)
  const parsed: ModuleManifest[] = [];
  inputs.forEach((input, i) => {
    const res = validateManifest(input, { coreVersion: ctx.coreVersion ?? CORE_PLATFORM_VERSION });
    const id = (input as { id?: unknown } | null)?.id;
    const label = typeof id === 'string' ? id : `#${i}`;
    if (!res.ok) {
      report(label, 'INVALID_MANIFEST', res.errors.map((e) => `${e.path || '(root)'}: ${e.message}`).join('; '));
    } else parsed.push(res.manifest);
  });

  // 2. cross-module uniqueness
  const byId = new Map<string, ModuleManifest[]>();
  for (const m of parsed) byId.set(m.id, [...(byId.get(m.id) ?? []), m]);
  for (const [id, list] of byId) {
    if (list.length > 1) report(id, 'DUPLICATE_MODULE', `module id "${id}" is declared ${list.length} times`);
  }
  const permissionOwner = new Map<string, string>();
  const featureOwner = new Map<string, string>();
  for (const m of parsed) {
    for (const p of m.permissions) {
      const other = permissionOwner.get(p.key);
      if (other && other !== m.id) {
        report(m.id, 'DUPLICATE_PERMISSION', `permission "${p.key}" is also declared by "${other}"`);
        report(other, 'DUPLICATE_PERMISSION', `permission "${p.key}" is also declared by "${m.id}"`);
      }
      permissionOwner.set(p.key, m.id);
      if (CORE_PERMISSION_KEYS.has(p.key))
        report(m.id, 'PERMISSION_OWNED_ELSEWHERE', `permission "${p.key}" is a core permission`);
      const stored = ctx.storedPermissionOwners?.get(p.key);
      if (stored !== undefined && stored !== m.id) {
        report(
          m.id,
          'PERMISSION_OWNED_ELSEWHERE',
          `permission "${p.key}" already belongs to ${stored ? `module "${stored}"` : 'core'}`,
        );
      }
    }
    for (const f of m.features ?? []) {
      const other = featureOwner.get(f.key);
      if (other && other !== m.id) {
        report(m.id, 'DUPLICATE_FEATURE', `feature "${f.key}" is also declared by "${other}"`);
        report(other, 'DUPLICATE_FEATURE', `feature "${f.key}" is also declared by "${m.id}"`);
      }
      featureOwner.set(f.key, m.id);
    }
  }

  // 3. required features exist (core catalog, declared by a manifest, or the module's own `module.<id>`)
  for (const m of parsed) {
    for (const k of m.requiredFeatures) {
      if (k === `module.${m.id}` || CORE_FEATURE_KEYS.has(k) || featureOwner.has(k)) continue;
      report(
        m.id,
        'UNKNOWN_FEATURE',
        `required feature "${k}" is not in the catalog or declared by any bundled manifest`,
      );
    }
  }

  // 4. dependencies: exist, ranges satisfied, no cycles
  const ids = new Map(parsed.map((m) => [m.id, m]));
  for (const m of parsed) {
    for (const d of m.dependencies) {
      const target = ids.get(d.id);
      if (!target) report(m.id, 'UNKNOWN_DEPENDENCY', `dependency "${d.id}" is not a registered module`);
      else if (!satisfiesRange(target.version, d.version)) {
        report(m.id, 'UNSATISFIED_DEPENDENCY', `"${d.id}@${target.version}" does not satisfy "${d.version}"`);
      }
    }
  }
  const state = new Map<string, 1 | 2>(); // 1 = visiting, 2 = done
  const visit = (id: string, stack: string[]) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      const cycle = [...stack.slice(stack.indexOf(id)), id];
      for (const member of new Set(cycle))
        report(member, 'DEPENDENCY_CYCLE', `dependency cycle: ${cycle.join(' -> ')}`);
      return;
    }
    state.set(id, 1);
    for (const d of ids.get(id)?.dependencies ?? []) if (ids.has(d.id)) visit(d.id, [...stack, id]);
    state.set(id, 2);
  };
  for (const id of [...ids.keys()].sort()) visit(id, []);

  // 5. version monotonicity / immutability against the registry
  for (const m of parsed) {
    const stored = ctx.stored?.get(m.id);
    if (!stored) continue;
    const cmp = compareSemver(m.version, stored.latestVersion);
    if (cmp < 0) {
      report(m.id, 'VERSION_DOWNGRADE', `version ${m.version} is lower than registered ${stored.latestVersion}`);
    } else if (cmp === 0 && stored.checksums.get(m.version) !== manifestChecksum(m)) {
      report(
        m.id,
        'CHECKSUM_MISMATCH',
        `version ${m.version} is already registered with different content (bump the version)`,
      );
    }
  }

  // 6. modules depending (transitively) on a rejected module are rejected too
  for (let changed = true; changed;) {
    changed = false;
    for (const m of parsed) {
      if (bad.has(m.id)) continue;
      const broken = m.dependencies.find((d) => bad.has(d.id));
      if (broken) {
        report(m.id, 'DEPENDENCY_INVALID', `depends on rejected module "${broken.id}"`);
        changed = true;
      }
    }
  }

  return { valid: parsed.filter((m) => !bad.has(m.id)), issues };
}
