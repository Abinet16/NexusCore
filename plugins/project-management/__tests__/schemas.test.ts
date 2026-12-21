import {
  createProjectSchema,
  createTaskSchema,
  listProjectsQuerySchema,
  updateProjectSchema,
  updateTaskSchema,
} from '../server/dto/schemas';

const uuid = '0192f3c4-5b6a-7c8d-9e0f-1a2b3c4d5e6f';

describe('DTO schemas', () => {
  it('createProject: trims, requires a name, rejects unknown keys (no client-supplied organizationId)', () => {
    expect(createProjectSchema.parse({ name: '  Apollo ' })).toEqual({ name: 'Apollo' });
    expect(createProjectSchema.safeParse({ name: '' }).success).toBe(false);
    expect(createProjectSchema.safeParse({ name: 'a', organizationId: uuid }).success).toBe(false);
  });
  it('updateProject / updateTask: at least one field, strict', () => {
    expect(updateProjectSchema.safeParse({}).success).toBe(false);
    expect(updateProjectSchema.safeParse({ status: 'ARCHIVED' }).success).toBe(false);
    expect(updateTaskSchema.safeParse({}).success).toBe(false);
    expect(updateTaskSchema.safeParse({ assigneeUserId: null }).success).toBe(true);
  });
  it('createTask: assignee must be a uuid, dueAt an ISO datetime', () => {
    expect(
      createTaskSchema.safeParse({ title: 't', assigneeUserId: uuid, dueAt: '2027-01-01T00:00:00Z' }).success,
    ).toBe(true);
    expect(createTaskSchema.safeParse({ title: 't', assigneeUserId: 'bob' }).success).toBe(false);
    expect(createTaskSchema.safeParse({ title: 't', dueAt: 'tomorrow' }).success).toBe(false);
  });
  it('list query: coerces and bounds paging', () => {
    expect(listProjectsQuerySchema.parse({ page: '2', pageSize: '50' })).toMatchObject({ page: 2, pageSize: 50 });
    expect(listProjectsQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false);
  });
});
