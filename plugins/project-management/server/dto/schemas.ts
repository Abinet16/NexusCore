import { z } from 'zod';

const name = z.string().trim().min(1).max(120);
const description = z.string().trim().max(2000);
const uuid = z.string().uuid();

export const listProjectsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  q: z.string().trim().min(1).max(120).optional(),
});
export type ListProjectsQuery = z.infer<typeof listProjectsQuerySchema>;

export const createProjectSchema = z.object({ name, description: description.optional() }).strict();
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export const updateProjectSchema = z
  .object({ name: name.optional(), description: description.nullable().optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

export const listTasksQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
  status: z.string().trim().min(1).max(40).optional(),
  assigneeUserId: uuid.optional(),
});
export type ListTasksQuery = z.infer<typeof listTasksQuerySchema>;

const title = z.string().trim().min(1).max(200);
const taskDescription = z.string().trim().max(4000);

export const createTaskSchema = z
  .object({
    title,
    description: taskDescription.optional(),
    status: z.string().trim().min(1).max(40).optional(),
    assigneeUserId: uuid.nullable().optional(),
    dueAt: z.iso.datetime().nullable().optional(),
  })
  .strict();
export type CreateTaskInput = z.infer<typeof createTaskSchema>;

export const updateTaskSchema = z
  .object({
    title: title.optional(),
    description: taskDescription.nullable().optional(),
    status: z.string().trim().min(1).max(40).optional(),
    assigneeUserId: uuid.nullable().optional(),
    dueAt: z.iso.datetime().nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
