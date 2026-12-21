import { Module } from '@nestjs/common';

import { ProjectsService } from './application/projects.service.js';
import { TasksService } from './application/tasks.service.js';
import { ProjectsController } from './controllers/projects.controller.js';
import { TasksController } from './controllers/tasks.controller.js';
import { ProjectManagementRepository } from './infrastructure/pm.repository.js';

/** Nest module of the Project Management module. SDK tokens (PLUGIN_*) come from core's global ModuleHostModule. */
@Module({
  controllers: [ProjectsController, TasksController],
  providers: [ProjectManagementRepository, ProjectsService, TasksService],
})
export class ProjectManagementModule {}
