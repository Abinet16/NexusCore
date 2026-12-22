import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../database/prisma.service.js';

/** Reads the live 2FA state of an account (the session cache can be stale across sessions). */
@Injectable()
export class TwoFactorRepository {
  constructor(private readonly prisma: PrismaService) {}

  async isEnabled(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { twoFactorEnabled: true } });
    return user?.twoFactorEnabled === true;
  }
}
