import { Module } from '@nestjs/common';

import { ModuleInstallationsService } from './application/module-installations.service.js';
import { ModuleLifecycleRunner } from './application/module-lifecycle.runner.js';
import { SERVER_MODULES, ServerModuleRegistry } from './application/server-modules.registry.js';
import { ModuleInstallationsController } from './controllers/module-installations.controller.js';
import { ModuleInstallationsRepository } from './infrastructure/module-installations.repository.js';

/** ModuleInstallationsModule (P8-3): installation lifecycle, configuration and lifecycle jobs. */
@Module({
  controllers: [ModuleInstallationsController],
  providers: [
    { provide: SERVER_MODULES, useValue: [] }, // compiled-in server parts (none until Phase 10; tests override)
    ServerModuleRegistry,
    ModuleInstallationsRepository,
    ModuleLifecycleRunner,
    ModuleInstallationsService,
  ],
  exports: [ModuleInstallationsService, ModuleLifecycleRunner],
})
export class ModuleInstallationsModule {}
