/**
 * @nexuscore/plugin-sdk — manifest schema/validator and shared module types.
 * Server API: `@nexuscore/plugin-sdk/server`; web API: `@nexuscore/plugin-sdk/web`.
 * Manifest *types* live in @nexuscore/contracts (acyclic: contracts must not depend on the SDK) and are re-exported here.
 */
export type {
  ModuleManifest,
  ModuleCategory,
  ModuleDependency,
  ModulePermissionDefinition,
  ModuleResourceType,
  ModuleFeatureDefinition,
  NavigationItem,
  JsonSchemaObject,
} from '@nexuscore/contracts';
export type { ModuleContext } from './context.js';
export * from './manifest.js';
