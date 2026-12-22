import { Injectable } from '@nestjs/common';
import type { MembershipStatus, OrganizationStatus } from '@nexuscore/db-core';

import { PrismaService } from '../../../database/prisma.service.js';
import { createTenantClient } from '../../../database/tenant-client.js';
import type { CoreTx } from '../../../database/transaction-host.js';

export const ORGANIZATION_SELECT = {
  id: true,
  name: true,
  slug: true,
  logoUrl: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface OrganizationRow {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  status: OrganizationStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface TenantAccessRow {
  id: string;
  status: OrganizationStatus;
  authzVersion: number;
  entitlementsVersion: number;
  /** Organization setting `security.require_2fa` (P11-4). */
  requireTwoFactor: boolean;
  membership: { id: string; status: MembershipStatus } | null;
}

/**
 * `organizations` is the tenant anchor itself (no `organization_id` column): every method addresses one
 * organization by its id, which the caller obtained from the verified tenant context or just created.
 */
@Injectable()
export class OrganizationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    tx: CoreTx,
    data: { name: string; slug: string; createdById: string },
  ): Promise<OrganizationRow & { authzVersion: number }> {
    return tx.organization.create({ data, select: { ...ORGANIZATION_SELECT, authzVersion: true } });
  }

  async findById(organizationId: string, tx?: CoreTx): Promise<OrganizationRow | null> {
    return (tx ?? this.prisma).organization.findUnique({ where: { id: organizationId }, select: ORGANIZATION_SELECT });
  }

  async update(
    tx: CoreTx,
    organizationId: string,
    data: { name?: string; slug?: string; logoUrl?: string | null },
  ): Promise<OrganizationRow> {
    return tx.organization.update({ where: { id: organizationId }, data, select: ORGANIZATION_SELECT });
  }

  /** Org status/versions + the caller's membership in one round trip (TenantContextGuard, per request). */
  async findTenantAccess(organizationId: string, userId: string): Promise<TenantAccessRow | null> {
    // Runs in the organization's RLS context: the nested `memberships` read is a tenant-owned table.
    const row = await createTenantClient(this.prisma, organizationId).organization.findUnique({
      where: { id: organizationId },
      select: {
        id: true,
        status: true,
        authzVersion: true,
        entitlementsVersion: true,
        memberships: { where: { userId }, select: { id: true, status: true }, take: 1 },
        settings: { where: { key: 'security.require_2fa' }, select: { value: true }, take: 1 },
      },
    });
    if (!row) return null;
    const { memberships, settings, ...org } = row;
    return { ...org, requireTwoFactor: settings[0]?.value === true, membership: memberships[0] ?? null };
  }
}
