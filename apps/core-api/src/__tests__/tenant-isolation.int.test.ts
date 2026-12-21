/**
 * P3-6 — tenant-scoped Prisma client against the real `core` schema (MULTI-TENANCY §6 #2): with two
 * organizations, a client scoped to org A never reads, updates or deletes org B's tenant rows, stamps
 * org A on creates, and treats B's ids as missing (no existence oracle). Also inside transactions.
 */
import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@nexuscore/db-core';
import { TenantIsolationError } from '@nexuscore/service-kit';

import { createCoreSystemClient, createTenantClient } from '../database/tenant-client.js';

describe('tenant-scoped client (integration, core schema)', () => {
  const rawClient = new PrismaClient({ datasourceUrl: process.env.CORE_DATABASE_URL, log: [] });
  // fixtures act as the platform (RLS bypass); the scoped clients below unwrap it and apply the tenant context
  const prisma = createCoreSystemClient(rawClient);
  const tag = randomUUID().slice(0, 8);
  let orgA: string;
  let orgB: string;
  let users: string[] = [];
  const settingKey = `test.isolation_${tag}`;

  beforeAll(async () => {
    const created = await Promise.all(
      ['a', 'b'].map((x) =>
        prisma.organization.create({
          data: { name: `Iso ${x} ${tag}`, slug: `iso-${x}-${tag}` },
          select: { id: true },
        }),
      ),
    );
    [orgA, orgB] = created.map((o) => o.id) as [string, string];
    users = (
      await Promise.all(
        ['a', 'b'].map((x) =>
          prisma.user.create({
            data: { name: `Iso ${x}`, email: `iso-${x}-${tag}@example.test` },
            select: { id: true },
          }),
        ),
      )
    ).map((u) => u.id);
    await prisma.organizationSetting.createMany({
      data: [
        { organizationId: orgA, key: settingKey, value: 'A' },
        { organizationId: orgB, key: settingKey, value: 'B' },
      ],
    });
    await prisma.membership.createMany({
      data: [
        { organizationId: orgA, userId: users[0]! },
        { organizationId: orgB, userId: users[1]! },
      ],
    });
  });

  afterAll(async () => {
    await prisma.organization.deleteMany({ where: { id: { in: [orgA, orgB] } } }); // cascades tenant rows
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await rawClient.$disconnect();
  });

  it('reads only its own tenant rows (list, first, unique, count)', async () => {
    const a = createTenantClient(prisma, orgA);
    expect((await a.organizationSetting.findMany({ where: { key: settingKey } })).map((s) => s.value)).toEqual(['A']);
    expect(await a.membership.count({ where: { userId: { in: users } } })).toBe(1);
    const bSetting = await prisma.organizationSetting.findFirstOrThrow({
      where: { organizationId: orgB, key: settingKey },
    });
    expect(await a.organizationSetting.findUnique({ where: { id: bSetting.id } })).toBeNull();
    expect(await a.organizationSetting.findFirst({ where: { id: bSetting.id } })).toBeNull();
  });

  it("cannot update or delete another tenant's rows (they look missing)", async () => {
    const a = createTenantClient(prisma, orgA);
    const bSetting = await prisma.organizationSetting.findFirstOrThrow({
      where: { organizationId: orgB, key: settingKey },
    });
    await expect(
      a.organizationSetting.update({ where: { id: bSetting.id }, data: { value: 'hacked' } }),
    ).rejects.toMatchObject({
      code: 'P2025',
    });
    await expect(a.organizationSetting.delete({ where: { id: bSetting.id } })).rejects.toMatchObject({ code: 'P2025' });
    expect((await a.organizationSetting.updateMany({ where: { key: settingKey }, data: { value: 'A2' } })).count).toBe(
      1,
    );
    expect((await prisma.organizationSetting.findUniqueOrThrow({ where: { id: bSetting.id } })).value).toBe('B');
  });

  it('stamps its tenant on creates, rejects foreign ones and works inside transactions', async () => {
    const key = `${settingKey}_tx`;
    await prisma.$transaction(async (tx) => {
      const a = createTenantClient(tx, orgA);
      const row = await a.organizationSetting.create({ data: { key, value: 1 } as never });
      expect(row.organizationId).toBe(orgA);
      expect(() => a.organizationSetting.create({ data: { organizationId: orgB, key: `${key}2`, value: 1 } })).toThrow(
        TenantIsolationError,
      );
    });
    expect(await prisma.organizationSetting.count({ where: { key, organizationId: orgA } })).toBe(1);
  });
});
