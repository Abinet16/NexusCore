/**
 * InvitationsService (P4-5) — AUTHORIZATION §1.4, §6; DATABASE §10 "Accept invitation".
 *
 * Admin side: create (members.create; roles.assign as well for roles other than `member`; grant ceiling and
 * owner-only rules on the invited roles), resend (rotates the token — the old link dies — and extends the
 * expiry), revoke. Each sends/records in ONE transaction: invitation row + audit + outbox (+ email event).
 * Invitee side: preview (public, rate-limited), accept (verified session whose email matches; single use by a
 * conditional PENDING→ACCEPTED update; membership + roles + authz_version++ + audit + outbox), decline.
 * Expired / revoked / used / unknown tokens all answer 410 INVITATION_EXPIRED (no oracle).
 */
import { Injectable } from '@nestjs/common';
import {
  type AcceptInvitationResponse,
  type CreateInvitationRequest,
  EMAIL_TEMPLATES,
  EVENT_TYPES,
  type Invitation,
  type InvitationAcceptedEvent,
  type InvitationCreatedEvent,
  type InvitationPreview,
  type InvitationStatus,
  type ListInvitationsQuery,
  type MembershipCreatedEvent,
  type OrganizationStatus,
  RBAC_RULES,
  SYSTEM_ROLES,
} from '@nexuscore/contracts';
import { AppException, InjectConfig, paginated, type PaginatedResult, writeOutboxEvent } from '@nexuscore/service-kit';

import type { CoreApiConfig } from '../../../config/core-api.config.js';
import { type CoreTx, TransactionHost } from '../../../database/transaction-host.js';
import { AuditService } from '../../audit-logs/application/audit.service.js';
import type { AuthPrincipal, RequestTenant } from '../../auth/auth.types.js';
import { AccessPolicy } from '../../authorization/application/access-policy.service.js';
import { AuthorizationService } from '../../authorization/application/authorization.service.js';
import { AuthzChangeService } from '../../authorization/application/authz-change.service.js';
import { EntitlementsClient } from '../../entitlements/application/entitlements.client.js';
import { rbacErrors } from '../../authorization/domain/rbac-errors.js';
import { AuthorizationRepository } from '../../authorization/infrastructure/authorization.repository.js';
import { enqueueEmail } from '../../notifications/application/email-requests.js';
import {
  generateInvitationToken,
  hashInvitationToken,
  invitationExpiry,
  maskEmail,
} from '../domain/invitation-token.js';
import { type InvitationRecord, InvitationsRepository } from '../infrastructure/invitations.repository.js';

const gone = () =>
  new AppException('INVITATION_EXPIRED', 'This invitation is no longer valid. Ask for a new invitation.');
const notFound = () => new AppException('NOT_FOUND', 'Invitation not found.');
const notPending = (status: string) =>
  new AppException('INVALID_STATE_TRANSITION', `Invitation is ${status.toLowerCase()}.`, {
    meta: { from: status.toLowerCase() },
  });
const isUniqueViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';

