import { Injectable } from '@nestjs/common';
import type { ListInvitationsQuery, TenantContext } from '@nexuscore/contracts';
import type { InvitationStatus, Prisma } from '@nexuscore/db-core';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';
import type { CoreTx } from '../../../database/transaction-host.js';

type Ctx = Pick<TenantContext, 'organizationId'>;

export const INVITATION_SELECT = {
  id: true,
  organizationId: true,
  email: true,
  status: true,
  message: true,
  invitedById: true,
  expiresAt: true,
  createdAt: true,
  acceptedAt: true,
  revokedAt: true,
  roles: { select: { role: { select: { id: true, key: true, name: true, isSystem: true } } } },
} as const;

export interface InvitationRecord {
  id: string;
  organizationId: string;
  email: string;
  status: InvitationStatus;
  message: string | null;
  invitedById: string;
  expiresAt: Date;
  createdAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  roles: { role: { id: string; key: string; name: string; isSystem: boolean } }[];
}

@Injectable()
export class InvitationsRepository extends TenantRepository {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  async list(ctx: Ctx, query: ListInvitationsQuery): Promise<{ rows: InvitationRecord[]; total: number }> {
    const where: Prisma.InvitationWhereInput = query.status
      ? { status: query.status.toUpperCase() as InvitationStatus }
      : {};
    const db = this.db(ctx);
    const [rows, total] = await Promise.all([
      db.invitation.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: INVITATION_SELECT,
      }),
      db.invitation.count({ where }),
    ]);
    return { rows, total };
  }

  find(ctx: Ctx, id: string, tx?: CoreTx): Promise<InvitationRecord | null> {
    return this.db(ctx, tx).invitation.findFirst({ where: { id }, select: INVITATION_SELECT });
  }

  /**
   * Public/invitee entry point: the only cross-tenant read of invitations, keyed by the SHA-256 of a secret
   * token the caller holds (unique index lookup). Everything after it runs scoped to the found org.
   */
  findByTokenHash(tokenHash: string, tx?: CoreTx): Promise<InvitationRecord | null> {
    return this.unscoped(tx).invitation.findUnique({ where: { tokenHash }, select: INVITATION_SELECT });
  }

  async create(
    ctx: Ctx,
    data: { email: string; tokenHash: string; message: string | null; expiresAt: Date; invitedById: string },
    roleIds: readonly string[],
    tx: CoreTx,
  ): Promise<InvitationRecord> {
    const db = this.db(ctx, tx);
    const created = await db.invitation.create({
      data: { organizationId: ctx.organizationId, ...data },
      select: { id: true },
    });
    // invitation_roles has no organization_id (child of a tenant row created just above in this tx)
    await this.unscoped(tx).invitationRole.createMany({
      data: roleIds.map((roleId) => ({ invitationId: created.id, roleId })),
    });
    return (await this.find(ctx, created.id, tx))!;
  }

  /** Conditional state change (single-use / race-safe): only rows still in `from` are updated. */
  async transition(
    ctx: Ctx,
    id: string,
    from: { status: InvitationStatus; notExpiredAt?: Date },
    data: Prisma.InvitationUpdateManyMutationInput,
    tx: CoreTx,
  ): Promise<boolean> {
    const { count } = await this.db(ctx, tx).invitation.updateMany({
      where: { id, status: from.status, ...(from.notExpiredAt ? { expiresAt: { gt: from.notExpiredAt } } : {}) },
      data,
    });
    return count === 1;
  }

  /** ACTIVE / SUSPENDED membership of the user with this email in the org (already a member). */
  async memberWithEmail(ctx: Ctx, email: string, tx?: CoreTx): Promise<{ id: string; status: string } | null> {
    return this.db(ctx, tx).membership.findFirst({
      where: { status: { in: ['ACTIVE', 'SUSPENDED'] }, user: { email: { equals: email, mode: 'insensitive' } } },
      select: { id: true, status: true },
    });
  }

  async findMembershipOfUser(ctx: Ctx, userId: string, tx: CoreTx) {
    return this.db(ctx, tx).membership.findFirst({ where: { userId }, select: { id: true, status: true } });
  }

  /** Creates (or re-activates a REMOVED) membership and assigns the roles org-wide. */
  async upsertMembershipWithRoles(
    ctx: Ctx,
    data: { userId: string; invitedById: string; roleIds: readonly string[]; existingId: string | null },
    tx: CoreTx,
  ): Promise<string> {
    const db = this.db(ctx, tx);
    const now = new Date();
    const membershipId = data.existingId
      ? (
          await db.membership.update({
            where: { id: data.existingId },
            data: {
              status: 'ACTIVE',
              joinedAt: now,
              invitedById: data.invitedById,
              suspendedAt: null,
              removedAt: null,
              removedById: null,
            },
            select: { id: true },
          })
        ).id
      : (
          await db.membership.create({
            data: { organizationId: ctx.organizationId, userId: data.userId, invitedById: data.invitedById },
            select: { id: true },
          })
        ).id;
    await db.membershipRole.createMany({
      data: data.roleIds.map((roleId) => ({
        organizationId: ctx.organizationId,
        membershipId,
        roleId,
        scopeType: 'organization',
        scopeId: ctx.organizationId,
        assignedById: data.invitedById,
      })),
      skipDuplicates: true,
    });
    return membershipId;
  }

  /** Organization + inviter display data for emails / preview (global tables, explicit ids). */
  async displayInfo(organizationId: string, inviterId: string, tx?: CoreTx) {
    const db = this.unscoped(tx);
    const [org, inviter] = await Promise.all([
      db.organization.findUnique({
        where: { id: organizationId },
        select: { id: true, name: true, slug: true, logoUrl: true, status: true },
      }),
      db.user.findUnique({ where: { id: inviterId }, select: { name: true } }),
    ]);
    return { org, inviterName: inviter?.name ?? 'A team member' };
  }

  async systemRoleId(key: string, tx?: CoreTx): Promise<string | null> {
    const role = await this.unscoped(tx).role.findFirst({
      where: { organizationId: null, isSystem: true, key },
      select: { id: true },
    });
    return role?.id ?? null;
  }

  async userEmail(userId: string, tx?: CoreTx): Promise<string | null> {
    return (await this.unscoped(tx).user.findUnique({ where: { id: userId }, select: { email: true } }))?.email ?? null;
  }
}
