# ADR-0008: PostgreSQL + Prisma, UUIDv7 keys, BigInt minor-unit money

- Status: Accepted · Date: 2026-12-05 · Schema/Prisma-project split per service: [ADR-0013](./0013-database-schema-per-service.md); Prisma **6** confirmed by user (2026-12-07)

## Decision
- PostgreSQL 16 as the single system of record; Prisma ORM and migrations; constraints Prisma cannot express added as raw SQL in migrations (DATABASE §9).
- Primary keys: native `uuid`, default `uuid(7)` (time-ordered), including Better Auth tables (Better Auth `generateId: false`).
- Money: `BigInt` integer minor units + `CHAR(3)` ISO-4217 currency; API exposes `amountMinor` as a JSON number guarded by `Number.isSafeInteger`; tax as basis points.
- Tenant column `organization_id` denormalised onto child tables.

## Consequences
+ No floating-point money errors; index-friendly keys; consistent ids across tables.
− BigInt needs a serializer (central interceptor); partial indexes/CHECKs live outside the Prisma DSL and must be maintained in migrations.
