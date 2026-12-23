import { Module } from '@nestjs/common';

import { SettingsService } from './application/settings.service.js';
import {
  AdminSettingsController,
  MeSettingsController,
  OrgSettingsController,
} from './controllers/settings.controller.js';
import { SettingsRepository } from './infrastructure/settings.repository.js';

/** SettingsModule (P7-2): code-defined registry (@nexuscore/contracts) + org/user/platform settings APIs. */
@Module({
  controllers: [OrgSettingsController, MeSettingsController, AdminSettingsController],
  providers: [SettingsService, SettingsRepository],
})
export class SettingsModule {}
