/**
 * MembershipsService (P4-4): list / detail / suspend / reactivate / remove / leave.
 *
 * Every status change runs in an AuthzChangeService unit of work (authz_version++ first → org row lock,
 * audit with before/after, outbox, post-commit `authz:ver`), so the affected member loses (or regains)
 * access on the very next request in core (TenantContextGuard re-reads the membership) and in billing
 * (principal cache keyed on `authz:ver`). Rules (AUTHORIZATION §6): no self-suspension/removal (leave
 * instead), only owners act on owner memberships, and at least one ACTIVE owner must remain.
 */
import { Injectable } from '@nestjs/common';
import {
  EVENT_TYPES,
  type EffectivePermissions,
  type ListMembersQuery,
  type Member,
  type MemberDetail,
  type MembershipRemovedEvent,
  type SuspendMemberRequest,
} from '@nexuscore/contracts';
import { AppException, paginated, type PaginatedResult, writeOutboxEvent } from '@nexuscore/service-kit';

import type { CoreTx } from '../../../database/transaction-host.js';
import { AuditService } from '../../audit-logs/application/audit.service.js';
import type { RequestTenant } from '../../auth/auth.types.js';
import { AccessPolicy, type Actor } from '../../authorization/application/access-policy.service.js';
import { AuthorizationService } from '../../authorization/application/authorization.service.js';
import { AuthzChangeService } from '../../authorization/application/authz-change.service.js';
import { EntitlementsClient } from '../../entitlements/application/entitlements.client.js';
import { rbacErrors } from '../../authorization/domain/rbac-errors.js';
import { type MemberRecord, toMember, toMemberDetail } from '../domain/member.mapper.js';
import { MembersRepository } from '../infrastructure/members.repository.js';

const transition = (from: string, to: string) =>
  new AppException('INVALID_STATE_TRANSITION', `Member is ${from.toLowerCase()}.`, {
    meta: { from: from.toLowerCase(), to },
  });

const snapshot = (m: MemberRecord) => ({
  status: m.status,
  roles: m.roles.map((r) => ({ roleKey: r.role.key, scope: `${r.scopeType}:${r.scopeId}` })),
});

@Injectable()
export class MembershipsService {
  constructor(
    private readonly members: MembersRepository,
    private readonly policy: AccessPolicy,
    private readonly authz: AuthorizationService,
    private readonly changes: AuthzChangeService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsClient,
  ) {}

  async list(tenant: RequestTenant, query: ListMembersQuery): Promise<PaginatedResult<Member>> {
    const { rows, total } = await this.members.list(tenant, query);
    return paginated(rows.map(toMember), {
      type: 'page',
      page: query.page,
      pageSize: query.pageSize,
      totalItems: total,
      totalPages: Math.ceil(total / query.pageSize),
    });
  }

  async detail(tenant: RequestTenant, membershipId: string): Promise<MemberDetail> {
    const row = await this.members.findDetail(tenant, membershipId);
    if (!row) throw rbacErrors.memberNotFound();
    return toMemberDetail(row);
  }

  async effectivePermissions(tenant: RequestTenant, membershipId: string): Promise<EffectivePermissions> {
    const row = await this.members.findMember(tenant, membershipId);
    if (!row) throw rbacErrors.memberNotFound();
    return this.authz.explain(tenant, membershipId);
  }

  /** Common guard rails for acting on another member: exists, not self, owner targets need an owner actor. */
  private async target(actor: Actor, membershipId: string, tx: CoreTx) {
    const target = await this.policy.targetMembership(actor, membershipId, tx);
    this.policy.assertNotSelf(actor, membershipId);
    if (target.isOwner) await this.policy.assertActorIsOwner(actor, tx);
    const before = await this.members.findMember(actor, membershipId, tx);
    if (!before) throw rbacErrors.memberNotFound();
    return before;
  }

