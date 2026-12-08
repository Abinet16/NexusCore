import { Module } from '@nestjs/common';

import { RolesService } from './application/roles.service.js';
import { MemberRolesController, RolesController } from './controllers/roles.controller.js';
import { RolesRepository } from './infrastructure/roles.repository.js';

/** RolesModule (P4-6): custom roles CRUD + (scoped) role assignments with anti-escalation rules. */
@Module({
  controllers: [RolesController, MemberRolesController],
  providers: [RolesService, RolesRepository],
})
export class RolesModule {}
