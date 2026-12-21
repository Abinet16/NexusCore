# NexusCore — Plugin & Module Architecture

Status: **Revision 2 — three services (2026-12-07)** · Owner: System Architect · Implementer: Plugin & Integration Engineer · Related: ADR-0007, ADR-0012, [AUTHORIZATION §3](./AUTHORIZATION.md), [BILLING §6](./BILLING.md)

---

## 1. Model

* A **module** is a versioned business capability (e.g. Project Management) packaged in `plugins/<module-key>/` with a **manifest**, a **server part** (NestJS module), and a **web part** (routes/components).
* MVP supports only **trusted first-party modules**; their server parts are compiled into and hosted by **core-api** (in-process), their web parts into `web`. billing-service imports only the manifests (pure data) to register module features; the worker imports module lifecycle hooks via `@nexuscore/core-api/domain`. There is **no runtime upload or execution of third-party JavaScript** in the API (ADR-0007).
* The **registry** (platform-level) knows which modules/versions exist; **installations** (tenant-level) record which org uses which module, in which state, with which configuration.
* Modules extend the platform only through `@nexuscore/plugin-sdk`; they never import core module internals and never touch core tables.

```
plugins/project-management/
├─ package.json            # "@nexuscore/plugin-project-management"
├─ manifest.ts             # export default defineManifest({...})
├─ server/
│  ├─ index.ts             # export default defineServerModule({ manifest, nestModule, hooks })
│  ├─ project-management.module.ts
│  ├─ controllers/ application/ domain/ infrastructure/
├─ web/
│  ├─ index.ts             # export default defineWebModule({ key, routes, widgets })
│  └─ pages/ components/
└─ __tests__/
```

## 2. Manifest schema

Defined in `@nexuscore/contracts/modules/manifest.ts` (types) and validated by a Zod schema in `@nexuscore/plugin-sdk` at build time (CI) and at registry sync.

```ts
export interface ModuleManifest {
  manifestVersion: 1;
  id: string;                      // module key: ^[a-z][a-z0-9-]{2,49}$ e.g. "project-management"
  name: string;
  version: string;                 // semver, e.g. "1.0.0"
  description: string;
  author: string;
  category: 'productivity' | 'analytics' | 'operations' | 'finance' | 'hr' | 'education' | 'hospitality' | 'other';
  icon?: string;                   // icon key from @nexuscore/ui icon set
  platform: { minVersion: string };            // semver of NexusCore core
  dependencies: ModuleDependency[];            // hard dependencies (must be ACTIVE)
  permissions: ModulePermissionDefinition[];   // registered into the permission catalog
  defaultRoleGrants?: Partial<Record<'admin' | 'member', string[]>>;  // permission keys from this manifest; owner gets all automatically
  navigation: NavigationItem[];
  requiredFeatures: string[];      // feature keys that must be enabled to install/activate; must include `module.<id>`
  features?: ModuleFeatureDefinition[];        // features this module contributes to the catalog (e.g. limit.projects)
  configurationSchema?: JsonSchemaObject;      // JSON Schema (draft 2020-12 subset) for per-org config
  defaultConfiguration?: Record<string, unknown>;
  resourceTypes?: ModuleResourceType[];        // scopable resource types, e.g. "project-management.project"
  events?: { emits?: string[]; subscribes?: string[] };  // domain events (namespaced)
  lifecycle?: { onInstall?: boolean; onActivate?: boolean; onDeactivate?: boolean; onUninstall?: boolean }; // which server hooks exist
  uninstall: { dataRetentionDays: number };    // how long module data is kept after uninstall before purge
}

export interface ModuleDependency { id: string; version: string /* semver range */ }

export interface ModulePermissionDefinition {
  key: string;                     // MUST start with `${id}.` e.g. "project-management.projects.read"
  description: string;
  group?: string;                  // UI grouping
  scopableResourceTypes?: string[]; // subset of resourceTypes[].type
}

export interface ModuleResourceType { type: string /* `${id}.<name>` */; description: string }

export interface ModuleFeatureDefinition {
  key: string;                     // "limit.*" | "meter.*" | "flag.*" — unique platform-wide
  name: string;
  type: 'boolean' | 'limit' | 'metered';
  unit?: string;
  resetPeriod?: 'billing_period' | 'calendar_month' | 'never';
}

export interface NavigationItem {
  key: string;                     // unique within module
  label: string;                   // i18n key or literal
  path: string;                    // relative to /o/[orgSlug]/m/<id>, e.g. "/projects"
  icon?: string;
  order?: number;
  requiredPermissions?: string[];  // ALL required (UX only; routes enforce on server)
  requiredFeatures?: string[];
  children?: NavigationItem[];
}
```

