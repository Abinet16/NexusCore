import { createReportSchema, exportQuerySchema, overviewQuerySchema } from '../server/dto/schemas';

describe('DTO schemas', () => {
  it('overview: optional days 1..365, unknown keys rejected', () => {
    expect(overviewQuerySchema.parse({})).toEqual({});
    expect(overviewQuerySchema.parse({ days: '90' })).toEqual({ days: 90 });
    for (const bad of [{ days: '0' }, { days: '366' }, { days: 'x' }, { days: '1.5' }, { org: 'x' }])
      expect(overviewQuerySchema.safeParse(bad).success).toBe(false);
  });
  it('export: kind required, days default 30', () => {
    expect(exportQuerySchema.parse({ kind: 'usage' })).toEqual({ kind: 'usage', days: 30 });
    expect(exportQuerySchema.safeParse({ kind: 'nope' }).success).toBe(false);
    expect(exportQuerySchema.safeParse({}).success).toBe(false);
  });
  it('create report: trimmed name, known kind, integer range, strict', () => {
    expect(createReportSchema.parse({ name: '  Weekly ', kind: 'members', rangeDays: 7 }).name).toBe('Weekly');
    for (const bad of [
      { name: '', kind: 'members', rangeDays: 7 },
      { name: 'x', kind: 'other', rangeDays: 7 },
      { name: 'x', kind: 'members', rangeDays: 0 },
      { name: 'x', kind: 'members', rangeDays: 7, organizationId: 'x' },
    ])
      expect(createReportSchema.safeParse(bad).success).toBe(false);
  });
});
