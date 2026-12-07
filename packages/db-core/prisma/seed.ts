/**
 * core seed (docs/DATABASE.md §11, docs/AUTHORIZATION.md §3) — idempotent, safe to run repeatedly.
 *
 * Seeds:
 *   1. Core permission catalog (CORE_PERMISSION_DEFINITIONS from @nexuscore/contracts).
 *   2. System roles (organization_id NULL, is_system = true) and their core grants.
 *      `owner` has no stored grants: it resolves to ALL permissions at runtime.
 *
 * Not yet seeded (later phases): platform settings registry (P7-2), first-party modules +
 * module permissions (registry sync, P8), dev platform admin + demo org (needs Better Auth, P3).
 *
 * Runs with the core runtime role (CORE_DATABASE_URL → nexus_core): DML only.
 */
import {
  CORE_PERMISSION_DEFINITIONS,
  SYSTEM_ROLE_GRANTS,
  SYSTEM_ROLES,
  type SystemRoleKey,
} from '@nexuscore/contracts';

import { PrismaClient } from '../src/generated/client/index.js';

const SYSTEM_ROLE_DEFINITIONS: Readonly<Record<SystemRoleKey, { name: string; description: string }>> = {
  [SYSTEM_ROLES.OWNER]: {
    name: 'Owner',
    description: 'Full access to the organization, including ownership transfer, deletion and billing.',
  },
  [SYSTEM_ROLES.ADMIN]: {
    name: 'Admin',
    description:
      'Manage members, roles, modules and settings. Cannot transfer/delete the organization or manage billing.',
  },
  [SYSTEM_ROLES.BILLING_MANAGER]: {
    name: 'Billing manager',
    description: 'Manage subscription, payment methods, invoices and billing profile.',
  },
  [SYSTEM_ROLES.MEMBER]: {
    name: 'Member',
    description: 'Basic access to the organization and its active modules.',
  },
};

async function seedCore(prisma: PrismaClient): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // 1. Permission catalog (code is the source of truth for core permissions).
    for (const def of CORE_PERMISSION_DEFINITIONS) {
      await tx.permission.upsert({
        where: { key: def.key },
        create: { key: def.key, description: def.description, moduleId: null },
        update: { description: def.description, isDeprecated: false },
      });
    }

    const permissionIds = new Map(
      (
        await tx.permission.findMany({
          where: { key: { in: CORE_PERMISSION_DEFINITIONS.map((d) => d.key) } },
          select: { id: true, key: true },
        })
      ).map((p) => [p.key, p.id]),
    );

    // 2. System roles. Uniqueness of (key) WHERE organization_id IS NULL is a partial index
    //    (roles_system_key_uq), which Prisma's upsert cannot target — find-then-write instead.
    for (const [key, meta] of Object.entries(SYSTEM_ROLE_DEFINITIONS) as [
      SystemRoleKey,
      (typeof SYSTEM_ROLE_DEFINITIONS)[SystemRoleKey],
    ][]) {
      const existing = await tx.role.findFirst({ where: { organizationId: null, key }, select: { id: true } });
      const role = existing
        ? await tx.role.update({
            where: { id: existing.id },
            data: { name: meta.name, description: meta.description, isSystem: true },
          })
        : await tx.role.create({
            data: { key, name: meta.name, description: meta.description, isSystem: true, organizationId: null },
          });

      if (key === SYSTEM_ROLES.OWNER) continue; // computed at resolution time, never stored

      const grants = SYSTEM_ROLE_GRANTS[key].map((permKey) => {
        const permissionId = permissionIds.get(permKey);
        if (!permissionId) throw new Error(`seed: permission ${permKey} missing for role ${key}`);
        return { roleId: role.id, permissionId };
      });
      await tx.rolePermission.createMany({ data: grants, skipDuplicates: true });
    }
  });
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    await seedCore(prisma);
    const [permissions, roles, grants] = await Promise.all([
      prisma.permission.count(),
      prisma.role.count({ where: { isSystem: true } }),
      prisma.rolePermission.count(),
    ]);
    console.warn(`[db-core seed] permissions=${permissions} systemRoles=${roles} rolePermissions=${grants}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error('[db-core seed] failed', err);
  process.exit(1);
});
