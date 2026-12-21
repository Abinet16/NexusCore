# @nexuscore/plugin-sdk

SDK for first-party NexusCore modules (see `docs/PLUGIN-ARCHITECTURE.md`). Manifest *types* live in
`@nexuscore/contracts` (so contracts never depends on the SDK) and are re-exported here.

```ts
// plugins/notes/manifest.ts
import { defineManifest } from '@nexuscore/plugin-sdk';
export default defineManifest({
  manifestVersion: 1, id: 'notes', name: 'Notes', version: '1.0.0', description: '...', author: 'NexusCore',
  category: 'productivity', platform: { minVersion: '0.1.0' }, dependencies: [],
  permissions: [{ key: 'notes.notes.read', description: 'Read notes' }],
  navigation: [{ key: 'notes', label: 'Notes', path: '/notes', requiredPermissions: ['notes.notes.read'] }],
  requiredFeatures: ['module.notes'], uninstall: { dataRetentionDays: 30 },
});

// plugins/notes/server/index.ts  (@nexuscore/plugin-sdk/server)
export default defineServerModule({ manifest, nestModule: NotesModule, hooks: { onInstall: async (ctx) => {} } });
// inject services with @Inject(PLUGIN_AUDIT), @Inject(PLUGIN_DB), ... (interfaces: PluginAudit, PluginDb, ...)

// plugins/notes/web/index.ts  (@nexuscore/plugin-sdk/web)
export default defineWebModule({ key: 'notes', routes: [{ path: '/notes', component: () => import('./pages/list') }] });
```

`validateManifest(input, { coreVersion })` returns `{ ok, manifest | errors: [{ path, message }] }`;
`defineManifest` throws `ManifestValidationError`. Lifecycle flags in the manifest must match the hooks given to
`defineServerModule`. Service tokens are interfaces only; core-api provides the implementations.

Route handlers of a module controller get the request's `ModuleContext` with the `@CurrentModuleContext()` parameter decorator
(`@nexuscore/plugin-sdk/server`, requires `@nestjs/common`); declare every route with `RequirePermissions` from
`@nexuscore/service-kit`. Web pages receive `ModulePageProps` (`permissions` = the caller's effective org permissions, UX only) and
dashboard widgets `WidgetProps` (`orgId`, `orgSlug`, `moduleKey`). A complete example: `plugins/project-management`.

## Read services added for analytics modules

`PLUGIN_INSIGHTS` (`PluginInsights`, `@nexuscore/plugin-sdk/server`): `getActivity(ctx, { from, to })` and `getMemberStats(ctx, { from, to })` return aggregated, tenant-scoped counts of the calling organization (audit events by UTC day / action; members by status and joins by day). No rows or identities leave core; windows are capped at 366 days.

