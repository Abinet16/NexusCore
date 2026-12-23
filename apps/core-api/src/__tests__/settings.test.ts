import {
  getSettingDefinition,
  listSettingDefinitions,
  resolveEffectiveSettings,
  SETTINGS_REGISTRY,
  validateSettingsPatch,
} from '@nexuscore/contracts';

describe('settings registry (P7-2)', () => {
  it('has unique keys per scope and defaults that satisfy their own schema', () => {
    const seen = new Set<string>();
    for (const d of SETTINGS_REGISTRY) {
      const id = `${d.scope}:${d.key}`;
      expect(seen.has(id)).toBe(false);
      seen.add(id);
      expect(d.schema.safeParse(d.default).success).toBe(true);
    }
  });

  it('org settings use RBAC permissions, platform settings platform permissions, user settings none', () => {
    expect(getSettingDefinition('organization', 'general.timezone')).toMatchObject({
      readPermission: 'settings.read',
      writePermission: 'settings.manage',
    });
    expect(getSettingDefinition('platform', 'platform.signup_enabled')?.writePermission).toBe(
      'platform.settings.manage',
    );
    expect(getSettingDefinition('user', 'ui.theme')?.writePermission).toBeUndefined();
  });

  it('validates values, rejects unknown keys, scope-mismatched keys and bad values; null resets', () => {
    const ok = validateSettingsPatch('organization', {
      'general.timezone': 'Africa/Addis_Ababa',
      'security.require_2fa': true,
    });
    expect(ok.issues).toEqual([]);
    expect(ok.set).toEqual({ 'general.timezone': 'Africa/Addis_Ababa', 'security.require_2fa': true });

    const bad = validateSettingsPatch('organization', { nope: 1, 'general.timezone': 'Mars/Base', 'ui.theme': 'dark' });
    expect(bad.issues.map((i) => [i.field, i.code])).toEqual([
      ['nope', 'UNKNOWN_SETTING'],
      ['general.timezone', 'INVALID_VALUE'],
      ['ui.theme', 'UNKNOWN_SETTING'],
    ]);

    const reset = validateSettingsPatch('organization', { 'general.locale': null });
    expect(reset.reset).toEqual(['general.locale']);
    // schemas that accept null store it
    expect(validateSettingsPatch('user', { 'ui.last_organization_id': null }).set).toEqual({
      'ui.last_organization_id': null,
    });
  });

  it('resolves effective values: defaults overlaid by valid stored rows, invalid rows ignored', () => {
    const stored = new Map<string, unknown>([
      ['general.locale', 'am'],
      ['general.timezone', 'not-a-zone'],
      ['legacy.key', 1],
    ]);
    const eff = resolveEffectiveSettings('organization', stored, { includeSensitive: false });
    expect(eff).toEqual({ 'general.locale': 'am', 'general.timezone': 'UTC', 'security.require_2fa': false });
    expect(Object.keys(eff).sort()).toEqual(
      listSettingDefinitions('organization')
        .map((d) => d.key)
        .sort(),
    );
  });
});
