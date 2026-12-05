# SHARED ENGINEERING RULES — NEXUSCORE

These rules apply to every development agent.

## Architecture

Follow the approved architecture and technical decisions.

Never independently change:
- Prisma database structure.
- Shared interfaces.
- API contracts.
- Tenant isolation strategy.
- Permission resolution rules.
- Subscription lifecycle.
- Plugin contracts.

Request approval from the Architect and Orchestrator before introducing breaking changes.

## Multi-Tenancy

Organization is the primary tenant boundary.

Every tenant-owned resource must be scoped to the active organization.

Never rely on frontend filtering for tenant isolation.

Never trust an organization ID supplied by the client without verifying membership and authorization.

## Code Quality

- Use TypeScript strict mode.
- Avoid unnecessary `any`.
- Use meaningful names.
- Follow modular architecture.
- Validate all external input.
- Use proper exception handling.
- Keep business logic out of controllers.
- Avoid duplicate business logic.
- Do not hardcode secrets.
- Do not introduce unnecessary dependencies.

## Database

- Use Prisma migrations.
- Preserve relational integrity.
- Add appropriate indexes.
- Use transactions for critical operations.
- Avoid destructive schema changes without approval.
- Test tenant-scoped queries.

## API

- Follow shared API contracts.
- Validate DTOs.
- Implement authorization.
- Use consistent error responses.
- Document endpoints.
- Implement pagination where necessary.

## Testing

Every feature must have relevant tests.

Do not claim tests passed unless they were actually executed.

Never delete failing tests simply to pass a build.

## File Ownership

Respect assigned module ownership.

Coordinate before editing shared files, especially:

- schema.prisma.
- shared contracts.
- root package.json.
- environment configuration.
- authorization utilities.
- API response definitions.

## Completion Report

For every completed task, report:

1. Objective.
2. Implementation summary.
3. Files created.
4. Files modified.
5. Database changes.
6. API changes.
7. Dependencies added.
8. Tests executed and actual results.
9. Known limitations.
10. Remaining work.

## Final Principle

Build reusable, secure, maintainable production software.

Do not substitute visual appearance or placeholder code for actual functionality.