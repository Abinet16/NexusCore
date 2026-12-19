import { Module } from '@nestjs/common';
import { BUNDLED_MODULE_MANIFESTS } from '@nexuscore/contracts';

import { MODULE_MANIFESTS, ModulesRegistryService } from './application/modules-registry.service.js';
import { AdminModulesController, OrgModulesCatalogController } from './controllers/modules-registry.controller.js';
import { ModulesRegistryRepository } from './infrastructure/modules-registry.repository.js';

/** ModulesRegistryModule (P8-2): bundled-manifest registry sync + catalog/admin read APIs. */
@Module({
  controllers: [OrgModulesCatalogController, AdminModulesController],
  providers: [{ provide: MODULE_MANIFESTS, useValue: BUNDLED_MODULE_MANIFESTS }, ModulesRegistryService, ModulesRegistryRepository],
  exports: [ModulesRegistryService],
})
export class ModulesRegistryModule {}
