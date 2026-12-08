import { Injectable } from '@nestjs/common';
import type { ListMembersQuery, TenantContext } from '@nexuscore/contracts';
import type { MembershipStatus, Prisma } from '@nexuscore/db-core';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';
import type { CoreTx } from '../../../database/transaction-host.js';
import type { MemberDetailRecord, MemberRecord } from '../domain/member.mapper.js';

type Ctx = Pick<TenantContext, 'organizationId'>;

export const ASSIGNMENT_RECORD_SELECT = {
  id: true,
  scopeType: true,
  scopeId: true,
  assignedById: true,
  createdAt: true,
  role: { select: { id: true, key: true, name: true, isSystem: true } },
} as const;

export const OVERRIDE_RECORD_SELECT = {
  id: true,
  membershipId: true,
  effect: true,
  scopeType: true,
  scopeId: true,
  reason: true,
  expiresAt: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  permission: { select: { key: true } },
} as const;

const MEMBER_SELECT = {
  id: true,
  status: true,
  joinedAt: true,
  user: { select: { id: true, name: true, email: true, image: true } },
  roles: { select: ASSIGNMENT_RECORD_SELECT, orderBy: { createdAt: 'asc' } },
} as const;

const MEMBER_DETAIL_SELECT = {
  ...MEMBER_SELECT,
  invitedById: true,
  suspendedAt: true,
  removedAt: true,
  overrides: { select: OVERRIDE_RECORD_SELECT, orderBy: { createdAt: 'asc' } },
} as const;

const ORDER: Record<ListMembersQuery['sort'], Prisma.MembershipOrderByWithRelationInput[]> = {
  joinedAt: [{ joinedAt: 'asc' }, { id: 'asc' }],
  '-joinedAt': [{ joinedAt: 'desc' }, { id: 'desc' }],
  name: [{ user: { name: 'asc' } }, { id: 'asc' }],
  '-name': [{ user: { name: 'desc' } }, { id: 'desc' }],
  email: [{ user: { email: 'asc' } }, { id: 'asc' }],
  '-email': [{ user: { email: 'desc' } }, { id: 'desc' }],
};

@Injectable()
export class MembersRepository extends TenantRepository {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  async list(ctx: Ctx, query: ListMembersQuery): Promise<{ rows: MemberRecord[]; total: number }> {
    const status: MembershipStatus[] = query.status
      ? [query.status.toUpperCase() as MembershipStatus]
      : ['ACTIVE', 'SUSPENDED'];
    const where: Prisma.MembershipWhereInput = {
      status: { in: status },
      ...(query.q
        ? {
            user: {
              OR: [
                { name: { contains: query.q, mode: 'insensitive' } },
                { email: { contains: query.q, mode: 'insensitive' } },
              ],
            },
          }
        : {}),
      ...(query.roleId ? { roles: { some: { roleId: query.roleId } } } : {}),
    };
    const db = this.db(ctx);
    const [rows, total] = await Promise.all([
      db.membership.findMany({
        where,
        orderBy: ORDER[query.sort],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: MEMBER_SELECT,
      }),
      db.membership.count({ where }),
    ]);
    return { rows, total };
  }

  async findDetail(ctx: Ctx, membershipId: string, tx?: CoreTx): Promise<MemberDetailRecord | null> {
    return this.db(ctx, tx).membership.findFirst({ where: { id: membershipId }, select: MEMBER_DETAIL_SELECT });
  }

  async findMember(ctx: Ctx, membershipId: string, tx?: CoreTx): Promise<MemberRecord | null> {
    return this.db(ctx, tx).membership.findFirst({ where: { id: membershipId }, select: MEMBER_SELECT });
  }

  async updateStatus(
    ctx: Ctx,
    membershipId: string,
    data: Pick<Prisma.MembershipUpdateInput, 'status' | 'suspendedAt' | 'removedAt' | 'removedById'>,
    tx: CoreTx,
  ): Promise<MemberRecord> {
    return this.db(ctx, tx).membership.update({ where: { id: membershipId }, data, select: MEMBER_SELECT });
  }

  /** Removal revokes every grant of the membership (role assignments + overrides) in the same transaction. */
  async deleteAccessRows(ctx: Ctx, membershipId: string, tx: CoreTx): Promise<void> {
    const db = this.db(ctx, tx);
    await db.membershipRole.deleteMany({ where: { membershipId } });
    await db.membershipPermissionOverride.deleteMany({ where: { membershipId } });
  }
}
