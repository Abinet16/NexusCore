import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { type ModuleContext, CurrentModuleContext } from '@nexuscore/plugin-sdk/server';
import { type PaginatedResult, RequirePermissions } from '@nexuscore/service-kit';

import { PM_PERMISSIONS, PM_RESOURCE_PROJECT } from '../../shared/constants.js';
import type { TaskView } from '../../shared/types.js';
import { TasksService } from '../application/tasks.service.js';
import { CreateTaskDto, ListTasksQueryDto, UpdateTaskDto } from '../dto/index.js';
import { ResourceUuidPipe } from './uuid.pipe.js';

const onProject = { resource: { type: PM_RESOURCE_PROJECT, idParam: 'projectId' } } as const;

/** `/api/v1/orgs/:orgId/m/project-management/projects/:projectId/tasks/**`. */
@Controller('projects/:projectId/tasks')
export class TasksController {
  constructor(@Inject(TasksService) private readonly tasks: TasksService) {}

  @Get()
  @RequirePermissions(PM_PERMISSIONS.TASKS_READ, onProject)
  list(
    @CurrentModuleContext() ctx: ModuleContext,
    @Param('projectId', ResourceUuidPipe) projectId: string,
    @Query() query: ListTasksQueryDto,
  ): Promise<PaginatedResult<TaskView>> {
    return this.tasks.list(ctx, projectId, query);
  }

  @Post()
  @HttpCode(201)
  @RequirePermissions(PM_PERMISSIONS.TASKS_MANAGE, onProject)
  create(
    @CurrentModuleContext() ctx: ModuleContext,
    @Param('projectId', ResourceUuidPipe) projectId: string,
    @Body() body: CreateTaskDto,
  ): Promise<TaskView> {
    return this.tasks.create(ctx, projectId, body);
  }

  @Patch(':taskId')
  @RequirePermissions(PM_PERMISSIONS.TASKS_MANAGE, onProject)
  update(
    @CurrentModuleContext() ctx: ModuleContext,
    @Param('projectId', ResourceUuidPipe) projectId: string,
    @Param('taskId', ResourceUuidPipe) taskId: string,
    @Body() body: UpdateTaskDto,
  ): Promise<TaskView> {
    return this.tasks.update(ctx, projectId, taskId, body);
  }

  @Delete(':taskId')
  @HttpCode(204)
  @RequirePermissions(PM_PERMISSIONS.TASKS_MANAGE, onProject)
  async remove(
    @CurrentModuleContext() ctx: ModuleContext,
    @Param('projectId', ResourceUuidPipe) projectId: string,
    @Param('taskId', ResourceUuidPipe) taskId: string,
  ): Promise<void> {
    await this.tasks.remove(ctx, projectId, taskId);
  }
}
