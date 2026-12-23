import { z } from 'zod';
import { MODULE_ID_PATTERN, RESERVED_PERMISSION_NAMESPACES, type ModuleManifest } from '@nexuscore/contracts';

/** Semver 2.0.0 (version). */
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
/** One comparator of a semver range: optional operator + (partial) version, or wildcard. */
const RANGE_COMPARATOR =
  /^(?:[\^~]|[<>]=?|=)?v?(?:\*|x|\d+(?:\.(?:\*|x|\d+)(?:\.(?:\*|x|\d+))?)?(?:-[0-9a-zA-Z.-]+)?)$/;
const PERMISSION_SEGMENT = /^[a-z][a-z0-9_]*$/;
const FEATURE_KEY = /^(limit|meter|flag)\.[a-z][a-z0-9_]*$/;
const FEATURE_TYPE_BY_PREFIX = { limit: 'limit', meter: 'metered', flag: 'boolean' } as const;
const EVENT_NAME = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9_.]*$/;

export const isSemver = (v: string): boolean => SEMVER.test(v);

export function isSemverRange(range: string): boolean {
  const alternatives = range.split('||').map((s) => s.trim());
  return alternatives.every((alt) => {
    if (alt === '') return false;
    // hyphen range "1.2.3 - 2.0.0"
    const hyphen = alt.split(/\s+-\s+/);
    if (hyphen.length === 2) return hyphen.every((p) => RANGE_COMPARATOR.test(p.trim()));
    return alt.split(/\s+/).every((c) => RANGE_COMPARATOR.test(c));
  });
}

