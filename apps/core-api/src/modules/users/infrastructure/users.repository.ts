import { Injectable } from '@nestjs/common';
import type { PlatformRole } from '@nexuscore/db-core';

import { PrismaService } from '../../../database/prisma.service.js';
import type { CoreTx } from '../../../database/transaction-host.js';

export interface UserRow {
  id: string;
  name: string;
  email: string;
  image: string | null;
  emailVerified: boolean;
  platformRole: PlatformRole;
  disabledAt: Date | null;
}

const USER_SELECT = {
  id: true,
  name: true,
  email: true,
  image: true,
  emailVerified: true,
  platformRole: true,
  disabledAt: true,
} as const;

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
}