### 2.1 Validation rules (registry sync rejects the version otherwise)

1. `id` unique, immutable across versions; `version` valid semver and greater than the latest registered version.
2. Every permission key starts with `${id}.`; no collision with existing keys owned by other modules; core namespaces (`organization.`, `members.`, `roles.`, `billing.`, `modules.`, `audit.`, `settings.`, `platform.`) are reserved.
3. `defaultRoleGrants` and `navigation[].requiredPermissions` reference only this manifest's permissions or core permissions.
4. `requiredFeatures` reference existing catalog features or ones declared in `features`; includes `module.<id>`.
5. `dependencies` reference registered modules; ranges satisfiable; **no cycles** (DFS over the dependency graph).
6. `configurationSchema` compiles with Ajv (strict mode, no remote `$ref`); `defaultConfiguration` validates against it.
7. `platform.minVersion` ≤ running core version.
8. Removing a permission between versions marks it `is_deprecated` (never deletes while referenced).

## 3. Registry sync (platform level)

On core-api boot (and `POST /admin/modules/sync`), `ModuleRegistryService.sync()` iterates the statically bundled `plugins/*/manifest.ts` list (generated `modules.generated.ts`):

1. Validate manifest (§2.1); compute `manifest_checksum` (sha256 of canonical JSON).
2. Upsert `modules` (by key) and insert `module_versions` (immutable; same version with a different checksum → boot error).
3. Upsert `module_dependencies`, the module's `permissions` (with `module_id`, `scopable_resource_types`), and system-role `role_permissions` for `defaultRoleGrants` (all in schema `core`).
3b. **billing-service** performs its own idempotent `FeatureCatalogSync` on boot from the same bundled manifests: upserts `billing.features` for `module.<id>` and the manifest's declared `features` (with `module_key`). Both services read identical manifest data at build time, so no runtime coordination is needed; CI checks both syncs against the same manifest list.
4. If any permission/grant changed → bump `authz_version` for orgs that have the module installed (or all, if system grants changed).
5. Audit `modules.registry_synced` (platform-level).

Platform status vs. sync (as built, P10): an ACTIVE module whose manifest is no longer bundled is set `DISABLED` with `modules.disabled_reason = 'registry_sync'`; when the manifest is bundled again the next sync sets it back to `ACTIVE` (`reenabled` in the sync result and audit metadata). A platform admin's status change (`PATCH /admin/modules/:key`) clears `disabled_reason` (NULL = admin-owned), so sync never re-enables, or otherwise touches, a module an admin disabled. Rows disabled before the column existed have a NULL reason and need one admin re-enable. Consequence for tests/dev: a process booted with a different manifest list (core-api int suites default to `[]`) disables bundled modules, and the next boot with the full bundle heals them — no manual step.

Seeding plan entitlements for new features is a platform-admin action in billing admin (`/admin/billing/plans/:planId/entitlements`; default: disabled on all plans until configured).

## 4. Installation lifecycle (tenant level)

```mermaid
stateDiagram-v2
  [*] --> INSTALLING: install requested (checks passed)
  INSTALLING --> ACTIVE: onInstall + onActivate hooks succeeded
  INSTALLING --> FAILED: hook error / timeout
  FAILED --> INSTALLING: retry install
  FAILED --> UNINSTALLED: abandon (cleanup)
  ACTIVE --> INACTIVE: deactivate (manual) / required feature lost (entitlement change)
  INACTIVE --> ACTIVE: activate (checks re-run)
  ACTIVE --> UNINSTALLING: uninstall
  INACTIVE --> UNINSTALLING: uninstall
  UNINSTALLING --> UNINSTALLED: onUninstall hook done
  UNINSTALLED --> INSTALLING: reinstall (same row reused)
```

