/**
 * Dev/first-run platform admin seed (AUTHORIZATION §3.2, SECURITY §3.8, DATABASE §11): the first
 * PLATFORM_ADMIN is created by this CLI command, never through the public API.
 *
 *   SEED_PLATFORM_ADMIN_EMAIL=admin@example.com SEED_PLATFORM_ADMIN_PASSWORD='…' pnpm --filter @nexuscore/core-api db:seed
 *
 * Credentials come only from the environment (or the git-ignored apps/core-api/.env.local); nothing is
 * committed. Without them the command is a no-op. Idempotent: an existing user is promoted, verified and
 * re-enabled; an existing password is never overwritten. The password hash uses Better Auth's own
 * scrypt implementation so the account signs in through `/api/auth/sign-in/email`.
 */
import { PrismaClient } from '@nexuscore/db-core';
import { loadEnvFiles } from '@nexuscore/service-kit';
import { hashPassword } from 'better-auth/crypto';

const MIN_PASSWORD_LENGTH = 10;

async function main(): Promise<void> {
  loadEnvFiles();
  const email = process.env.SEED_PLATFORM_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SEED_PLATFORM_ADMIN_PASSWORD;
  const name = process.env.SEED_PLATFORM_ADMIN_NAME?.trim() || 'Platform Admin';
  if (!email || !password) {
    console.warn(
      '[core-api seed] SEED_PLATFORM_ADMIN_EMAIL / SEED_PLATFORM_ADMIN_PASSWORD not set — skipping platform admin',
    );
    return;
  }
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error('SEED_PLATFORM_ADMIN_EMAIL is not an email address');
  if (password.length < MIN_PASSWORD_LENGTH)
    throw new Error(`SEED_PLATFORM_ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters`);

  const prisma = new PrismaClient({ datasourceUrl: process.env.CORE_DATABASE_URL });
  try {
    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({ where: { email }, select: { id: true } });
      const user = existing
        ? await tx.user.update({
            where: { id: existing.id },
            data: { platformRole: 'PLATFORM_ADMIN', emailVerified: true, disabledAt: null },
            select: { id: true },
          })
        : await tx.user.create({
            data: { email, name, emailVerified: true, platformRole: 'PLATFORM_ADMIN' },
            select: { id: true },
          });
      const credential = await tx.account.findFirst({
        where: { userId: user.id, providerId: 'credential' },
        select: { id: true },
      });
      if (!credential) {
        await tx.account.create({
          data: {
            userId: user.id,
            providerId: 'credential',
            accountId: user.id,
            password: await hashPassword(password),
          },
        });
      }
      await tx.auditLog.create({
        data: {
          organizationId: null,
          actorType: 'SYSTEM',
          action: 'platform.admin_seeded',
          resourceType: 'user',
          resourceId: user.id,
          metadata: { created: !existing, credentialCreated: !credential },
        },
      });
      return { id: user.id, created: !existing };
    });
    console.warn(`[core-api seed] platform admin ${email} ${result.created ? 'created' : 'ensured'} (${result.id})`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error('[core-api seed] failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
