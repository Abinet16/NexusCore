import {
  buildCsv,
  CSV_MAX_ROWS,
  csvCell,
  defaultDays,
  fillDays,
  growthSeries,
  needsAdvanced,
  resolveRange,
  usageRows,
} from '../server/domain/rules';

describe('ranges', () => {
  it('resolves the last N UTC days including today', () => {
    const r = resolveRange(7, new Date('2026-12-21T15:30:00Z'));
    expect(r.from.toISOString()).toBe('2026-12-15T00:00:00.000Z');
    expect(r.to.toISOString()).toBe('2026-12-22T00:00:00.000Z');
    expect(r.days).toBe(7);
  });
  it('clamps to 1..365', () => {
    expect(resolveRange(0, new Date()).days).toBe(1);
    expect(resolveRange(9999, new Date()).days).toBe(365);
  });
  it('windows over 30 days need advanced reporting', () => {
    expect(needsAdvanced(30)).toBe(false);
    expect(needsAdvanced(31)).toBe(true);
  });
  it('default range comes from the configuration, clamped to 30 without advanced reporting', () => {
    expect(defaultDays({ defaultDateRangeDays: 90 }, true)).toBe(90);
    expect(defaultDays({ defaultDateRangeDays: 90 }, false)).toBe(30);
    expect(defaultDays({}, true)).toBe(30);
    expect(defaultDays({ defaultDateRangeDays: 'x' }, true)).toBe(30);
  });
});

describe('series', () => {
  const range = { from: new Date('2026-12-19T00:00:00Z'), to: new Date('2026-12-22T00:00:00Z') };
  it('zero-fills every day of the range', () => {
    expect(fillDays(range, [{ date: '2026-12-20', count: 4 }])).toEqual([
      { date: '2026-12-19', count: 0 },
      { date: '2026-12-20', count: 4 },
      { date: '2026-12-21', count: 0 },
    ]);
  });
  it('derives the end-of-day headcount from today and the later joins', () => {
    const joined = fillDays(range, [
      { date: '2026-12-20', count: 2 },
      { date: '2026-12-21', count: 1 },
    ]);
    expect(growthSeries(10, joined)).toEqual([
      { date: '2026-12-19', joined: 0, total: 7 },
      { date: '2026-12-20', joined: 2, total: 9 },
      { date: '2026-12-21', joined: 1, total: 10 },
    ]);
  });
});

describe('usageRows', () => {
  it('keeps enabled limit/metered features with percentages', () => {
    const rows = usageRows({
      'limit.members': { enabled: true, limit: 10, used: 4 },
      'limit.projects': { enabled: true, limit: null, used: 3 },
      'flag.custom_roles': { enabled: true, limit: null },
      'meter.api_requests': { enabled: false, limit: 5 },
      'limit.storage_mb': { enabled: true, limit: 100 },
    });
    expect(rows).toEqual([
      { key: 'limit.members', name: 'Members', limit: 10, used: 4, percent: 40 },
      { key: 'limit.projects', name: 'Projects', limit: null, used: 3, percent: null },
      { key: 'limit.storage_mb', name: 'Storage (MB)', limit: 100, used: null, percent: null },
    ]);
  });
});

describe('csv', () => {
  it('quotes and neutralises spreadsheet formulas', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('@sum')).toBe("'@sum");
    expect(csvCell(-3)).toBe('-3');
    expect(csvCell(null)).toBe('');
  });
  it('builds a header + rows', () => {
    expect(
      buildCsv([
        { section: 'usage', label: 'Members', value: 4, limit: 10 },
        { section: 'usage', label: 'API', value: null },
      ]),
    ).toBe('section,label,value,limit\r\nusage,Members,4,10\r\nusage,API,,\r\n');
  });
  it('refuses oversize output', () => {
    const rows = Array.from({ length: CSV_MAX_ROWS + 1 }, (_, i) => ({ section: 's', label: String(i), value: i }));
    expect(buildCsv(rows)).toBeNull();
    expect(
      buildCsv(Array.from({ length: 2000 }, () => ({ section: 's', label: 'x'.repeat(600), value: 1 }))),
    ).toBeNull();
  });
});
