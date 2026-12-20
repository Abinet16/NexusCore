import { Module } from '@nestjs/common';

import { ModuleInstallationsService } from './application/module-installations.service.js';
import { ModuleLifecycleRunner } from './application/module-lifecycle.runner.js';
import { ServerModuleRegistry } from './application/server-modules.registry.js';
import { ModuleInstallationsController } from './controllers/module-installations.controller.js';
import { ModuleInstallationsRepository } from './infrastructure/module-installations.repository.js';

/** ModuleInstallationsModule (P8-3): installation lifecycle, configuration and lifecycle jobs. */
@Module({
  controllers: [ModuleInstallationsController],
  providers: [
    ServerModuleRegistry,
    ModuleInstallationsRepository,
    ModuleLifecycleRunner,
    ModuleInstallationsService,
  ],
  exports: [ModuleInstallationsService, ModuleLifecycleRunner, ModuleInstallationsRepository, ServerModuleRegistry],
})
export class ModuleInstallationsModule {}
