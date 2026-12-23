import { Prisma } from '@nexuscore/db-core';

/** Table prefix convention of a module's own tables (PLUGIN-ARCHITECTURE §9): initials of the key parts ("project-management" → "pm_"). */
export const tablePrefixOf = (moduleKey: string): string => {
  const parts = moduleKey.split('-');
  return `${parts.length > 1 ? parts.map((p) => p[0]).join('') : moduleKey.slice(0, 2)}_`;
};

/**
 * Wraps a tenant-scoped Prisma client so module code can only reach models mapped to tables with the module's prefix;
 * raw SQL, transactions and every core model throw.
 */
export function restrictToModuleModels<T extends object>(client: T, moduleKey: string): T {
  const prefix = tablePrefixOf(moduleKey);
  const allowed = new Set(
    Prisma.dmmf.datamodel.models
      .filter((m) => (m.dbName ?? '').startsWith(prefix))
      .map((m) => m.name.charAt(0).toLowerCase() + m.name.slice(1)),
  );
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && !allowed.has(prop))
        throw new Error(
          `PLUGIN_DB: "${prop}" is not available to module "${moduleKey}" (only models of tables prefixed "${prefix}")`,
        );
      return Reflect.get(target, prop, receiver);
    },
  });
}