* Unique `(organization_id, module_id)` → the same installation row is reused on reinstall.
* Only `ACTIVE` installations make module permissions effective, navigation visible, and module routes reachable.
* **Entitlement loss** (`entitlements.changed` event from billing with `lostFeatures` containing a `requiredFeature`): the core consumer (`core.entitlements-mirror`, in the worker) sets affected installations `INACTIVE` with `failure_reason='entitlement_lost'` (data retained) and notifies admins; re-activation is possible when entitlement returns.
* **Dependencies**: install/activate requires every dependency installation `ACTIVE` with a version satisfying the range. Deactivate/uninstall is refused (409) while an `ACTIVE` dependent exists.
* Uninstall keeps module data for `uninstall.dataRetentionDays`; a purge job then calls the module's purge handler.

## 5. Install workflow

```mermaid
sequenceDiagram
  autonumber
  actor U as Org admin
  participant W as Web (marketplace)
  participant A as core-api ModuleInstallationsService
  participant AZ as AuthorizationService
  participant EN as EntitlementsClient (core) → billing internal API
  participant REG as ModuleRegistryService
  participant DB as Postgres
  participant Q as Worker (module.lifecycle)
  U->>W: Click "Install Project Management"
  W->>A: POST /orgs/{o}/modules/project-management/install (Idempotency-Key)
  A->>AZ: assert modules.install (PermissionsGuard)
  A->>REG: resolve latest published version + manifest
  A->>EN: assertFeature(requiredFeatures ∪ module.<id>) — current-version snapshot required, else 503 DEPENDENCY_UNAVAILABLE
  A->>A: validate dependencies ACTIVE & version ranges
  A->>A: validate configuration (or defaults) against configurationSchema
  A->>DB: BEGIN · advisory lock limit.installed_modules · assertWithinLimit
  A->>DB: upsert module_installations(status=INSTALLING, version) · module_configurations(values)
  A->>DB: authz_version++ · audit modules.install_requested · outbox module.installing
  A->>DB: COMMIT
  A-->>W: 201 { status: "installing" }
  Q->>Q: run server hook onInstall(ctx) (idempotent, timeout 60s)
  Q->>Q: run onActivate(ctx)
  Q->>DB: status=ACTIVE, installed_at, activated_at · authz_version++ · audit modules.installed · outbox module.installed
  Q-->>U: notification "Project Management installed"
  W->>A: GET /orgs/{o}/context → navigation now includes module items (filtered by permissions)
```

Permissions "registration" at install time means: the module's permissions (already in the global catalog from registry sync) become effective for the org (resolver filters by active installations), and `defaultRoleGrants` apply to system roles automatically; org custom roles get module permissions only when an admin adds them.

## 6. Server extension points (`@nexuscore/plugin-sdk/server`)

```ts
export interface ServerModuleDefinition {
  manifest: ModuleManifest;
  nestModule: Type<unknown>;               // NestJS module with module controllers/services
  hooks?: ModuleLifecycleHooks;
  eventHandlers?: Record<string, (event: DomainEvent, ctx: ModuleContext) => Promise<void>>;
  purge?: (ctx: ModuleContext) => Promise<void>;   // delete module data for org after retention
}

export interface ModuleLifecycleHooks {
  onInstall?(ctx: ModuleContext): Promise<void>;     // seed defaults (idempotent)
  onActivate?(ctx: ModuleContext): Promise<void>;
  onDeactivate?(ctx: ModuleContext): Promise<void>;
  onUninstall?(ctx: ModuleContext): Promise<void>;
  onConfigurationChanged?(ctx: ModuleContext, previous: unknown, next: unknown): Promise<void>;
}

export interface ModuleContext {
  organizationId: string;
  moduleKey: string;
  installationId: string;
  configuration: Readonly<Record<string, unknown>>;
  actor: { type: 'user' | 'system'; userId?: string };
}
```

