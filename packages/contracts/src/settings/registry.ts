/**
 * Code-defined settings registry (docs/API-CONTRACTS.md §6.3/§6.14/§6.16, docs/DATABASE.md `*_settings`).
 * Keys are namespaced; values are validated against the setting's zod schema. Billing settings live in
 * billing-service (`billing_settings`) and are not part of this registry.
 */
import { z } from 'zod';

export const SETTING_SCOPES = ['platform', 'organization', 'user'] as const;
export type SettingScope = (typeof SETTING_SCOPES)[number];

export interface SettingDefinition {
  key: string;
  scope: SettingScope;
  schema: z.ZodType;
  default: unknown;
  /** Org scope: RBAC permission; platform scope: platform permission. Absent for user scope (own data). */
  readPermission?: string;
  writePermission?: string;
  /** Sensitive values are only returned to callers holding the write permission and are redacted in audit. */
  sensitive?: boolean;
}

const localeSchema = z
  .string()
  .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, 'must be a BCP 47 language tag')
  .max(35);
const timezoneSchema = z
  .string()
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'must be a valid IANA time zone');

const org = (key: string, schema: z.ZodType, def: unknown, sensitive = false): SettingDefinition => ({
  key,
  scope: 'organization',
  schema,
  default: def,
  readPermission: 'settings.read',
  writePermission: 'settings.manage',
  sensitive,
});
const user = (key: string, schema: z.ZodType, def: unknown): SettingDefinition => ({
  key,
  scope: 'user',
  schema,
  default: def,
});
const platform = (key: string, schema: z.ZodType, def: unknown, sensitive = false): SettingDefinition => ({
  key,
  scope: 'platform',
  schema,
  default: def,
  readPermission: 'platform.settings.read',
  writePermission: 'platform.settings.manage',
  sensitive,
});

export const SETTINGS_REGISTRY: readonly SettingDefinition[] = [
  org('general.locale', localeSchema, 'en'),
  org('general.timezone', timezoneSchema, 'UTC'),
  org('security.require_2fa', z.boolean(), false),
  user('locale', localeSchema, 'en'),
  user('ui.theme', z.enum(['light', 'dark', 'system']), 'system'),
  user('ui.last_organization_id', z.uuid().nullable(), null),
  platform('platform.signup_enabled', z.boolean(), true),
];

const BY_SCOPE_KEY = new Map(SETTINGS_REGISTRY.map((d) => [`${d.scope}:${d.key}`, d]));

export function getSettingDefinition(scope: SettingScope, key: string): SettingDefinition | undefined {
  return BY_SCOPE_KEY.get(`${scope}:${key}`);
}

export function listSettingDefinitions(scope: SettingScope): SettingDefinition[] {
  return SETTINGS_REGISTRY.filter((d) => d.scope === scope);
}

/** `{ key: value }` — defaults merged (API-CONTRACTS §6.14). */
export type SettingsMap = Record<string, unknown>;

/** PATCH body: `null` resets the key to its registry default. */
export const updateSettingsRequestSchema = z.record(z.string().min(1).max(100), z.unknown());
export type UpdateSettingsRequest = z.infer<typeof updateSettingsRequestSchema>;

export interface SettingsPatchIssue {
  field: string;
  code: 'UNKNOWN_SETTING' | 'INVALID_VALUE';
  message: string;
}

export interface SettingsPatchResult {
  /** key → validated (parsed) value to store */
  set: Record<string, unknown>;
  /** keys reset to default */
  reset: string[];
  issues: SettingsPatchIssue[];
}

/** Validates a partial update against the registry (no I/O). `null` resets unless the schema accepts null. */
export function validateSettingsPatch(scope: SettingScope, body: Record<string, unknown>): SettingsPatchResult {
  const result: SettingsPatchResult = { set: {}, reset: [], issues: [] };
  for (const [key, raw] of Object.entries(body)) {
    const def = getSettingDefinition(scope, key);
    if (!def) {
      result.issues.push({ field: key, code: 'UNKNOWN_SETTING', message: `Unknown ${scope} setting.` });
      continue;
    }
    const parsed = def.schema.safeParse(raw);
    if (parsed.success) {
      result.set[key] = parsed.data;
    } else if (raw === null) {
      result.reset.push(key);
    } else {
      result.issues.push({
        field: key,
        code: 'INVALID_VALUE',
        message: parsed.error.issues[0]?.message ?? 'Invalid value.',
      });
    }
  }
  return result;
}

/** Effective values: registry default overlaid by stored rows (rows with unknown/invalid values are ignored). */
export function resolveEffectiveSettings(
  scope: SettingScope,
  stored: ReadonlyMap<string, unknown> | Record<string, unknown>,
  opts: { includeSensitive: boolean },
): SettingsMap {
  const get = (k: string): unknown => (stored instanceof Map ? stored.get(k) : (stored as Record<string, unknown>)[k]);
  const out: SettingsMap = {};
  for (const def of listSettingDefinitions(scope)) {
    if (def.sensitive && !opts.includeSensitive) continue;
    const value = get(def.key);
    out[def.key] = value !== undefined && def.schema.safeParse(value).success ? value : def.default;
  }
  return out;
}
