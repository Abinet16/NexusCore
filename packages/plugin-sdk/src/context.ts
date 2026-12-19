import type { ModuleManifest } from '@nexuscore/contracts';

/** Passed to lifecycle hooks and event handlers (docs/PLUGIN-ARCHITECTURE.md §6). */
export interface ModuleContext {
  organizationId: string;
  moduleKey: string;
  installationId: string;
  configuration: Readonly<Record<string, unknown>>;
  actor: { type: 'user' | 'system'; userId?: string };
}

export type { ModuleManifest };