Injectable SDK services (provided by core, the only API surface modules may use):

| Token | Methods |
|---|---|
| `PLUGIN_AUTHZ` | `assert(ctx, permission, resource?)`, `can(...)`, `resolveAccessibleScopes(...)` |
| `PLUGIN_ENTITLEMENTS` | `assertFeature`, `assertWithinLimit`, `getSnapshot` (core `EntitlementsClient`, billing snapshot), `consume` (Redis `UsageMeter`) |
| `PLUGIN_AUDIT` | `record({ action: '<moduleKey>.<verb>', resourceType, resourceId, metadata })` (action prefix enforced) |
| `PLUGIN_NOTIFICATIONS` | `notify(userIds, { type: '<moduleKey>.<x>', … })` |
| `PLUGIN_SETTINGS` | `getConfiguration(ctx)` (module config) |
| `PLUGIN_DB` | `tenantClient(ctx)` — tenant-scoped Prisma client restricted to the module's own models |
| `PLUGIN_EVENTS` | `emit('<moduleKey>.<event>', payload)` (through outbox) |
| `PLUGIN_MEMBERS` | read-only `getMembers(ctx, ids)` (id, name, avatar) |
| `PLUGIN_INSIGHTS` | (added in P10-2) read-only, aggregated, tenant-scoped analytics over core data: `getActivity(ctx, {from,to})` → audit event counts by UTC day and top-20 actions; `getMemberStats(ctx, {from,to})` → member totals by status and joins by UTC day. Always the calling org (`ctx.organizationId`), window capped at 366 days, aggregates only (no rows, actors, resource ids or metadata) |

## 7. Web extension points (`@nexuscore/plugin-sdk/web`)

```ts
export interface WebModuleDefinition {
  key: string;
  routes: { path: string; component: React.ComponentType<ModulePageProps>; requiredPermissions?: string[] }[];
  widgets?: { key: string; component: React.ComponentType; requiredPermissions?: string[] }[];  // dashboard overview widgets
  settingsPage?: React.ComponentType<ModuleSettingsProps>;   // else auto-form from configurationSchema
}
```
The host route `app/(app)/o/[orgSlug]/m/[moduleKey]/[[...path]]/page.tsx` looks up the module in the build-time registry, checks it is in the org context's active modules, and renders the matched route. Navigation comes from `GET /orgs/:orgId/context` (server computes: core nav + active module navigation, filtered by effective permissions and features).

## 8. Module HTTP routes

* Mounted under `/api/v1/orgs/:orgId/m/:moduleKey/...` via Nest `RouterModule`; the host applies `SessionGuard → TenantContextGuard → ModuleActiveGuard → PermissionsGuard → EntitlementGuard`.
* Every module route must declare `@RequirePermissions` with that module's permission keys (boot check, as for core).
* Module DTOs live in the module package (Zod), following API-CONTRACTS conventions (envelope, errors, pagination).

## 9. Module data

* Module tables live in `schema.prisma` in a delimited section per module, **table prefix** (`pm_`, `ra_`), NOT NULL `organization_id` with index, FK to `organizations` (`onDelete: Cascade`), no FKs into other modules' tables, and FKs to core only for `organizations` (users referenced by soft reference ids).
* Schema additions follow the shared-file approval process (Architect). Migrations ship with the module PR.
* Post-MVP: Prisma multi-file schema (`prisma/schema/*.prisma`) per module.

## 10. Security

* Only modules present in the repository build can be registered; `modules.is_first_party=true` in MVP. Platform admin can `DISABLE` a module globally (all installations become INACTIVE).
* Modules cannot declare permissions outside their namespace, cannot read core tables, and get tenant-scoped DB access only.
* Hooks run in the worker with timeouts; failures leave installation `FAILED` (no partial activation).
* **Future third-party modules** (Post-MVP): out-of-process services communicating via signed, versioned HTTP contracts (webhooks + scoped API tokens), never in-process code.

