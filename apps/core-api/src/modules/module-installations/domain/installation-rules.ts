/**
 * Pure rules of the module installation lifecycle (PLUGIN-ARCHITECTURE §4): state machine, dependency checks
 * and structural configuration validation (JSON-Schema subset) with defaults.
 */
import {
  MODULE_INSTALLATION_TRANSITIONS,
  type ModuleInstallationStatus,
  type ModuleManifest,
} from '@nexuscore/contracts';

import { satisfiesRange } from '../../modules-registry/domain/semver-range.js';

export const canTransition = (from: ModuleInstallationStatus, to: ModuleInstallationStatus): boolean =>
  (MODULE_INSTALLATION_TRANSITIONS[from] as readonly ModuleInstallationStatus[]).includes(to);

/** Statuses in which an installation blocks a new install request. */
export const OCCUPIED_STATUSES = ['INSTALLING', 'ACTIVE', 'INACTIVE', 'UNINSTALLING'] as const;

export interface InstalledRef {
  key: string;
  status: string;
  version: string;
  dependencies: readonly { id: string; version: string }[];
}

/** Dependencies of `manifest` that are not ACTIVE with a satisfying version. */
export function unmetDependencies(
  manifest: Pick<ModuleManifest, 'dependencies'>,
  installed: ReadonlyMap<string, InstalledRef>,
): { module: string; range: string }[] {
  return manifest.dependencies
    .filter((d) => {
      const dep = installed.get(d.id);
      return dep?.status !== 'ACTIVE' || !satisfiesRange(dep.version, d.version);
    })
    .map((d) => ({ module: d.id, range: d.version }));
}

/** ACTIVE installations (other than `key`) that depend on `key`. */
export function activeDependents(key: string, installed: Iterable<InstalledRef>): string[] {
  return [...installed]
    .filter((i) => i.key !== key && i.status === 'ACTIVE' && i.dependencies.some((d) => d.id === key))
    .map((i) => i.key);
}

export interface ConfigIssue {
  field: string;
  code: string;
  message: string;
}

type Schema = Record<string, unknown>;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function checkValue(schema: Schema, value: unknown, path: string, out: ConfigIssue[]): void {
  const issue = (code: string, message: string): void => void out.push({ field: path, code, message });
  const type = schema.type;
  const typeOk =
    type === undefined ||
    (type === 'string' && typeof value === 'string') ||
    (type === 'number' && typeof value === 'number' && Number.isFinite(value)) ||
    (type === 'integer' && Number.isInteger(value)) ||
    (type === 'boolean' && typeof value === 'boolean') ||
    (type === 'array' && Array.isArray(value)) ||
    (type === 'object' && isObj(value)) ||
    (type === 'null' && value === null);
  if (!typeOk) return issue('type', `must be of type ${String(type)}`);
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => e === value))
    issue('enum', 'must be one of the allowed values');
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength)
      issue('minLength', `must be at least ${schema.minLength} characters`);
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength)
      issue('maxLength', `must be at most ${schema.maxLength} characters`);
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) issue('minimum', `must be >= ${schema.minimum}`);
    if (typeof schema.maximum === 'number' && value > schema.maximum) issue('maximum', `must be <= ${schema.maximum}`);
  }
  if (Array.isArray(value) && isObj(schema.items))
    value.forEach((v, i) => checkValue(schema.items as Schema, v, `${path}[${i}]`, out));
  if (isObj(value)) {
    const props = isObj(schema.properties) ? schema.properties : {};
    for (const r of Array.isArray(schema.required) ? schema.required : [])
      if (typeof r === 'string' && value[r] === undefined)
        out.push({ field: path ? `${path}.${r}` : r, code: 'required', message: 'is required' });
    for (const [k, v] of Object.entries(value)) {
      const sub = props[k];
      if (isObj(sub)) checkValue(sub, v, path ? `${path}.${k}` : k, out);
      else if (schema.additionalProperties === false)
        out.push({ field: path ? `${path}.${k}` : k, code: 'additionalProperties', message: 'is not allowed' });
    }
  }
}

/** Structural validation of `values` against the manifest's configuration schema (no schema → only `{}`/free object). */
export function validateConfiguration(schema: Schema | undefined, values: unknown): ConfigIssue[] {
  if (!isObj(values)) return [{ field: '', code: 'type', message: 'configuration must be an object' }];
  if (!schema) return [];
  const out: ConfigIssue[] = [];
  checkValue(schema, values, '', out);
  return out;
}

/** Defaults (manifest `defaultConfiguration`, then schema property `default`s) under the given values. */
export function applyDefaults(
  schema: Schema | undefined,
  defaults: Record<string, unknown> | undefined,
  values: Record<string, unknown> = {},
): Record<string, unknown> {
  const fromSchema: Record<string, unknown> = {};
  if (schema && isObj(schema.properties))
    for (const [k, p] of Object.entries(schema.properties))
      if (isObj(p) && p.default !== undefined) fromSchema[k] = p.default;
  return { ...fromSchema, ...(defaults ?? {}), ...values };
}
