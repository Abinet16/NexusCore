import { createZodDto } from '@nexuscore/service-kit';

import {
  createProjectSchema,
  createTaskSchema,
  listProjectsQuerySchema,
  listTasksQuerySchema,
  updateProjectSchema,
  updateTaskSchema,
} from './schemas.js';

export class ListProjectsQueryDto extends createZodDto(listProjectsQuerySchema) {}
export class CreateProjectDto extends createZodDto(createProjectSchema) {}
export class UpdateProjectDto extends createZodDto(updateProjectSchema) {}
export class ListTasksQueryDto extends createZodDto(listTasksQuerySchema) {}
export class CreateTaskDto extends createZodDto(createTaskSchema) {}
export class UpdateTaskDto extends createZodDto(updateTaskSchema) {}