## 11. Demonstration modules

### 11.1 Project Management (`project-management`)

| Aspect | Definition |
|---|---|
| Purpose | Projects and tasks per organization |
| requiredFeatures | `module.project-management` |
| features contributed | none: `limit.projects` and `module.project-management` already exist in the core feature catalog / billing seed (a manifest re-declaring a core key would be a FeatureCatalogSync conflict) |
| resourceTypes | `project-management.project` |
| permissions | `project-management.projects.read`, `.projects.create`, `.projects.update`, `.projects.delete` (scopable to project), `project-management.tasks.read`, `.tasks.manage` (scopable to project) |
| defaultRoleGrants | admin: all; member: `projects.read`, `tasks.read`, `tasks.manage` |
| navigation | Projects (`/projects`, requires `projects.read`) |
| configurationSchema | `{ defaultTaskStatuses: string[] (default ["todo","in_progress","done"]), allowGuestComments: boolean }` |
| tables | `pm_projects (id, organization_id, name, description, status ACTIVE\|ARCHIVED, created_by_id, archived_at, …)`, `pm_tasks (id, organization_id, project_id, title, description, status (text, one of the configured statuses), assignee_user_id, due_at, completed_at, …)`; composite FK `(project_id, organization_id)` keeps tasks inside their project's organization |
| demonstrates | resource-scoped roles (project lead role on one project), limit enforcement (`limit.projects`), audit, notifications on assignment, outbox event `project-management.task_completed` |

Implementation notes (P10-1, as built):
* Package layout: `plugins/project-management/{manifest.ts, shared/, server/, web/, __tests__/}` — package `@nexuscore/module-project-management` with entries `./manifest` and `./server` (tsc → `dist/`, consumed by core-api and billing-service) and `./web` (TypeScript/TSX source, transpiled by Next via `transpilePackages`; react/antd/@tanstack/react-query are optional peers). `shared/constants.ts` carries keys that server and web both need without loading the manifest validator in the browser.
* The bundle lists are `apps/core-api/src/modules.generated.ts` (server modules + their manifests → host and registry sync) and `apps/billing-service/src/modules.generated.ts` (manifests only). They are hand-maintained today; `@nexuscore/contracts` `BUNDLED_MODULE_MANIFESTS` stays an empty default (contracts cannot depend on plugins).
* `limit.projects` enforcement: `PLUGIN_ENTITLEMENTS.consume` is unimplemented and `assertWithinLimit` relies on a billing-side `used` gauge nobody reports for projects, so the module calls `assertFeature` (fail closed, read-only subscriptions refused), reads the limit from `getSnapshot`, counts its own ACTIVE projects through PLUGIN_DB and refuses with `LIMIT_EXCEEDED`; after the insert it re-counts and rolls the row back when a concurrent create overshot the limit. Archived projects do not count; restoring re-checks.
* Assignees are stored as `assignee_user_id` (what `PLUGIN_MEMBERS` returns), validated as ACTIVE members of the organization.
* SDK additions used by the module: `CurrentModuleContext` (`@nexuscore/plugin-sdk/server`), `ModulePageProps.permissions`, `WidgetProps`. Server code may also use the shared `@nexuscore/service-kit` helpers (`RequirePermissions`, `AppException`, `createZodDto`, `paginated`); the `plugin` ESLint boundary forbids db-*, core-api, billing-service, worker, observability, `apps/**` and `@prisma/client`.
* PLUGIN_DB: a tenant-scoped client restricted to models whose table starts with the module prefix (`pm_` for `project-management`, derived by `tablePrefixOf`); the module types the two delegates it uses structurally (`server/infrastructure/pm-client.ts`) and never imports Prisma.

### 11.2 Reporting & Analytics (`reporting-analytics`)

*Design (as originally planned):*

