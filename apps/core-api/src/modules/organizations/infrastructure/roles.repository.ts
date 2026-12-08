import { Injectable } from '@nestjs/common';
import type { SystemRoleKey } from '@nexuscore/contracts';

import { PrismaService } from '../../../database/prisma.service.js';
import type { CoreTx } from '../../../database/transaction-host.js';

/** System roles are hybrid rows with `organization_id IS NULL` (DATABASE §2.1) — read explicitly. */
@Injectable()
export class SystemRolesRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findIdByKey(key: SystemRoleKey, tx?: CoreTx): Promise<string | null> {
    const role = await (tx ?? this.prisma).role.findFirst({
      where: { organizationId: null, isSystem: true, key },
      select: { id: true },
    });
    return role?.id ?? null;
  }
}
