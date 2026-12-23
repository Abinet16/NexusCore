/**
 * Modules: marketplace catalog, installations and configuration (API-CONTRACTS §6.15).
 * The catalog / installation view shapes are served by core-api but not (yet) exported by
 * `@nexuscore/contracts`, so they are declared here to mirror the API exactly.
 */
import type { JsonSchemaObject, ModuleInstallationStatus } from '@nexuscore/contracts';
import { useQuery } from '@tanstack/react-query';

import { type ApiClient, apiClient } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { useTenantMutation } from '../workspace/use-tenant-mutation';

export type BlockedReason =
  | { code: 'FEATURE_MISSING'; feature: string }
  | { code: 'DEPENDENCY_NOT_ACTIVE'; module: string; range: string }
  | { code: 'ENTITLEMENTS_UNAVAILABLE' }
  | { code: 'ALREADY_INSTALLED' };

/** `GET /orgs/:orgId/modules/catalog` item. */
export interface CatalogModule {
  key: string;
  name: string;
  description: string;
  category: string | null;
  icon: string | null;
  author: string | null;
  version: string;
  requiredFeatures: string[];
  /** `unknown`: billing unreachable and nothing cached. */
  entitlementStatus: 'entitled' | 'missing' | 'unknown';
  features: { key: string; enabled: boolean | null }[];
  installation: { status: string; version: string } | null;
  installable: boolean;
  blockedReasons: BlockedReason[];
}

/** `GET /orgs/:orgId/modules` item. */
export interface ModuleInstallation {
  moduleKey: string;
  name: string;
  version: string;
  status: ModuleInstallationStatus;
  installedById: string | null;
  installedAt: string | null;
  activatedAt: string | null;
  deactivatedAt: string | null;
  uninstalledAt: string | null;
  failureReason: string | null;
}

export interface ModuleConfiguration {
  values: Record<string, unknown>;
  schema: JsonSchemaObject | null;
}

export interface ModuleInstallationDetail extends ModuleInstallation {
  requiredFeatures: string[];
  dependencies: { id: string; version: string }[];
  permissions: string[];
  configuration: ModuleConfiguration;
}

const modules = (orgId: string) => `/orgs/${encodeURIComponent(orgId)}/modules`;
const moduleUrl = (orgId: string, key: string) => `${modules(orgId)}/${encodeURIComponent(key)}`;

export const modulesApi = (client: ApiClient = apiClient) => ({
  catalog: (orgId: string, signal?: AbortSignal) =>
    client.get<CatalogModule[]>(`${modules(orgId)}/catalog`, signal ? { signal } : {}),
  list: (orgId: string, signal?: AbortSignal) =>
    client.get<ModuleInstallation[]>(modules(orgId), signal ? { signal } : {}),
  detail: (orgId: string, key: string, signal?: AbortSignal) =>
    client.get<ModuleInstallationDetail>(moduleUrl(orgId, key), signal ? { signal } : {}),
  configuration: (orgId: string, key: string, signal?: AbortSignal) =>
    client.get<ModuleConfiguration>(`${moduleUrl(orgId, key)}/configuration`, signal ? { signal } : {}),
  install: (orgId: string, key: string, input: { version?: string; configuration?: Record<string, unknown> } = {}) =>
    client.post<ModuleInstallation>(`${moduleUrl(orgId, key)}/install`, input),
  activate: (orgId: string, key: string) => client.post<ModuleInstallation>(`${moduleUrl(orgId, key)}/activate`, {}),
  deactivate: (orgId: string, key: string) =>
    client.post<ModuleInstallation>(`${moduleUrl(orgId, key)}/deactivate`, {}),
  uninstall: (orgId: string, key: string) =>
    client.delete<ModuleInstallation>(moduleUrl(orgId, key), { body: { confirm: true } }),
  configure: (orgId: string, key: string, values: Record<string, unknown>) =>
    client.put<{ values: Record<string, unknown> }>(`${moduleUrl(orgId, key)}/configuration`, { values }),
});

const api = modulesApi();

/** Installations that are still moving (`installing` / `uninstalling`) are polled until they settle. */
const TRANSIENT: readonly ModuleInstallationStatus[] = ['installing', 'uninstalling'];
const POLL_MS = 3000;

export const useModuleCatalog = (orgId: string, enabled = true) =>
  useQuery({
    queryKey: queryKeys.tenant.moduleCatalog(orgId),
    queryFn: ({ signal }) => api.catalog(orgId, signal),
    enabled,
    refetchInterval: (query) =>
      query.state.data?.some((m) => m.installation && TRANSIENT.includes(m.installation.status as never))
        ? POLL_MS
        : false,
  });

export const useInstalledModules = (orgId: string, enabled = true) =>
  useQuery({
    queryKey: queryKeys.tenant.installedModules(orgId),
    queryFn: ({ signal }) => api.list(orgId, signal),
    enabled,
    refetchInterval: (query) => (query.state.data?.some((m) => TRANSIENT.includes(m.status)) ? POLL_MS : false),
  });

export const useModuleConfiguration = (orgId: string, key: string, enabled = true) =>
  useQuery({
    queryKey: queryKeys.tenant.moduleConfiguration(orgId, key),
    queryFn: ({ signal }) => api.configuration(orgId, key, signal),
    enabled,
  });

/** Lifecycle mutations go through useTenantMutation: the org cache (incl. `/context` nav) is refreshed after. */
export const useInstallModule = (orgId: string) =>
  useTenantMutation(orgId, ({ key, version }: { key: string; version?: string }) =>
    api.install(orgId, key, version ? { version } : {}),
  );

export const useActivateModule = (orgId: string) => useTenantMutation(orgId, (key: string) => api.activate(orgId, key));

export const useDeactivateModule = (orgId: string) =>
  useTenantMutation(orgId, (key: string) => api.deactivate(orgId, key));

export const useUninstallModule = (orgId: string) =>
  useTenantMutation(orgId, (key: string) => api.uninstall(orgId, key));

export const useConfigureModule = (orgId: string) =>
  useTenantMutation(orgId, ({ key, values }: { key: string; values: Record<string, unknown> }) =>
    api.configure(orgId, key, values),
  );
