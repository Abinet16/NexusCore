import { Module } from '@nestjs/common';

import { PermissionsService } from './application/permissions.service.js';
import { PermissionsController } from './controllers/permissions.controller.js';
import { OverridesRepository } from './infrastructure/overrides.repository.js';

/** PermissionsModule (P4-6): permission catalog + direct membership overrides. */
@Module({
  controllers: [PermissionsController],
  providers: [PermissionsService, OverridesRepository],
})
export class PermissionsModule {}
