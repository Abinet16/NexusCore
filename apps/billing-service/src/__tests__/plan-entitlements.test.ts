/** Pure validation of plan-entitlement replacements (feature existence, value vs feature kind). */
import { validatePlanEntitlements } from '../modules/catalog/domain/plan-entitlements.js';

const features = [
  { id: 'f1', key: 'flag.custom_roles', type: 'BOOLEAN' as const },
  { id: 'f2', key: 'limit.members', type: 'LIMIT' as const },
  { id: 'f3', key: 'meter.api_calls', type: 'METERED' as const },
];

describe('validatePlanEntitlements', () => {
  it('maps limits by kind; disabled entitlements and booleans store no limit; null = unlimited', () => {
    const rows = validatePlanEntitlements(
      [
        { featureKey: 'flag.custom_roles', enabled: true },
        { featureKey: 'limit.members', enabled: true, limitValue: 10 },
        { featureKey: 'meter.api_calls', enabled: false, limitValue: 5 },
      ],
      features,
    );
    expect(rows.map((r) => [r.featureKey, r.enabled, r.limitValue])).toEqual([
      ['flag.custom_roles', true, null],
      ['limit.members', true, 10n],
      ['meter.api_calls', false, null],
    ]);
    expect(
      validatePlanEntitlements([{ featureKey: 'limit.members', enabled: true, limitValue: null }], features)[0]!
        .limitValue,
    ).toBeNull();
  });

  it('rejects unknown features', () => {
    expect(() => validatePlanEntitlements([{ featureKey: 'flag.nope', enabled: true }], features)).toThrow(
      expect.objectContaining({
        code: 'BUSINESS_RULE_VIOLATION',
        meta: expect.objectContaining({ rule: 'unknown_feature' }),
      }),
    );
  });

  it('rejects a limit on a boolean feature', () => {
    expect(() =>
      validatePlanEntitlements([{ featureKey: 'flag.custom_roles', enabled: true, limitValue: 3 }], features),
    ).toThrow(expect.objectContaining({ meta: expect.objectContaining({ rule: 'feature_type_mismatch' }) }));
  });
});
