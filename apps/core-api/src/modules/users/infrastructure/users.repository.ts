import { Injectable } from '@nestjs/common';
import type { AdminListUsersQuery } from '@nexuscore/contracts';
import type { MembershipStatus, PlatformRole, Prisma } from '@nexuscore/db-core';

import { PrismaService } from '../../../database/prisma.service.js';
import { createCoreSystemClient } from '../../../database/tenant-client.js';
import type { CoreTx } from '../../../database/transaction-host.js';

export interface UserRow {
  id: string;
  name: string;
  email: string;
  image: string | null;
  emailVerified: boolean;
  platformRole: PlatformRole;
  disabledAt: Date | null;
  twoFactorEnabled: boolean;
}

const USER_SELECT = {
  id: true,
  name: true,
  email: true,
  image: true,
  emailVerified: true,
  platformRole: true,
  disabledAt: true,
  twoFactorEnabled: true,
} as const;

export type AdminUserRow = UserRow & { createdAt: Date };
const ADMIN_USER_SELECT = { ...USER_SELECT, createdAt: true } as const;

export type AdminUserDetailRow = AdminUserRow & {
  memberships: { status: MembershipStatus; organization: { id: string; name: string; slug: string } }[];
};

const ADMIN_ORDER: Record<AdminListUsersQuery['sort'], Prisma.UserOrderByWithRelationInput[]> = {
  createdAt: [{ createdAt: 'asc' }, { id: 'asc' }],
  '-createdAt': [{ createdAt: 'desc' }, { id: 'desc' }],
  name: [{ name: 'asc' }, { id: 'asc' }],
  '-name': [{ name: 'desc' }, { id: 'desc' }],
  email: [{ email: 'asc' }, { id: 'asc' }],
  '-email': [{ email: 'desc' }, { id: 'desc' }],
};

/** `users` is a global table (identity); every method addresses one user by id. */
@Injectable()
export class UsersRepository {
  constructor(private readonly prisma: PrismaService) {}

  findById(userId: string, tx?: CoreTx): Promise<UserRow | null> {
    return (tx ?? this.prisma).user.findUnique({ where: { id: userId }, select: USER_SELECT });
  }

  updateProfile(tx: CoreTx, userId: string, data: { name?: string; image?: string | null }): Promise<UserRow> {
    return tx.user.update({ where: { id: userId }, data, select: USER_SELECT });
  }

  setDisabledAt(tx: CoreTx, userId: string, disabledAt: Date | null): Promise<UserRow> {
    return tx.user.update({ where: { id: userId }, data: { disabledAt }, select: USER_SELECT });
  }

  countLiveSessions(userId: string): Promise<number> {
    return this.prisma.session.count({ where: { userId, expiresAt: { gt: new Date() } } });
  }

  // ---- platform admin (cross-tenant by design; platform role enforced upstream) --------------------

  async adminList(q: AdminListUsersQuery): Promise<{ rows: AdminUserRow[]; total: number }> {
    const where: Prisma.UserWhereInput = {
      ...(q.status ? { disabledAt: q.status === 'disabled' ? { not: null } : null } : {}),
      ...(q.platformRole ? { platformRole: q.platformRole.toUpperCase() as PlatformRole } : {}),
      ...(q.q
        ? { OR: [{ email: { contains: q.q, mode: 'insensitive' } }, { name: { contains: q.q, mode: 'insensitive' } }] }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: ADMIN_ORDER[q.sort],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        select: ADMIN_USER_SELECT,
      }),
      this.prisma.user.count({ where }),
    ]);
    return { rows, total };
  }

  adminFind(userId: string): Promise<AdminUserDetailRow | null> {
    // platform admin view across organizations: reads memberships of every org -> RLS bypass (MULTI-TENANCY §8.3)
    return createCoreSystemClient(this.prisma).user.findUnique({
      where: { id: userId },
      select: {
        ...ADMIN_USER_SELECT,
        memberships: {
          where: { status: { not: 'REMOVED' } },
          orderBy: { joinedAt: 'asc' },
          select: { status: true, organization: { select: { id: true, name: true, slug: true } } },
        },
      },
    });
  }
}
