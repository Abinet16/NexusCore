/**
 * UsersService (P3-4): the caller's own profile (`/me`) and platform-admin account controls.
 *
 * Profile updates commit the user row, an audit entry and `user.updated` (billing mirrors contact data)
 * in one transaction, then refresh Better Auth's cached session user. Disabling a user commits
 * `disabled_at` + audit, then ends every session (DB + Redis, `sess:revoked` per session, `user:ver`
 * bump); the session-create hook blocks new sign-ins while disabled.
 */
import { Injectable } from '@nestjs/common';
import {
  type AdminListUsersQuery,
  type AdminUserDetail,
  type AdminUserStatus,
  type AdminUserSummary,
  EVENT_TYPES,
  type MeResponse,
  type UpdateProfileRequest,
  type UserProfile,
  type UserUpdatedEvent,
} from '@nexuscore/contracts';
import { AppException, paginated, type PaginatedResult, writeOutboxEvent } from '@nexuscore/service-kit';

import { TransactionHost } from '../../../database/transaction-host.js';
import { AuditService } from '../../audit-logs/application/audit.service.js';
import { IdentityService } from '../../auth/application/identity.service.js';
import { SessionRevocationService } from '../../auth/application/session-revocation.service.js';
import { type AuthPrincipal, toApiPlatformRole } from '../../auth/auth.types.js';
import { type AdminUserRow, type UserRow, UsersRepository } from '../infrastructure/users.repository.js';

const toProfile = (u: UserRow): UserProfile => ({ id: u.id, name: u.name, email: u.email, image: u.image });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toAdminSummary = (u: AdminUserRow): AdminUserSummary => ({
  id: u.id,
  name: u.name,
  email: u.email,
  emailVerified: u.emailVerified,
  platformRole: toApiPlatformRole(u.platformRole),
  disabledAt: u.disabledAt?.toISOString() ?? null,
  createdAt: u.createdAt.toISOString(),
});

const userNotFound = () => new AppException('NOT_FOUND', 'User not found.');

@Injectable()
export class UsersService {
  constructor(
    private readonly transactions: TransactionHost,
    private readonly users: UsersRepository,
    private readonly audit: AuditService,
    private readonly identity: IdentityService,
    private readonly revocation: SessionRevocationService,
  ) {}

  async getMe(principal: AuthPrincipal): Promise<MeResponse> {
    const user = await this.users.findById(principal.userId);
    if (!user) throw new AppException('UNAUTHENTICATED', 'Authentication is required.');
    return {
      user: toProfile(user),
      platformRole: toApiPlatformRole(user.platformRole),
      emailVerified: user.emailVerified,
      twoFactorEnabled: user.twoFactorEnabled,
    };
  }

  async updateProfile(principal: AuthPrincipal, input: UpdateProfileRequest): Promise<UserProfile> {
    const updated = await this.transactions.run(async (tx) => {
      const before = await this.users.findById(principal.userId, tx);
      if (!before) throw new AppException('UNAUTHENTICATED', 'Authentication is required.');
      const after = await this.users.updateProfile(tx, principal.userId, {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.image !== undefined ? { image: input.image } : {}),
      });
      await this.audit.record(tx, {
        organizationId: null,
        actor: { type: 'USER', userId: principal.userId },
        action: 'user.profile_updated',
        resource: { type: 'user', id: principal.userId },
        metadata: {
          before: { name: before.name, image: before.image },
          after: { name: after.name, image: after.image },
        },
      });
      await writeOutboxEvent<UserUpdatedEvent['type'], UserUpdatedEvent['payload']>(tx, {
        source: 'core-api',
        type: EVENT_TYPES.USER_UPDATED,
        aggregateType: 'user',
        aggregateId: after.id,
        organizationId: null,
        payload: { userId: after.id, email: after.email, name: after.name },
      });
      return after;
    });
    await this.identity.refreshCachedUser(updated.id, updated.name);
    return toProfile(updated);
  }

  /** GET /admin/users [page] (platform support/admin). */
  async adminList(q: AdminListUsersQuery): Promise<PaginatedResult<AdminUserSummary>> {
    const { rows, total } = await this.users.adminList(q);
    return paginated(rows.map(toAdminSummary), {
      type: 'page',
      page: q.page,
      pageSize: q.pageSize,
      totalItems: total,
      totalPages: Math.ceil(total / q.pageSize),
    });
  }

  /** GET /admin/users/:userId (platform support/admin). */
  async adminDetail(userId: string): Promise<AdminUserDetail> {
    const row = UUID.test(userId) ? await this.users.adminFind(userId) : null;
    if (!row) throw userNotFound();
    return {
      ...toAdminSummary(row),
      memberships: row.memberships.map((m) => ({
        organizationId: m.organization.id,
        organizationName: m.organization.name,
        organizationSlug: m.organization.slug,
        status: m.status.toLowerCase() as AdminUserDetail['memberships'][number]['status'],
      })),
    };
  }

  /** POST /admin/users/:userId/disable (PLATFORM_ADMIN). */
  async disable(actor: AuthPrincipal, userId: string): Promise<AdminUserStatus> {
    if (userId === actor.userId)
      throw new AppException('BUSINESS_RULE_VIOLATION', 'You cannot disable your own account.', {
        meta: { rule: 'self_disable' },
      });
    const sessions = await this.users.countLiveSessions(userId);
    const user = await this.transactions.run(async (tx) => {
      const existing = await this.users.findById(userId, tx);
      if (!existing) throw userNotFound();
      if (existing.disabledAt) return existing;
      const row = await this.users.setDisabledAt(tx, userId, new Date());
      await this.audit.record(tx, {
        organizationId: null,
        actor: { type: 'PLATFORM_ADMIN', userId: actor.userId },
        action: 'platform.user_disabled',
        resource: { type: 'user', id: userId },
        metadata: { revokedSessions: sessions },
      });
      return row;
    });
    await this.identity.revokeAllSessions(userId);
    return {
      id: user.id,
      email: user.email,
      disabledAt: user.disabledAt?.toISOString() ?? null,
      revokedSessions: sessions,
    };
  }

  /** POST /admin/users/:userId/enable (PLATFORM_ADMIN). */
  async enable(actor: AuthPrincipal, userId: string): Promise<AdminUserStatus> {
    const user = await this.transactions.run(async (tx) => {
      const existing = await this.users.findById(userId, tx);
      if (!existing) throw userNotFound();
      if (!existing.disabledAt) return existing;
      const row = await this.users.setDisabledAt(tx, userId, null);
      await this.audit.record(tx, {
        organizationId: null,
        actor: { type: 'PLATFORM_ADMIN', userId: actor.userId },
        action: 'platform.user_enabled',
        resource: { type: 'user', id: userId },
      });
      return row;
    });
    await this.revocation.bumpUserVersion(userId);
    return { id: user.id, email: user.email, disabledAt: null };
  }
}