| Aspect | Definition |
|---|---|
| Purpose | Org dashboards over platform data (members, billing usage, audit activity) and, when present, project metrics |
| requiredFeatures | `module.reporting-analytics` |
| permissions | `reporting-analytics.dashboards.read`, `reporting-analytics.dashboards.manage`, `reporting-analytics.exports.create` |
| feature-gated content | advanced widgets & exports require `flag.advanced_reporting` |
| defaultRoleGrants | admin: all; member: `dashboards.read` |
| navigation | Reports (`/dashboards`) |
| configurationSchema | `{ defaultDateRangeDays: integer 7–365 (default 30), weekStartsOn: "monday" \| "sunday" }` |
| tables | `ra_dashboards (id, organization_id, name, layout jsonb, …)` |
| data access | only via SDK read services (members, usage snapshot, audit counts) — proves modules work without touching core tables |
| demonstrates | feature flags within a module, plan-gated install (not in `free`), event subscription (`project-management.task_completed` if PM is active — soft integration, not a hard dependency) |

Dependency validation is covered by test fixture manifests (e.g. a fixture module depending on `project-management@^1`), since the two demo modules are intentionally independent.

Implementation notes (P10-2, as built):
* Package `@nexuscore/module-reporting-analytics` in `plugins/reporting/` (same layout as project-management; key `reporting-analytics`, table prefix `ra_`). Independent of project-management: no import of the PM package, no `pm_` tables, `dependencies: []`; the "soft" event integration from the sketch was not built.
* Features: `module.reporting-analytics` (install gate) and `flag.advanced_reporting` are core catalog features seeded by billing (flag: Business plan only), so the manifest declares no `features`. Basic (module entitlement only): overview with windows up to 30 days. Gated by `flag.advanced_reporting` through `PLUGIN_ENTITLEMENTS.assertFeature` (standard `403 ENTITLEMENT_REQUIRED`, `meta.feature = flag.advanced_reporting`; `SUBSCRIPTION_INACTIVE` for read-only subscriptions): windows over 30 days (overview, saved reports) and every CSV export. A configured `defaultDateRangeDays` above 30 is clamped to 30 on plans without the flag. The overview returns `advanced` so the UI can show an upgrade hint and disable the gated controls.
* Permissions (3 segments): `dashboards.read` (overview, list saved reports), `dashboards.manage` (create/delete saved reports), `exports.create` (CSV). Grants: admin all, member `dashboards.read` (members can view but not save/export). Nav "Reports" `/dashboards`; web routes `/` and `/dashboards`; dashboard widget `overview` (7-day members/activity). The manifest has no `resourceTypes`/scopable permissions.
* HTTP (`/orgs/:orgId/m/reporting-analytics`): `GET overview?days=` (1–365), `GET|POST reports`, `DELETE reports/:id`, `GET export?kind=activity|members|usage&days=` and `GET reports/:id/export` (`text/csv`, `@RawResponse`, `Cache-Control: no-store`). Export is synchronous and capped (5 000 rows / 1 MB, otherwise `BUSINESS_RULE_VIOLATION`); cells starting with `= + - @` are neutralised against spreadsheet formula injection. Each export, save and delete is audited (`module.reporting-analytics.report_exported|report_created|report_deleted`). Max 50 saved reports per organization.
* Data: only SDK services — `PLUGIN_INSIGHTS` (new, additive: SDK interface `PluginInsights`, core adapter `PluginInsightsAdapter` running org-predicated aggregate queries over `audit_logs`/`memberships` in `ModuleHostRepository`), `PLUGIN_ENTITLEMENTS.getSnapshot` (usage vs limits), `PLUGIN_SETTINGS`, `PLUGIN_AUDIT`, and its own table through `PLUGIN_DB`. Table (migration `20261221120000_ra_reporting_analytics`): `ra_saved_reports (id, organization_id → organizations cascade, name, kind 'activity'|'members'|'usage', range_days, created_by_id soft ref, timestamps)` — named `ra_saved_reports` rather than the sketch's `ra_dashboards` since it stores report definitions, not layouts.
* Config schema: `defaultDateRangeDays` (integer 7–365, default 30) and `weekStartsOn` (`monday|sunday`; stored and validated, not yet used by the charts, which are per UTC day).
