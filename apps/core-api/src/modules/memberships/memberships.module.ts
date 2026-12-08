import { Module } from '@nestjs/common';

import { MembershipsService } from './application/memberships.service.js';
import { MembershipsController } from './controllers/memberships.controller.js';
import { MembersRepository } from './infrastructure/members.repository.js';

/** MembershipsModule (P4-4): members list/detail/suspend/reactivate/remove/leave + effective-permissions. */
@Module({
  controllers: [MembershipsController],
  providers: [MembershipsService, MembersRepository],
  exports: [MembersRepository],
})
export class MembershipsModule {}