export function toInvitation(row: InvitationRecord): Invitation {
  return {
    id: row.id,
    email: row.email,
    status: row.status.toLowerCase() as InvitationStatus,
    roles: row.roles.map((r) => r.role),
    message: row.message,
    invitedById: row.invitedById,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

@Injectable()
export class InvitationsService {
  constructor(
    @InjectConfig() private readonly config: CoreApiConfig,
    private readonly invitations: InvitationsRepository,
    private readonly roles: AuthorizationRepository,
    private readonly policy: AccessPolicy,
    private readonly authz: AuthorizationService,
    private readonly transactions: TransactionHost,
    private readonly changes: AuthzChangeService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsClient,
  ) {}

  // ---- admin side ---------------------------------------------------------------------------------------

  async list(tenant: RequestTenant, query: ListInvitationsQuery): Promise<PaginatedResult<Invitation>> {
    const { rows, total } = await this.invitations.list(tenant, query);
    return paginated(rows.map(toInvitation), {
      type: 'page',
      page: query.page,
      pageSize: query.pageSize,
      totalItems: total,
      totalPages: Math.ceil(total / query.pageSize),
    });
  }

  async create(actor: RequestTenant, principal: AuthPrincipal, input: CreateInvitationRequest): Promise<Invitation> {
    const roleIds = [...new Set(input.roleIds)];
    const roles = await this.roles.findAssignableRoles(actor.organizationId, roleIds);
    const missing = roleIds.find((id) => !roles.some((r) => r.id === id));
    if (missing) throw rbacErrors.unknownRole(missing);
    if (roles.some((r) => !(r.isSystem && r.key === SYSTEM_ROLES.MEMBER)))
      await this.authz.assert(actor, 'roles.assign');
    await this.policy.assertCanGrantRoles(actor, roles);
    // limit.members (BILLING §6.1): current snapshot first (fail closed), then lock + count inside the tx
    const { response: ent } = await this.entitlements.resolve(actor.organizationId, {
      mode: 'write',
      mirrorVersion: actor.entitlementsVersion,
    });

    const token = generateInvitationToken();
    try {
      return await this.transactions.run(async (tx) => {
        if (await this.invitations.memberWithEmail(actor, input.email, tx))
          throw new AppException('CONFLICT', 'This person is already a member.', {
            meta: { rule: RBAC_RULES.ALREADY_MEMBER },
          });
        await this.entitlements.assertMemberSeat(tx, ent.snapshot);
        const invitation = await this.invitations.create(
          actor,
          {
            email: input.email,
            tokenHash: hashInvitationToken(token),
            message: input.message ?? null,
            expiresAt: invitationExpiry(this.config.INVITATION_TTL_DAYS),
            invitedById: actor.userId,
          },
          roleIds,
          tx,
        );
        await this.record(tx, actor, 'invitation.created', invitation.id, {
          after: { email: invitation.email, roleKeys: roles.map((r) => r.key), expiresAt: invitation.expiresAt },
        });
        await writeOutboxEvent<InvitationCreatedEvent['type'], InvitationCreatedEvent['payload']>(tx, {
          source: 'core-api',
          type: EVENT_TYPES.INVITATION_CREATED,
          aggregateType: 'invitation',
          aggregateId: invitation.id,
          organizationId: actor.organizationId,
          actor: { type: 'user', userId: actor.userId },
          payload: {
            invitationId: invitation.id,
            email: invitation.email,
            roleKeys: roles.map((r) => r.key),
            expiresAt: invitation.expiresAt.toISOString(),
          },
        });
        await this.sendEmail(tx, invitation, token, principal.name);
        return toInvitation(invitation);
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new AppException('CONFLICT', 'A pending invitation for this email already exists.');
      throw error;
    }
  }

  async resend(actor: RequestTenant, principal: AuthPrincipal, id: string): Promise<Invitation> {
    return this.transactions.run(async (tx) => {
      const before = await this.invitations.find(actor, id, tx);
      if (!before) throw notFound();
      if (before.status !== 'PENDING') throw notPending(before.status);
      const token = generateInvitationToken();
      const expiresAt = invitationExpiry(this.config.INVITATION_TTL_DAYS);
      if (
        !(await this.invitations.transition(
          actor,
          id,
          { status: 'PENDING' },
          { tokenHash: hashInvitationToken(token), expiresAt },
          tx,
        ))
      )
        throw notPending('changed');
      const after = (await this.invitations.find(actor, id, tx))!;
      await this.record(tx, actor, 'invitation.resent', id, {
        before: { expiresAt: before.expiresAt },
        after: { expiresAt: after.expiresAt },
        tokenRotated: true,
      });
      await this.sendEmail(tx, after, token, principal.name);
      return toInvitation(after);
    });
  }

  async revoke(actor: RequestTenant, id: string): Promise<void> {
    await this.transactions.run(async (tx) => {
      const before = await this.invitations.find(actor, id, tx);
      if (!before) throw notFound();
      if (before.status !== 'PENDING') throw notPending(before.status);
      await this.invitations.transition(
        actor,
        id,
        { status: 'PENDING' },
        { status: 'REVOKED', revokedAt: new Date(), revokedById: actor.userId },
        tx,
      );
      await this.record(tx, actor, 'invitation.revoked', id, {
        before: { status: 'PENDING' },
        after: { status: 'REVOKED' },
        email: before.email,
      });
    });
  }

  // ---- invitee side --------------------------------------------------------------------------------------

  /** A PENDING, unexpired invitation for the token, else 410 (unknown tokens included — no oracle). */
  private async usable(token: string, tx?: CoreTx): Promise<InvitationRecord> {
    const invitation = await this.invitations.findByTokenHash(hashInvitationToken(token), tx);
    if (!invitation || invitation.status !== 'PENDING') throw gone();
    if (invitation.expiresAt.getTime() <= Date.now()) {
      if (!tx) await this.markExpired(invitation);
      throw gone();
    }
    return invitation;
  }

  private async markExpired(invitation: InvitationRecord): Promise<void> {
    await this.transactions.run(async (tx) => {
      const changed = await this.invitations.transition(
        { organizationId: invitation.organizationId },
        invitation.id,
        { status: 'PENDING' },
        { status: 'EXPIRED' },
        tx,
      );
      if (changed)
        await this.audit.record(tx, {
          organizationId: invitation.organizationId,
          actor: { type: 'SYSTEM' },
          action: 'invitation.expired',
          resource: { type: 'invitation', id: invitation.id },
          metadata: { expiresAt: invitation.expiresAt },
        });
    });
  }

  async preview(token: string): Promise<InvitationPreview> {
    const invitation = await this.usable(token);
    const { org, inviterName } = await this.invitations.displayInfo(invitation.organizationId, invitation.invitedById);
    if (!org || org.status === 'DELETED') throw gone();
    return {
      organization: { name: org.name, logoUrl: org.logoUrl },
      inviterName,
      email: maskEmail(invitation.email),
      expiresAt: invitation.expiresAt.toISOString(),
    };
  }

  private assertEmailMatches(principal: AuthPrincipal, invitation: InvitationRecord): void {
    if (principal.email.toLowerCase() !== invitation.email.toLowerCase())
      throw new AppException('PERMISSION_DENIED', 'This invitation was sent to a different email address.', {
        meta: { rule: RBAC_RULES.INVITATION_EMAIL_MISMATCH },
      });
  }

  async accept(principal: AuthPrincipal, token: string): Promise<AcceptInvitationResponse> {
    const invitation = await this.usable(token);
    this.assertEmailMatches(principal, invitation);
    const ctx = { organizationId: invitation.organizationId };
    const { org } = await this.invitations.displayInfo(invitation.organizationId, invitation.invitedById);
    if (!org || org.status === 'DELETED') throw gone();
    if (org.status === 'SUSPENDED') throw new AppException('ORGANIZATION_SUSPENDED', 'This organization is suspended.');
    const { response: ent } = await this.entitlements.resolve(invitation.organizationId, { mode: 'write' });

    const membershipId = await this.changes.run(invitation.organizationId, async ({ tx }) => {
      const now = new Date();
      // single use, race-safe: exactly one request can move this row out of PENDING
      const claimed = await this.invitations.transition(
        ctx,
        invitation.id,
        { status: 'PENDING', notExpiredAt: now },
        { status: 'ACCEPTED', acceptedAt: now, acceptedById: principal.userId },
        tx,
      );
      if (!claimed) throw gone();
      // limit.members: the claimed invitation no longer counts, the new membership does (advisory lock)
      await this.entitlements.assertMemberSeat(tx, ent.snapshot);
      const existing = await this.invitations.findMembershipOfUser(ctx, principal.userId, tx);
      if (existing && existing.status !== 'REMOVED')
        throw new AppException('CONFLICT', 'You are already a member of this organization.', {
          meta: { rule: RBAC_RULES.ALREADY_MEMBER },
        });
      let roleIds = invitation.roles.map((r) => r.role.id);
      let roleKeys = invitation.roles.map((r) => r.role.key);
      if (roleIds.length === 0) {
        // every invited role was deleted meanwhile → basic access only
        const fallback = await this.memberRoleId(tx);
        roleIds = [fallback];
        roleKeys = [SYSTEM_ROLES.MEMBER];
      }
      const id = await this.invitations.upsertMembershipWithRoles(
        ctx,
        { userId: principal.userId, invitedById: invitation.invitedById, roleIds, existingId: existing?.id ?? null },
        tx,
      );
      const actor = { type: 'USER' as const, userId: principal.userId, membershipId: id };
      await this.audit.record(tx, {
        organizationId: invitation.organizationId,
        actor,
        action: 'invitation.accepted',
        resource: { type: 'invitation', id: invitation.id },
        metadata: { email: invitation.email, membershipId: id },
      });
      await this.audit.record(tx, {
        organizationId: invitation.organizationId,
        actor,
        action: 'membership.created',
        resource: { type: 'membership', id },
        metadata: { after: { status: 'ACTIVE', roleKeys }, invitationId: invitation.id, rejoined: !!existing },
      });
      await writeOutboxEvent<MembershipCreatedEvent['type'], MembershipCreatedEvent['payload']>(tx, {
        source: 'core-api',
        type: EVENT_TYPES.MEMBERSHIP_CREATED,
        aggregateType: 'membership',
        aggregateId: id,
        organizationId: invitation.organizationId,
        actor: { type: 'user', userId: principal.userId },
        payload: { membershipId: id, userId: principal.userId, invitationId: invitation.id, roleKeys },
      });
      await writeOutboxEvent<InvitationAcceptedEvent['type'], InvitationAcceptedEvent['payload']>(tx, {
        source: 'core-api',
        type: EVENT_TYPES.INVITATION_ACCEPTED,
        aggregateType: 'invitation',
        aggregateId: invitation.id,
        organizationId: invitation.organizationId,
        actor: { type: 'user', userId: principal.userId },
        payload: { invitationId: invitation.id, membershipId: id, userId: principal.userId },
      });
      return id;
    });
    return {
      organization: {
        id: org.id,
        name: org.name,
        slug: org.slug,
        logoUrl: org.logoUrl,
        status: org.status.toLowerCase() as OrganizationStatus,
      },
      membershipId,
    };
  }

  async decline(principal: AuthPrincipal, token: string): Promise<void> {
    const invitation = await this.usable(token);
    this.assertEmailMatches(principal, invitation);
    await this.transactions.run(async (tx) => {
      const changed = await this.invitations.transition(
        { organizationId: invitation.organizationId },
        invitation.id,
        { status: 'PENDING', notExpiredAt: new Date() },
        { status: 'REVOKED', revokedAt: new Date(), revokedById: principal.userId },
        tx,
      );
      if (!changed) throw gone();
      await this.audit.record(tx, {
        organizationId: invitation.organizationId,
        actor: { type: 'USER', userId: principal.userId },
        action: 'invitation.declined',
        resource: { type: 'invitation', id: invitation.id },
        metadata: { email: invitation.email },
      });
    });
  }

  // ---- helpers ---------------------------------------------------------------------------------------

  private async memberRoleId(tx: CoreTx): Promise<string> {
    const id = await this.invitations.systemRoleId(SYSTEM_ROLES.MEMBER, tx);
    if (!id) throw new AppException('INTERNAL_ERROR', 'System roles are not seeded.');
    return id;
  }

  private async sendEmail(tx: CoreTx, invitation: InvitationRecord, token: string, inviterName: string) {
    const { org } = await this.invitations.displayInfo(invitation.organizationId, invitation.invitedById, tx);
    await enqueueEmail(
      tx,
      {
        to: invitation.email,
        template: EMAIL_TEMPLATES.ORGANIZATION_INVITATION,
        data: {
          organizationName: org?.name ?? 'an organization',
          inviterName,
          url: `${this.config.APP_URL.replace(/\/+$/, '')}/invitations/${token}`,
          expiresAt: invitation.expiresAt.toISOString(),
          ...(invitation.message ? { message: invitation.message } : {}),
        },
      },
      { aggregate: { type: 'invitation', id: invitation.id }, organizationId: invitation.organizationId },
    );
  }

  private record(tx: CoreTx, actor: RequestTenant, action: string, id: string, metadata: Record<string, unknown>) {
    return this.audit.record(tx, {
      organizationId: actor.organizationId,
      actor: { type: 'USER', userId: actor.userId, membershipId: actor.membershipId },
      action,
      resource: { type: 'invitation', id },
      metadata,
    });
  }
}