  async suspend(actor: RequestTenant, membershipId: string, input: SuspendMemberRequest): Promise<Member> {
    return this.changes.run(actor.organizationId, async ({ tx }) => {
      const before = await this.target(actor, membershipId, tx);
      if (before.status !== 'ACTIVE') throw transition(before.status, 'suspended');
      const after = await this.members.updateStatus(
        actor,
        membershipId,
        { status: 'SUSPENDED', suspendedAt: new Date() },
        tx,
      );
      await this.policy.assertOwnerRemains(actor, tx);
      await this.record(tx, actor, 'membership.suspended', membershipId, {
        before: snapshot(before),
        after: snapshot(after),
        ...(input.reason ? { reason: input.reason } : {}),
      });
      return toMember(after);
    });
  }

  async reactivate(actor: RequestTenant, membershipId: string): Promise<Member> {
    // limit.members (BILLING §6.1): a reactivated member takes a seat again (current snapshot, fail closed)
    const { response: ent } = await this.entitlements.resolve(actor.organizationId, {
      mode: 'write',
      mirrorVersion: actor.entitlementsVersion,
    });
    return this.changes.run(actor.organizationId, async ({ tx }) => {
      const before = await this.target(actor, membershipId, tx);
      if (before.status !== 'SUSPENDED') throw transition(before.status, 'active');
      await this.entitlements.assertMemberSeat(tx, ent.snapshot);
      const after = await this.members.updateStatus(actor, membershipId, { status: 'ACTIVE', suspendedAt: null }, tx);
      await this.record(tx, actor, 'membership.reactivated', membershipId, {
        before: snapshot(before),
        after: snapshot(after),
      });
      return toMember(after);
    });
  }

  async remove(actor: RequestTenant, membershipId: string): Promise<void> {
    await this.changes.run(actor.organizationId, async ({ tx }) => {
      const before = await this.target(actor, membershipId, tx);
      await this.removeMembership(tx, actor, before, 'removed');
    });
  }

  /** The caller leaves the organization (allowed for everyone except the last ACTIVE owner). */
  async leave(actor: RequestTenant): Promise<void> {
    await this.changes.run(actor.organizationId, async ({ tx }) => {
      const before = await this.members.findMember(actor, actor.membershipId, tx);
      if (!before || before.status !== 'ACTIVE') throw rbacErrors.memberNotFound();
      await this.removeMembership(tx, actor, before, 'left');
    });
  }

  private async removeMembership(tx: CoreTx, actor: RequestTenant, before: MemberRecord, reason: 'removed' | 'left') {
    await this.members.deleteAccessRows(actor, before.id, tx);
    await this.members.updateStatus(
      actor,
      before.id,
      { status: 'REMOVED', removedAt: new Date(), removedById: actor.userId, suspendedAt: null },
      tx,
    );
    await this.policy.assertOwnerRemains(actor, tx);
    await this.record(tx, actor, reason === 'left' ? 'membership.left' : 'membership.removed', before.id, {
      before: snapshot(before),
      after: { status: 'REMOVED', roles: [] },
      userId: before.user.id,
    });
    await writeOutboxEvent<MembershipRemovedEvent['type'], MembershipRemovedEvent['payload']>(tx, {
      source: 'core-api',
      type: EVENT_TYPES.MEMBERSHIP_REMOVED,
      aggregateType: 'membership',
      aggregateId: before.id,
      organizationId: actor.organizationId,
      actor: { type: 'user', userId: actor.userId },
      payload: { membershipId: before.id, userId: before.user.id, reason },
    });
  }

  private record(tx: CoreTx, actor: RequestTenant, action: string, membershipId: string, metadata: object) {
    return this.audit.record(tx, {
      organizationId: actor.organizationId,
      actor: { type: 'USER', userId: actor.userId, membershipId: actor.membershipId },
      action,
      resource: { type: 'membership', id: membershipId },
      metadata: metadata as Record<string, unknown>,
    });
  }
}
