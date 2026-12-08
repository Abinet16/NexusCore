/**
 * Tenant-owned models of the `billing` schema (docs/DATABASE.md §2.1, docs/MULTI-TENANCY.md §4.1):
 * every model with a required scalar `organizationId`, derived from the generated DMMF so a new tenant
 * table is covered automatically. Consumed by `createTenantScopedClient` (@nexuscore/service-kit),
 * which the owning service wraps as `createTenantClient(db, organizationId)`. Global and hybrid models
 * (nullable `organization_id`) are not listed; their repositories filter explicitly.
 */
import { Prisma } from './generated/client/index.js';

export interface TenantModelMetadata {
  readonly model: string;
  readonly relationFields: readonly string[];
}

function buildTenantModels(): Readonly<Record<string, TenantModelMetadata>> {
  const map: Record<string, TenantModelMetadata> = {};
  for (const model of Prisma.dmmf.datamodel.models) {
    const column = model.fields.find((f) => f.name === 'organizationId' && f.kind === 'scalar');
    if (!column?.isRequired) continue;
    map[model.name.charAt(0).toLowerCase() + model.name.slice(1)] = {
      model: model.name,
      relationFields: model.fields.filter((f) => f.kind === 'object').map((f) => f.name),
    };
  }
  return Object.freeze(map);
}

/** Keyed by Prisma delegate name (e.g. `membershipRole`). */
export const TENANT_MODELS = buildTenantModels();