/** Compare two valid semver versions by major.minor.patch (pre-release ordered before release). */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string) => {
    const m = SEMVER.exec(v);
    if (!m) throw new Error(`Invalid semver: ${v}`);
    return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = pa.nums[i]! - pb.nums[i]!;
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

const nonEmpty = z.string().trim().min(1);
const semver = z.string().refine(isSemver, { message: 'must be a valid semver version (e.g. "1.0.0")' });
const semverRange = z.string().refine(isSemverRange, { message: 'must be a valid semver range (e.g. "^1.0.0")' });

type NavItem = ModuleManifest['navigation'][number];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const navigationItem: z.ZodType<any> = z.lazy(() =>
  z.object({
    key: nonEmpty,
    label: nonEmpty,
    path: z.string().startsWith('/', { message: 'must start with "/" (relative to /o/[orgSlug]/m/<id>)' }),
    icon: z.string().optional(),
    order: z.number().int().optional(),
    requiredPermissions: z.array(nonEmpty).optional(),
    requiredFeatures: z.array(nonEmpty).optional(),
    children: z.array(navigationItem).optional(),
  }),
);

const baseSchema = z.object({
  manifestVersion: z.literal(1),
  id: z
    .string()
    .regex(MODULE_ID_PATTERN, { message: `must match ${MODULE_ID_PATTERN} (lowercase, digits, "-"; 3-50 chars)` }),
  name: nonEmpty,
  version: semver,
  description: nonEmpty,
  author: nonEmpty,
  category: z.enum(['productivity', 'analytics', 'operations', 'finance', 'hr', 'education', 'hospitality', 'other']),
  icon: z.string().optional(),
  platform: z.object({ minVersion: semver }),
  dependencies: z.array(z.object({ id: z.string().regex(MODULE_ID_PATTERN), version: semverRange })),
  permissions: z.array(
    z.object({
      key: nonEmpty,
      description: nonEmpty,
      group: z.string().optional(),
      scopableResourceTypes: z.array(nonEmpty).optional(),
    }),
  ),
  defaultRoleGrants: z.object({ admin: z.array(nonEmpty).optional(), member: z.array(nonEmpty).optional() }).optional(),
  navigation: z.array(navigationItem),
  requiredFeatures: z.array(nonEmpty),
  features: z
    .array(
      z.object({
        key: nonEmpty,
        name: nonEmpty,
        type: z.enum(['boolean', 'limit', 'metered']),
        unit: z.string().optional(),
        resetPeriod: z.enum(['billing_period', 'calendar_month', 'never']).optional(),
      }),
    )
    .optional(),
  configurationSchema: z.looseObject({ type: z.literal('object') }).optional(),
  defaultConfiguration: z.record(z.string(), z.unknown()).optional(),
  resourceTypes: z.array(z.object({ type: nonEmpty, description: nonEmpty })).optional(),
  events: z.object({ emits: z.array(nonEmpty).optional(), subscribes: z.array(nonEmpty).optional() }).optional(),
  lifecycle: z
    .object({
      onInstall: z.boolean().optional(),
      onActivate: z.boolean().optional(),
      onDeactivate: z.boolean().optional(),
      onUninstall: z.boolean().optional(),
    })
    .optional(),
  uninstall: z.object({ dataRetentionDays: z.number().int().min(0).max(3650) }),
});

function flattenNav(items: NavItem[], path: (string | number)[]) {
  const out: { item: NavItem; path: (string | number)[] }[] = [];
  items.forEach((item, i) => {
    const p = [...path, i];
    out.push({ item, path: p });
    if (item.children) out.push(...flattenNav(item.children, [...p, 'children']));
  });
  return out;
}

/**
 * Cross-field rules of docs/PLUGIN-ARCHITECTURE.md §2.1 that can be checked on a single manifest.
 * (Registry-level rules — uniqueness across modules, dependency cycles, version monotonicity,
 * Ajv compilation, minVersion ≤ running core — need external state and live in core-api.)
 */
export const moduleManifestSchema = baseSchema.superRefine((m, ctx) => {
  const add = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  const ns = `${m.id}.`;

  const permKeys = new Set<string>();
  m.permissions.forEach((p, i) => {
    const path = ['permissions', i, 'key'];
    if (!p.key.startsWith(ns)) {
      add(path, `permission key "${p.key}" must start with "${ns}"`);
    } else {
      const rest = p.key.slice(ns.length).split('.');
      if (rest.length < 2 || !rest.every((s) => PERMISSION_SEGMENT.test(s))) {
        add(path, `permission key "${p.key}" must have the form "${ns}<resource>.<action>" (lowercase segments)`);
      }
    }
    if ((RESERVED_PERMISSION_NAMESPACES as readonly string[]).includes(m.id)) {
      add(['id'], `module id "${m.id}" collides with a reserved core permission namespace`);
    }
    if (permKeys.has(p.key)) add(path, `duplicate permission key "${p.key}"`);
    permKeys.add(p.key);
  });

  const resourceTypes = new Set<string>();
  (m.resourceTypes ?? []).forEach((r, i) => {
    if (!r.type.startsWith(ns)) add(['resourceTypes', i, 'type'], `resource type "${r.type}" must start with "${ns}"`);
    if (resourceTypes.has(r.type)) add(['resourceTypes', i, 'type'], `duplicate resource type "${r.type}"`);
    resourceTypes.add(r.type);
  });
  m.permissions.forEach((p, i) =>
    (p.scopableResourceTypes ?? []).forEach((t, j) => {
      if (!resourceTypes.has(t)) {
        add(
          ['permissions', i, 'scopableResourceTypes', j],
          `unknown resource type "${t}" (declare it in resourceTypes)`,
        );
      }
    }),
  );

  // Permission references: this manifest's own or a core permission (core namespaces).
  const refOk = (k: string) =>
    permKeys.has(k) || (RESERVED_PERMISSION_NAMESPACES as readonly string[]).includes(k.split('.')[0]!);
  for (const role of ['admin', 'member'] as const) {
    (m.defaultRoleGrants?.[role] ?? []).forEach((k, i) => {
      if (!refOk(k))
        add(['defaultRoleGrants', role, i], `grant "${k}" is not a permission of this manifest or a core permission`);
    });
  }

  const navKeys = new Set<string>();
  const featureKeys = new Set<string>();
  const declaredFeatures = new Set<string>();
  (m.features ?? []).forEach((f, i) => {
    const path = ['features', i];
    const match = FEATURE_KEY.exec(f.key);
    if (!match) {
      add(
        [...path, 'key'],
        `feature key "${f.key}" must match ${FEATURE_KEY} ("limit.*", "meter.*" or "flag.*"; "module.${m.id}" is implicit)`,
      );
    } else if (FEATURE_TYPE_BY_PREFIX[match[1] as keyof typeof FEATURE_TYPE_BY_PREFIX] !== f.type) {
      add(
        [...path, 'type'],
        `feature "${f.key}" must have type "${FEATURE_TYPE_BY_PREFIX[match[1] as keyof typeof FEATURE_TYPE_BY_PREFIX]}"`,
      );
    }
    if (declaredFeatures.has(f.key)) add([...path, 'key'], `duplicate feature key "${f.key}"`);
    declaredFeatures.add(f.key);
    if (f.type === 'metered' && !f.resetPeriod) add([...path, 'resetPeriod'], 'metered features require resetPeriod');
  });

  const moduleFeature = `module.${m.id}`;
  if (!m.requiredFeatures.includes(moduleFeature)) {
    add(['requiredFeatures'], `requiredFeatures must include "${moduleFeature}"`);
  }
  m.requiredFeatures.forEach((k, i) => {
    if (featureKeys.has(k)) add(['requiredFeatures', i], `duplicate required feature "${k}"`);
    featureKeys.add(k);
    if (!/^(limit|meter|flag|module)\.[a-z][a-z0-9_-]*$/.test(k))
      add(['requiredFeatures', i], `invalid feature key "${k}"`);
    if (k.startsWith('module.') && k !== moduleFeature) {
      add(['requiredFeatures', i], `"${k}" is another module's feature; declare it under dependencies instead`);
    }
  });

  for (const { item, path } of flattenNav(m.navigation, ['navigation'])) {
    if (navKeys.has(item.key)) add([...path, 'key'], `duplicate navigation key "${item.key}"`);
    navKeys.add(item.key);
    (item.requiredPermissions ?? []).forEach((k, i) => {
      if (!refOk(k))
        add([...path, 'requiredPermissions', i], `"${k}" is not a permission of this manifest or a core permission`);
    });
  }

  const seenDeps = new Set<string>();
  m.dependencies.forEach((d, i) => {
    if (d.id === m.id) add(['dependencies', i, 'id'], 'a module cannot depend on itself');
    if (seenDeps.has(d.id)) add(['dependencies', i, 'id'], `duplicate dependency "${d.id}"`);
    seenDeps.add(d.id);
  });

  (m.events?.emits ?? []).forEach((e, i) => {
    if (!e.startsWith(ns) || !EVENT_NAME.test(e))
      add(['events', 'emits', i], `emitted event "${e}" must be namespaced "${ns}<event>"`);
  });
  (m.events?.subscribes ?? []).forEach((e, i) => {
    if (!EVENT_NAME.test(e))
      add(['events', 'subscribes', i], `event name "${e}" must be namespaced "<namespace>.<event>"`);
  });

  // Settings schema (configurationSchema is a JSON Schema object; full Ajv strict check happens in registry sync).
  const schema = m.configurationSchema;
  if (schema) {
    const props = schema.properties;
    if (props !== undefined && (typeof props !== 'object' || props === null || Array.isArray(props))) {
      add(['configurationSchema', 'properties'], 'must be an object of property schemas');
    }
    if (JSON.stringify(schema).includes('"$ref":"http')) {
      add(['configurationSchema'], 'remote $ref is not allowed');
    }
    const required = schema.required;
    const propKeys =
      props && typeof props === 'object' && !Array.isArray(props) ? Object.keys(props as object) : undefined;
    if (required !== undefined) {
      if (!Array.isArray(required) || !required.every((r) => typeof r === 'string')) {
        add(['configurationSchema', 'required'], 'must be an array of strings');
      } else if (propKeys) {
        required.forEach((r, i) => {
          if (!propKeys.includes(r))
            add(['configurationSchema', 'required', i], `required property "${r}" is not declared in properties`);
        });
      }
    }
    if (m.defaultConfiguration && propKeys && schema.additionalProperties !== true) {
      for (const k of Object.keys(m.defaultConfiguration)) {
        if (!propKeys.includes(k))
          add(['defaultConfiguration', k], `"${k}" is not declared in configurationSchema.properties`);
      }
    }
  } else if (m.defaultConfiguration) {
    add(['defaultConfiguration'], 'defaultConfiguration requires configurationSchema');
  }
});

export interface ManifestIssue {
  /** Dotted path, e.g. `permissions.0.key`. */
  path: string;
  message: string;
}

export type ManifestValidationResult =
  { ok: true; manifest: ModuleManifest; errors: [] } | { ok: false; manifest?: undefined; errors: ManifestIssue[] };

export interface ValidateManifestOptions {
  /** Running core version; when given, `platform.minVersion` must be <= it (§2.1 rule 7). */
  coreVersion?: string;
}

/** Validate an unknown value as a module manifest; never throws. */
export function validateManifest(input: unknown, options: ValidateManifestOptions = {}): ManifestValidationResult {
  const parsed = moduleManifestSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    };
  }
  const manifest = parsed.data as ModuleManifest;
  if (options.coreVersion && compareSemver(manifest.platform.minVersion, options.coreVersion) > 0) {
    return {
      ok: false,
      errors: [
        {
          path: 'platform.minVersion',
          message: `requires core >= ${manifest.platform.minVersion}, running ${options.coreVersion}`,
        },
      ],
    };
  }
  return { ok: true, manifest, errors: [] };
}

export class ManifestValidationError extends Error {
  constructor(
    public readonly moduleId: string,
    public readonly errors: ManifestIssue[],
  ) {
    super(
      `Invalid manifest for "${moduleId}":\n${errors.map((e) => `  - ${e.path || '(root)'}: ${e.message}`).join('\n')}`,
    );
    this.name = 'ManifestValidationError';
  }
}

/** Validate and return the manifest (typed); throws {@link ManifestValidationError}. Use as `export default defineManifest({...})`. */
export function defineManifest(manifest: ModuleManifest): ModuleManifest {
  const result = validateManifest(manifest);
  if (!result.ok) throw new ManifestValidationError(String((manifest as { id?: unknown })?.id ?? '?'), result.errors);
  return Object.freeze(result.manifest);
}
