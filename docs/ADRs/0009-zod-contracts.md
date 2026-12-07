# ADR-0009: `@nexuscore/contracts` (Zod + TypeScript) as the single source of truth

- Status: Accepted (user approval 2026-12-07) · Date: 2026-12-05

## Decision
All API request/response shapes, enums, permission keys, feature keys, error codes, subscription transitions, payment provider and module manifest types are defined once in `packages/contracts` (types/constants in Phase 1, Zod schemas added in Phase 2). Backend DTOs derive from the Zod schemas via `nestjs-zod` (OpenAPI generated from them); the frontend uses the same schemas for forms and response typing. The package depends only on `zod`.

## Consequences
+ No drift between web, api, worker and plugins; compile-time breakage on contract changes.
− Contract changes are shared-file changes requiring Architect approval.
