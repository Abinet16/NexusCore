/**
 * Module manifest (ADR-0007). See docs/PLUGIN-ARCHITECTURE.md §2 for validation rules.
 */

export const MODULE_ID_PATTERN = /^[a-z][a-z0-9-]{2,49}$/;

export type ModuleCategory =
  | 'productivity'
  | 'analytics'
  | 'operations'
  | 'finance'
  | 'hr'
  | 'education'
  | 'hospitality'
  | 'other';

export interface ModuleDependency {
  id: string;
  /** semver range, e.g. "^1.2.0" */
  version: string;
}

export interface ModulePermissionDefinition {
  /** MUST start with `${manifest.id}.` e.g. "project-management.projects.read" */
  key: string;
  description: string;
  group?: string;
  scopableResourceTypes?: string[];
}

export interface ModuleResourceType {
  /** `${manifest.id}.<name>` e.g. "project-management.project" */
  type: string;
  description: string;
}

export interface ModuleFeatureDefinition {
  key: string;
  name: string;
  type: 'boolean' | 'limit' | 'metered';
  unit?: string;
  resetPeriod?: 'billing_period' | 'calendar_month' | 'never';
}

export interface NavigationItem {
  key: string;
  label: string;
  /** Relative to /o/[orgSlug]/m/<id> for modules; absolute app path for core items. */
  path: string;
  icon?: string;
  order?: number;
  /** ALL required (UX only; server enforces on routes). */
  requiredPermissions?: string[];
  requiredFeatures?: string[];
  children?: NavigationItem[];
}

/** JSON Schema (draft 2020-12 subset) object describing module configuration. */
export type JsonSchemaObject = { type: 'object' } & Record<string, unknown>;

export interface ModuleManifest {
  manifestVersion: 1;
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  category: ModuleCategory;
  icon?: string;
  platform: { minVersion: string };
  dependencies: ModuleDependency[];
  permissions: ModulePermissionDefinition[];
  defaultRoleGrants?: Partial<Record<'admin' | 'member', string[]>>;
  navigation: NavigationItem[];
  /** Must include `module.<id>`. */
  requiredFeatures: string[];
  features?: ModuleFeatureDefinition[];
  configurationSchema?: JsonSchemaObject;
  defaultConfiguration?: Record<string, unknown>;
  resourceTypes?: ModuleResourceType[];
  events?: { emits?: string[]; subscribes?: string[] };
  lifecycle?: {
    onInstall?: boolean;
    onActivate?: boolean;
    onDeactivate?: boolean;
    onUninstall?: boolean;
  };
  uninstall: { dataRetentionDays: number };
}

export const MODULE_INSTALLATION_STATUSES = [
  'installing',
  'active',
  'inactive',
  'failed',
  'uninstalling',
  'uninstalled',
] as const;

export type ModuleInstallationStatus = (typeof MODULE_INSTALLATION_STATUSES)[number];

/** Valid installation transitions (docs/PLUGIN-ARCHITECTURE.md §4). */
export const MODULE_INSTALLATION_TRANSITIONS = {
  installing: ['active', 'failed'],
  active: ['inactive', 'uninstalling'],
  inactive: ['active', 'uninstalling'],
  failed: ['installing', 'uninstalled'],
  uninstalling: ['uninstalled'],
  uninstalled: ['installing'],
} as const satisfies Record<ModuleInstallationStatus, readonly ModuleInstallationStatus[]>;
