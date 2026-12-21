import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { type ModuleContext, CurrentModuleContext } from '@nexuscore/plugin-sdk/server';
import { type PaginatedResult, RequirePermissions } from '@nexuscore/service-kit';

import { PM_PERMISSIONS, PM_RESOURCE_PROJECT } from '../../shared/constants.js';
import type { ProjectSummary, ProjectView, TaskStatusesView } from '../../shared/types.js';
import { ProjectsService } from '../application/projects.service.js';
import { CreateProjectDto, ListProjectsQueryDto, UpdateProjectDto } from '../dto/index.js';
import { ResourceUuidPipe } from './uuid.pipe.js';

const onProject = { resource: { type: PM_RESOURCE_PROJECT, idParam: 'projectId' } } as const;

/** `/api/v1/orgs/:orgId/m/project-management/projects/**` — mounted by the module host (RouterModule). */
@Controller()
export class ProjectsController {
  constructor(@Inject(ProjectsService) private readonly projects: ProjectsService) {}

  @Get('summary')
  @RequirePermissions(PM_PERMISSIONS.PROJECTS_READ)
  summary(@CurrentModuleContext() ctx: ModuleContext): Promise<ProjectSummary> {
    return this.projects.summary(ctx);
  }

  @Get('statuses')
  @RequirePermissions(PM_PERMISSIONS.TASKS_READ)
  statuses(@CurrentModuleContext() ctx: ModuleContext): Promise<TaskStatusesView> {
    return this.projects.statuses(ctx);
  }

  @Get('projects')
  @RequirePermissions(PM_PERMISSIONS.PROJECTS_READ)
  list(
    @CurrentModuleContext() ctx: ModuleContext,
    @Query() query: ListProjectsQueryDto,
  ): Promise<PaginatedResult<ProjectView>> {
    return this.projects.list(ctx, query);
  }

  @Post('projects')
  @HttpCode(201)
  @RequirePermissions(PM_PERMISSIONS.PROJECTS_CREATE)
  create(@CurrentModuleContext() ctx: ModuleContext, @Body() body: CreateProjectDto): Promise<ProjectView> {
    return this.projects.create(ctx, body);
  }

  @Get('projects/:projectId')
  @RequirePermissions(PM_PERMISSIONS.PROJECTS_READ, onProject)
  get(
    @CurrentModuleContext() ctx: ModuleContext,
    @Param('projectId', ResourceUuidPipe) projectId: string,
  ): Promise<ProjectView> {
    return this.projects.get(ctx, projectId);
  }

  @Patch('projects/:projectId')
  @RequirePermissions(PM_PERMISSIONS.PROJECTS_UPDATE, onProject)
  update(
    @CurrentModuleContext() ctx: ModuleContext,
    @Param('projectId', ResourceUuidPipe) projectId: string,
    @Body() body: UpdateProjectDto,
  ): Promise<ProjectView> {
    return this.projects.update(ctx, projectId, body);
  }

  @Post('projects/:projectId/archive')
  @HttpCode(200)
  @RequirePermissions(PM_PERMISSIONS.PROJECTS_UPDATE, onProject)
  archive(
    @CurrentModuleContext() ctx: ModuleContext,
    @Param('projectId', ResourceUuidPipe) projectId: string,
  ): Promise<ProjectView> {
    return this.projects.archive(ctx, projectId);
  }

  @Post('projects/:projectId/restore')
  @HttpCode(200)
  @RequirePermissions(PM_PERMISSIONS.PROJECTS_UPDATE, onProject)
  restore(
    @CurrentModuleContext() ctx: ModuleContext,
    @Param('projectId', ResourceUuidPipe) projectId: string,
  ): Promise<ProjectView> {
    return this.projects.restore(ctx, projectId);
  }

  @Delete('projects/:projectId')
  @HttpCode(204)
  @RequirePermissions(PM_PERMISSIONS.PROJECTS_DELETE, onProject)
  async remove(
    @CurrentModuleContext() ctx: ModuleContext,
    @Param('projectId', ResourceUuidPipe) projectId: string,
  ): Promise<void> {
    await this.projects.remove(ctx, projectId);
  }
}
