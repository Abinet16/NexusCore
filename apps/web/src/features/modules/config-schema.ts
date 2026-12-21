/**
 * Manifest `configurationSchema` (JSON Schema subset validated by core-api: type, enum, min/maxLength,
 * minimum/maximum, items, properties, required, additionalProperties) → flat form fields and back.
 */
import type { JsonSchemaObject } from '@nexuscore/contracts';

export type ConfigFieldKind = 'text' | 'textarea' | 'select' | 'number' | 'switch' | 'tags' | 'json';

export interface ConfigField {
  name: string;
  label: string;
  description?: string;
  kind: ConfigFieldKind;
  required: boolean;
  integer?: boolean;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  options?: { value: string | number | boolean; label: string }[];
  /** Item type of `tags` fields. */
  itemType?: 'string' | 'number';
  defaultValue?: unknown;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown) => (typeof v === 'number' ? v : undefined);

const humanize = (name: string) => {
  const spaced = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
  const lower = spaced.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
};

function fieldOf(name: string, schema: Obj, required: boolean): ConfigField {
  const base = {
    name,
    label: typeof schema.title === 'string' ? schema.title : humanize(name),
    required,
    ...(typeof schema.description === 'string' ? { description: schema.description } : {}),
    ...(schema.default !== undefined ? { defaultValue: schema.default } : {}),
  };
  if (Array.isArray(schema.enum) && schema.enum.length) {
    const options = schema.enum
      .filter((e): e is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof e))
      .map((e) => ({ value: e, label: String(e) }));
    return { ...base, kind: 'select', options };
  }
  switch (schema.type) {
    case 'boolean':
      return { ...base, kind: 'switch' };
    case 'number':
    case 'integer':
      return {
        ...base,
        kind: 'number',
        integer: schema.type === 'integer',
        ...(num(schema.minimum) !== undefined ? { min: num(schema.minimum)! } : {}),
        ...(num(schema.maximum) !== undefined ? { max: num(schema.maximum)! } : {}),
      };
    case 'string': {
      const max = num(schema.maxLength);
      return {
        ...base,
        kind: schema.format === 'textarea' || (max !== undefined && max > 200) ? 'textarea' : 'text',
        ...(num(schema.minLength) !== undefined ? { minLength: num(schema.minLength)! } : {}),
        ...(max !== undefined ? { maxLength: max } : {}),
      };
    }
    case 'array': {
      const itemType = isObj(schema.items) ? schema.items.type : undefined;
      if (itemType === 'string' || itemType === 'number' || itemType === 'integer')
        return { ...base, kind: 'tags', itemType: itemType === 'string' ? 'string' : 'number' };
      return { ...base, kind: 'json' };
    }
    default:
      return { ...base, kind: 'json' };
  }
}

/** Top-level properties of the schema as form fields (declaration order). */
export function fieldsFromSchema(schema: JsonSchemaObject | null | undefined): ConfigField[] {
  if (!schema || !isObj(schema.properties)) return [];
  const required = new Set(Array.isArray(schema.required) ? schema.required.filter((r) => typeof r === 'string') : []);
  return Object.entries(schema.properties)
    .filter((entry): entry is [string, Obj] => isObj(entry[1]))
    .map(([name, prop]) => fieldOf(name, prop, required.has(name)));
}

/** Stored value → form control value (`json` fields are edited as text). */
export function toFormValues(fields: ConfigField[], values: Obj): Obj {
  const out: Obj = {};
  for (const f of fields) {
    const v = values[f.name] !== undefined ? values[f.name] : f.defaultValue;
    if (v === undefined) continue;
    out[f.name] = f.kind === 'json' ? JSON.stringify(v, null, 2) : v;
  }
  return out;
}

export class ConfigJsonError extends Error {
  constructor(readonly field: string) {
    super(`${field} is not valid JSON`);
  }
}

/**
 * Form values → API `values`. Empty optional fields are omitted; keys the schema does not describe are
 * carried over from `initial` (PUT replaces the whole document). Throws {@link ConfigJsonError} for bad JSON.
 */
export function fromFormValues(fields: ConfigField[], form: Obj, initial: Obj): Obj {
  const known = new Set(fields.map((f) => f.name));
  const out: Obj = {};
  for (const [k, v] of Object.entries(initial)) if (!known.has(k)) out[k] = v;
  for (const f of fields) {
    const v = form[f.name];
    if (v === undefined || v === null || v === '' || (f.kind === 'tags' && Array.isArray(v) && v.length === 0)) {
      if (f.kind === 'switch' && v === undefined && f.required) out[f.name] = false;
      continue;
    }
    if (f.kind === 'json') {
      try {
        out[f.name] = JSON.parse(String(v));
      } catch {
        throw new ConfigJsonError(f.name);
      }
    } else out[f.name] = v;
  }
  return out;
}
