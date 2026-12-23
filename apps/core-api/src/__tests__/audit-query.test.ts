import { adminListAuditLogsQuerySchema, auditLogFilterSchema, listAuditLogsQuerySchema } from '@nexuscore/contracts';

import {
  auditCsvRow,
  buildAuditWhere,
  csvCell,
  decodeAuditCursor,
  encodeAuditCursor,
} from '../modules/audit-logs/domain/audit-query.js';

const uuid = '0198a2f0-1c2d-7abc-8def-0123456789ab';

describe('audit filter parsing (P7-1)', () => {
  it('applies defaults and coerces limit', () => {
    expect(listAuditLogsQuerySchema.parse({}).limit).toBe(50);
    expect(listAuditLogsQuerySchema.parse({ limit: '100' }).limit).toBe(100);
    expect(listAuditLogsQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(listAuditLogsQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
  });

  it('rejects unknown keys (organizationId smuggling), bad uuids, bad enums and inverted ranges', () => {
    expect(listAuditLogsQuerySchema.safeParse({ organizationId: uuid }).success).toBe(false);
    expect(adminListAuditLogsQuerySchema.safeParse({ organizationId: uuid }).success).toBe(true);
    expect(listAuditLogsQuerySchema.safeParse({ actorUserId: 'nope' }).success).toBe(false);
    expect(listAuditLogsQuerySchema.safeParse({ outcome: 'weird' }).success).toBe(false);
    expect(listAuditLogsQuerySchema.safeParse({ action: 'a b' }).success).toBe(false);
    expect(
      listAuditLogsQuerySchema.safeParse({ from: '2026-02-01T00:00:00Z', to: '2026-01-01T00:00:00Z' }).success,
    ).toBe(false);
  });

  it('parses dates into Date objects', () => {
    const parsed = auditLogFilterSchema.parse({ from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z' });
    expect(parsed.from).toBeInstanceOf(Date);
    expect(JSON.parse(JSON.stringify(parsed))).toEqual({
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-02T00:00:00.000Z',
    });
  });

  it('builds where: org scope, exact vs prefix action, outcome upper-cased, cursor keyset', () => {
    const where = buildAuditWhere(
      uuid,
      auditLogFilterSchema.parse({ action: 'billing.*', outcome: 'denied', resourceType: 'invoice' }),
      { createdAt: new Date('2026-01-01T00:00:00Z'), id: uuid },
    );
    const and = (where as { AND: unknown[] }).AND;
    expect(and).toContainEqual({ organizationId: uuid });
    expect(and).toContainEqual({ action: { startsWith: 'billing.' } });
    expect(and).toContainEqual({ outcome: 'DENIED' });
    expect(JSON.stringify(and)).toContain('"lt"');
    expect(buildAuditWhere(uuid, { action: 'a.b' })).toEqual({
      AND: [{ organizationId: uuid }, { action: { equals: 'a.b' } }],
    });
    expect(buildAuditWhere(undefined, {})).toEqual({});
  });

  it('round-trips cursors and rejects garbage with 400', () => {
    const row = { createdAt: new Date('2026-03-04T05:06:07.123Z'), id: uuid };
    expect(decodeAuditCursor(encodeAuditCursor(row))).toEqual(row);
    for (const bad of ['%%%', Buffer.from('{}').toString('base64url'), Buffer.from('nope').toString('base64url')])
      expect(() => decodeAuditCursor(bad)).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
  });

  it('csv escapes quotes/newlines and neutralises formula injection', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell(null)).toBe('');
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
    expect(
      auditCsvRow({
        id: uuid,
        organizationId: null,
        actorType: 'user',
        actorUserId: null,
        actorMembershipId: null,
        action: 'x.y',
        outcome: 'success',
        resourceType: null,
        resourceId: null,
        metadata: null,
        ipAddress: null,
        userAgent: null,
        requestId: null,
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    ).toBe(`${uuid},2026-01-01T00:00:00.000Z,,user,,x.y,success,,,,,\r\n`);
  });
});
