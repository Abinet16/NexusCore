import { Module } from '@nestjs/common';

import { UsersService } from './application/users.service.js';
import { AdminUsersController } from './controllers/admin-users.controller.js';
import { MeController } from './controllers/me.controller.js';
import { UsersRepository } from './infrastructure/users.repository.js';

/** UsersModule (P3-4): /me, profile update, platform role field, platform-admin disable/enable. */
@Module({
  controllers: [MeController, AdminUsersController],
  providers: [UsersService, UsersRepository],
})
export class UsersModule {}
