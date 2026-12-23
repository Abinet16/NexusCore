# Building a module

Audience: engineers adding a first-party business module (school, HR, restaurant, ...) to NexusCore.
Status: P12-3, written against the code of 2026-12-22. Reference implementations: `plugins/project-management` (CRUD, resource-scoped
roles, plan limit, outbox event, widget) and `plugins/reporting` (read-only analytics through `PLUGIN_INSIGHTS`, plan-gated
features, CSV export). Design background: [PLUGIN-ARCHITECTURE.md](../PLUGIN-ARCHITECTURE.md) (§11 is the as-built part),
[MULTI-TENANCY.md §8](../MULTI-TENANCY.md), [AUTHORIZATION.md](../AUTHORIZATION.md), SDK reference: `packages/plugin-sdk/README.md`.

A module is a **compiled-in package** under `plugins/<dir>` with three parts that never import each other's runtime:

| Part | Entry | Runs in | Consumed as |
|---|---|---|---|
| Manifest (pure data) | `./manifest` | core-api **and** billing-service | compiled `dist/manifest.js` |
| Server | `./server` | core-api (controllers, services, hooks) | compiled `dist/server/index.js` |
| Web | `./web` | `apps/web` (browser + SSR) | TypeScript **source**, transpiled by Next |

There is no dynamic loading: only modules listed in the two `modules.generated.ts` files and the web registries exist (step 8). The
tutorial builds a small `meeting-notes` module (table prefix `mn_`); every snippet mirrors a file you can open in `plugins/project-management`.

## 1. Naming rules you must get right first

| Thing | Rule | Example |
|---|---|---|
| Module id (`manifest.id`, "module key") | `^[a-z][a-z0-9-]{2,49}$`; not a reserved namespace (`organization`, `members`, `roles`, `billing`, `modules`, `audit`, `settings`, `platform`) | `meeting-notes` |
| Directory | free; by convention `plugins/<short-name>` | `plugins/meeting-notes` (reporting lives in `plugins/reporting`) |
| Package | `@nexuscore/module-<id>` | `@nexuscore/module-meeting-notes` |
| Permission keys | `<id>.<resource>.<action>`, lowercase segments `[a-z][a-z0-9_]*`, **three segments by convention** (the validator needs at least resource + action after the id) | `meeting-notes.notes.read` |
| Table prefix | derived, not chosen: initials of the id's hyphen parts (`project-management` -> `pm_`); a single-word id uses its first two letters (`notes` -> `no_`). Source: `tablePrefixOf` in `apps/core-api/src/modules/module-host/domain/restricted-db.ts` | `mn_` |
| Prisma model | PascalCase of the table, `@@map` to the prefixed table; the delegate is the camelCase name | `MnNote` -> `mnNote` -> `mn_notes` |
| Audit action / event / notification type | must start with `<id>.` (core enforces it) | `meeting-notes.note_created` |
| Feature keys | `module.<id>` is implicit; extra features are `limit.*`, `meter.*` or `flag.*` | see §3 |

## 2. Package layout

```
plugins/meeting-notes/
  package.json            exports ./manifest ./server ./web; build = tsc -p tsconfig.build.json
  tsconfig.json           lint/typecheck/tests (noEmit, jsx react-jsx, DOM lib)
  tsconfig.build.json     emits manifest + server + shared to dist/ (web is NOT built)
  eslint.config.mjs       createConfig({ boundary: 'plugin', browser: true }) + decorator metadata
  jest.config.cjs         roots: <rootDir>/__tests__
  manifest.ts             defineManifest(...)
  shared/constants.ts     MODULE_KEY, permission keys, event names (no imports: the browser bundle uses it)
  shared/types.ts         wire types shared by server views and web
  server/                 index.ts, <name>.module.ts, controllers/, application/, domain/, dto/, infrastructure/
  web/                    index.ts (defineWebModule), api.ts, hooks.ts, pages/, components/
  __tests__/              manifest, schemas, rules, service unit tests
```

Copy the config files from `plugins/project-management` unchanged (`eslint.config.mjs`, `jest.config.cjs`, `tsconfig.json`,
`tsconfig.build.json`) and adapt `package.json`. The parts that matter:

```jsonc
{
  "name": "@nexuscore/module-meeting-notes",
  "version": "1.0.0",
  "private": true,
  "exports": {
    "./manifest": { "types": "./dist/manifest.d.ts", "default": "./dist/manifest.js" },
    "./server":   { "types": "./dist/server/index.d.ts", "default": "./dist/server/index.js" },
    "./web": "./web/index.ts",
    "./package.json": "./package.json"
  },
  "files": ["dist", "web", "shared"],
  "scripts": { "build": "tsc -p tsconfig.build.json", "lint": "eslint .", "typecheck": "tsc --noEmit -p tsconfig.json", "test": "jest" },
  "peerDependencies": { "@tanstack/react-query": "^5.0.0", "antd": "^6.7.0", "react": "^19.2.0" },
  "dependencies": {
    "@nestjs/common": "^11.2.12",
    "@nexuscore/contracts": "workspace:*",
    "@nexuscore/plugin-sdk": "workspace:*",
    "@nexuscore/service-kit": "workspace:*",
    "zod": "^4.6.7"
  }
}
```

(`peerDependenciesMeta` marks react/antd/react-query optional and the devDependencies carry the test toolchain: copy both blocks from
`plugins/project-management/package.json`.) `pnpm-workspace.yaml` already globs `plugins/*`. After creating the package run
`pnpm install` and **commit the updated `pnpm-lock.yaml`**: CI installs with `--frozen-lockfile`.

### The dependency boundary (enforced by lint)

`createConfig({ boundary: 'plugin' })` (`packages/config/eslint/index.mjs`) forbids importing `@nexuscore/db-core`, `@nexuscore/db-billing`,
`@nexuscore/core-api`, `@nexuscore/billing-service`, `@nexuscore/worker`, `@nexuscore/observability`, anything under `apps/**` and
`@prisma/client`. What a module may use: `@nexuscore/plugin-sdk` (`/server`, `/web`), `@nexuscore/contracts`, the helpers of
`@nexuscore/service-kit` (`RequirePermissions`, `AppException`, `createZodDto`, `paginated`), NestJS decorators and `zod`. The web part
must not reach into the web app (`@/...`): it ships its own small fetch client (see `plugins/project-management/web/api.ts`).
`pnpm lint` fails on a violation; do not add `eslint-disable` for it.

## 3. The manifest

`manifest.ts` default-exports `defineManifest({...})`, which throws `ManifestValidationError` (rules in `packages/plugin-sdk/src/manifest.ts`)
and is also re-validated by core-api at boot (registry sync: invalid manifests fail the boot outside production and are skipped and logged in production).

```ts
import { defineManifest } from '@nexuscore/plugin-sdk';
import { MODULE_KEY, MN_PERMISSIONS } from './shared/constants.js';

export { MODULE_KEY, MN_PERMISSIONS };

export default defineManifest({
  manifestVersion: 1,
  id: MODULE_KEY,                          // 'meeting-notes'
  name: 'Meeting Notes',
  version: '1.0.0',                        // semver; must increase when you publish a change
  description: 'Capture and share meeting notes.',
  author: 'NexusCore',
  category: 'productivity',                // productivity | analytics | operations | finance | hr | education | hospitality | other
  platform: { minVersion: '0.1.0' },       // must be <= the running core version
  dependencies: [],                        // [{ id: 'project-management', version: '^1.0.0' }]
  permissions: [
    { key: MN_PERMISSIONS.NOTES_READ, description: 'View notes', group: 'Notes' },
    { key: MN_PERMISSIONS.NOTES_MANAGE, description: 'Create, edit and delete notes', group: 'Notes' },
  ],
  defaultRoleGrants: {                     // owner is computed (everything of an ACTIVE module); only admin/member are listed
    admin: Object.values(MN_PERMISSIONS),
    member: [MN_PERMISSIONS.NOTES_READ],
  },
  navigation: [
    { key: 'notes', label: 'Notes', path: '/notes', order: 30, requiredPermissions: [MN_PERMISSIONS.NOTES_READ] },
  ],
  requiredFeatures: [`module.${MODULE_KEY}`],
  configurationSchema: {                   // JSON Schema (type: 'object'); the host renders an auto-form from it
    type: 'object',
    properties: { defaultVisibility: { type: 'string', enum: ['private', 'team'], default: 'team' } },
    additionalProperties: false,
  },
  defaultConfiguration: { defaultVisibility: 'team' },
  uninstall: { dataRetentionDays: 30 },
});
```

Field notes (each one is validated, see the test in `plugins/project-management/__tests__/manifest.test.ts`, which you should copy):

* **Permissions.** Every key starts with `<id>.`; duplicates are rejected; a permission may be *scopable* to a resource type
  (`scopableResourceTypes: ['<id>.<thing>']`, the type must be declared in `resourceTypes` and also start with `<id>.`) so a role can be granted on one
  project only (project-management does this, reporting does not). Keep UI-only checks in the web part; the server decides.
* **Role mappings.** `defaultRoleGrants.admin|member` may list this module's permissions (or core ones). They are written to the system roles at registry sync and are effective
  only while the module is active in the organization. Org custom roles never receive module permissions automatically.
* **Navigation.** `path` starts with `/` and is relative to `/o/<orgSlug>/m/<id>`; `requiredPermissions` hide the item from users without them
  (the server computes the navigation in `GET /orgs/:orgId/context`; the web `nav` array is not what drives the sidebar).
* **Config schema.** `defaultConfiguration` keys must exist in `properties` (unless `additionalProperties: true`); `required` must name declared properties; remote `$ref` is rejected.
  Read the effective configuration through `PLUGIN_SETTINGS.getConfiguration(ctx)`.
* **`requiredFeatures`** must contain `module.<id>` and may not contain another module's `module.*` key (use `dependencies` for that). It gates **install**
  (`assertFeature` at `POST /orgs/:orgId/modules/:id/install`).
* **`features`** is for features *your module introduces*: keys `limit.*` / `meter.*` / `flag.*` (type `limit` / `metered` / `boolean`; metered needs `resetPeriod`).
  `module.<id>` is created automatically.
* **Do not re-declare core features** (`limit.projects`, `limit.members`, `flag.advanced_reporting`, ... the `CORE_FEATURES` of `packages/contracts/src/billing/features.ts`).
  billing-service's FeatureCatalogSync (`apps/billing-service/src/modules/catalog/domain/feature-catalog-plan.ts`) owns catalog rows by `moduleKey`:
  a key already owned by core (or another module) is skipped with the conflict `owned by core; not modified`, so the declaration would do nothing except mislead
  readers. Core features are only *used*: project-management reads `limit.projects` from the entitlement snapshot, reporting calls `assertFeature(ctx, 'flag.advanced_reporting')`;
  neither lists them in `features`.
* **`lifecycle`** flags (`onInstall`, `onActivate`, `onDeactivate`, `onUninstall`) must match the hooks you pass to `defineServerModule` (both directions are checked at
  `defineServerModule` time). Neither demo module uses hooks.
* **`events.emits`** lists the events `PLUGIN_EVENTS.emit` may publish (`<id>.<event>`; emitting an undeclared event throws). `events.subscribes` is validated, but
  see "Gaps" below: the host does not deliver events to modules yet.
* **`uninstall.dataRetentionDays`** (0-3650) is recorded in the uninstall audit entry (see Gaps).

`shared/constants.ts` (no imports, so the web bundle never loads the manifest validator):

```ts
export const MODULE_KEY = 'meeting-notes';
export const MN_PERMISSIONS = {
  NOTES_READ: 'meeting-notes.notes.read',
  NOTES_MANAGE: 'meeting-notes.notes.manage',
} as const;
```

### Billing: make the module installable

Installing a module requires the `module.<id>` entitlement on the organization's plan. billing-service creates the catalog row from the manifest at boot
(`FEATURE_CATALOG_SYNC_ENABLED`, default on, needs the manifest listed in billing-service's `modules.generated.ts`, step 8) but **plans do not include it** until you add it:

1. `packages/contracts/src/billing/features.ts`: add `MODULE_MEETING_NOTES: 'module.meeting-notes'` to `CORE_FEATURES` (the seed's plan table is typed on it).
2. `packages/db-billing/prisma/seed.ts`: add a `FEATURES` entry **with `moduleKey: 'meeting-notes'`** (same as the two demo modules; with `moduleKey: null` the sync would report an ownership conflict) and a
   `'module.meeting-notes'` value in every plan's `entitlements` (`true` = enabled, `false` = off). The seed is idempotent and create-if-missing for plan entitlements, so
   `pnpm db:seed` adds the row to existing plans without overwriting admin edits.
3. On an already running platform an operator can instead set it per plan with `PUT /api/v1/admin/billing/plans/:planId/entitlements` - a **full replacement** of the plan's
   entitlement list (see the [operator guide](./OPERATOR-GUIDE.md)); there is no UI for it.

Shared files (`contracts`, `schema.prisma`, root `package.json`, seed) need Architect approval under the shared engineering rules.

## 4. Data: tables, the Prisma model and the RLS policy

Module tables live in `packages/db-core/prisma/schema.prisma` (schema `core`), one delimited section per module (see the `pm_` and `ra_` sections). Rules
(PLUGIN-ARCHITECTURE §9): prefixed table name, `organization_id` NOT NULL with an index, FK only to `organizations` (`onDelete: Cascade`), no FK to other modules' tables, users
referenced softly (`created_by_id` UUID, no relation).

```prisma
model MnNote {
  id             String   @id @default(uuid(7)) @db.Uuid
  organizationId String   @map("organization_id") @db.Uuid
  title          String   @db.VarChar(200)
  body           String   @db.VarChar(20000)
  createdById    String   @map("created_by_id") @db.Uuid
  createdAt      DateTime @default(now()) @map("created_at")
  updatedAt      DateTime @updatedAt @map("updated_at")

  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@index([organizationId, createdAt])
  @@map("mn_notes")
}
```

Add the back-relation `mnNotes MnNote[]` to `model Organization` (the `pmProjects` / `raSavedReports` lines show where). Then:

```bash
pnpm --filter @nexuscore/db-core db:validate
# SQL for the new migration = diff between the database and the edited schema (read-only against your dev DB):
pnpm --filter @nexuscore/db-core exec prisma migrate diff \
  --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --script
```

Put that SQL in `packages/db-core/prisma/migrations/<YYYYMMDDHHMMSS>_mn_meeting_notes/migration.sql` (name `YYYYMMDDHHMMSS_<verb>_<subject>`, timestamp later than the
newest folder, one migration per PR per schema; `20261221120000_ra_reporting_analytics` is the model) and **append the RLS policy**. Prisma does not model policies, so
the generated SQL never contains it, and a table without it fails `packages/db-core/src/__tests__/rls.int.test.ts` (it iterates every `TENANT_MODELS` table, i.e. every model with a
required `organizationId`):

```sql
ALTER TABLE "mn_notes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mn_notes" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "mn_notes"
  USING (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  )
  WITH CHECK (
    (SELECT current_setting('app.bypass_rls', true)) = 'on'
    OR "organization_id" = (SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  );
```

This is copied verbatim from `20261221130000_row_level_security`. Apply and regenerate:

```bash
pnpm db:migrate:core      # runs as the migrator role (needed: only the table owner can enable/force RLS)
pnpm db:generate && pnpm build
pnpm --filter @nexuscore/db-core test:int
```

Migrations are forward-only and must be backward compatible with the previous release (expand first; see [DEPLOYMENT §7](../DEPLOYMENT.md)).

### How the data is accessed: `PLUGIN_DB`

Inject the token and ask for the tenant client **per call**:

```ts
@Injectable()
export class NotesRepository {
  constructor(@Inject(PLUGIN_DB) private readonly pluginDb: PluginDb<MnClient>) {}
  list(ctx: ModuleContext, page: { skip: number; take: number }) {
    return this.pluginDb.tenantClient(ctx).mnNote.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...page });
  }
  create(ctx: ModuleContext, data: { title: string; body: string; createdById: string }) {
    return this.pluginDb.tenantClient(ctx).mnNote.create({ data: { ...data, organizationId: ctx.organizationId } });
  }
}
```

What the client is (`PluginDbAdapter` in `apps/core-api/src/modules/module-host/application/plugin-adapters.ts`): core's tenant-scoped Prisma client for
`ctx.organizationId`, wrapped by `restrictToModuleModels`:

* **Only the module's own models**: delegates whose table starts with the module prefix. Any other property (`auditLog`, `user`, ...) throws
  `PLUGIN_DB: "<name>" is not available to module "<id>"`.
* **No raw SQL, no transactions**: `$queryRaw`, `$executeRaw`, `$transaction` are not available (they are not models). Design with single statements; project-management compensates a
  racing create by re-counting after the insert and deleting the loser (`ProjectsService.compensateIfOverLimit`). Do not try to import Prisma to get around it: lint forbids it and RLS still applies.
* **Reads are filtered, writes are stamped, RLS is on**: every operation runs with `app.current_organization_id` set for the request's organization (MULTI-TENANCY §8.2). A row of
  another organization behaves like a missing row: answer `404 NOT_FOUND` for both (never 403, no existence oracle). Still pass `organizationId` explicitly on `create`.
* There is no Prisma type to import. Type the delegates you use structurally, like `plugins/project-management/server/infrastructure/pm-client.ts`, and keep that interface next to the repository.

## 5. Server part

`server/index.ts`:

```ts
import { defineServerModule } from '@nexuscore/plugin-sdk/server';
import manifest from '../manifest.js';
import { MeetingNotesModule } from './meeting-notes.module.js';

export default defineServerModule({ manifest, nestModule: MeetingNotesModule });
```

`server/meeting-notes.module.ts` is a plain Nest `@Module({ controllers, providers })`. You do **not** import the SDK service modules: core's global `ModuleHostModule` provides the `PLUGIN_*` tokens.

### Controllers

Module controllers declare only their own sub-path (`@Controller()` or `@Controller('projects/:projectId/tasks')`), **never** the `orgs/:orgId/m/<id>` prefix: the host mounts them with `RouterModule` under `/api/v1/orgs/:orgId/m/<id>/`. The guard chain on those routes is
`SessionGuard -> TenantContextGuard -> ModuleActiveGuard -> PermissionsGuard -> EntitlementGuard` (inactive module: `403 MODULE_NOT_ACTIVE`).

```ts
@Controller()
export class NotesController {
  constructor(@Inject(NotesService) private readonly notes: NotesService) {}

  @Get('notes')
  @RequirePermissions(MN_PERMISSIONS.NOTES_READ)
  list(@CurrentModuleContext() ctx: ModuleContext, @Query() query: ListNotesQueryDto) {
    return this.notes.list(ctx, query);
  }

  @Post('notes')
  @HttpCode(201)
  @RequirePermissions(MN_PERMISSIONS.NOTES_MANAGE)
  create(@CurrentModuleContext() ctx: ModuleContext, @Body() body: CreateNoteDto) {
    return this.notes.create(ctx, body);
  }
}
```

* **Every route must declare `@RequirePermissions(...)` with a permission of this manifest** (resource-scoped: `@RequirePermissions(key, { resource: { type, idParam } })`, see
  `projects.controller.ts`). Core-api refuses to boot otherwise (`assertModuleRoutesDeclarePermissions`, `apps/core-api/src/modules/module-host/domain/route-check.ts`; `@MemberOnly` is not allowed).
* `@CurrentModuleContext()` (from `@nexuscore/plugin-sdk/server`) gives `{ organizationId, moduleKey, installationId, configuration, actor }`. Never take the organization from the body/query.
* DTOs are Zod schemas wrapped with `createZodDto` from service-kit (`server/dto/schemas.ts` + `dto/index.ts`); the global pipe validates them. Use `.strict()` on bodies,
  validate path ids with a pipe that answers 404 (`ResourceUuidPipe`), paginate with `paginated(items, { type: 'page', page, pageSize, totalItems, totalPages })`,
  throw `AppException('NOT_FOUND' | 'BUSINESS_RULE_VIOLATION' | 'LIMIT_EXCEEDED' | ..., message)` for the standard error envelope ([API-CONTRACTS](../API-CONTRACTS.md)).
* Raw responses (CSV) use `@RawResponse()` from service-kit as in `plugins/reporting/server/controllers/reporting.controller.ts`.
* Keep business logic in `application/` services and pure rules in `domain/` (unit-testable without Nest).

### The SDK services (`@Inject(<token>)`, interfaces in `packages/plugin-sdk/src/server.ts`)

| Token | Use it for |
|---|---|
| `PLUGIN_AUTHZ` | extra checks beyond the route permission: `assert`, `can`, `resolveAccessibleScopes(ctx, permission, resourceType)` -> `'all'` or the accessible resource ids (list endpoints on scoped permissions) |
| `PLUGIN_ENTITLEMENTS` | `assertFeature(ctx, key)` (fails closed; `403 ENTITLEMENT_REQUIRED`, `SUBSCRIPTION_INACTIVE` for read-only subscriptions), `getSnapshot(ctx)` (limits and usage), `assertWithinLimit`. **`consume` throws today** (metered usage is not wired) |
| `PLUGIN_AUDIT` | `record(ctx, { action: '<id>.<verb>', resourceType, resourceId, metadata })`; stored as `module.<id>.<verb>` in the org's audit log |
| `PLUGIN_NOTIFICATIONS` | `notify(userIds, { type: '<id>.<x>', title, body?, data? })` |
| `PLUGIN_SETTINGS` | `getConfiguration(ctx)` - the org's configuration with defaults merged |
| `PLUGIN_DB` | section 4 |
| `PLUGIN_EVENTS` | `emit('<id>.<event>', payload, ctx)` via the transactional outbox; the event must be in `manifest.events.emits` |
| `PLUGIN_MEMBERS` | `getMembers(ctx, userIds)` -> `{ id, name, avatarUrl }` of ACTIVE members (validate assignees with it) |
| `PLUGIN_INSIGHTS` | read-only, aggregated, tenant-scoped analytics over core data: `getActivity(ctx, { from, to })` (audit events per UTC day, top 20 actions) and `getMemberStats(ctx, { from, to })` (members by status, joins per day). Always the calling org, window <= 366 days, aggregates only. Used by `plugins/reporting` so a module needs no access to core tables |

A module cannot read core tables, cannot use another module's tables and cannot reach billing except through these tokens.

### Lifecycle hooks (optional)

```ts
export default defineServerModule({
  manifest,                           // lifecycle: { onInstall: true } in the manifest
  nestModule: MeetingNotesModule,
  hooks: { async onInstall(ctx) { /* seed defaults: MUST be idempotent */ } },
});
```

`ModuleLifecycleRunner` (`apps/core-api/src/modules/module-installations/application/module-lifecycle.runner.ts`) runs `onInstall` then `onActivate` right after the install request
commits, **in the core-api process** (not the worker), each with a 60 s timeout; a failure leaves the installation `FAILED` with the reason. `onDeactivate` / `onUninstall` run on their transitions,
`onConfigurationChanged(ctx, previous, next)` is best-effort after the change is committed. A boot-time sweep re-runs jobs stuck by a crash, so hooks must tolerate running twice.
Hooks are plain functions that receive only the `ModuleContext` (`actor.type` is `'system'` when no user is attached); they are not Nest providers, so the `PLUGIN_*` tokens are **not** injected into them.
No demo module uses hooks, so there is no reference for seeding data from one (for example by capturing a service reference in your Nest module's `onModuleInit`): prefer lazy defaults in your services
(`PLUGIN_SETTINGS` already merges `defaultConfiguration`) and treat hooks as an extension point to prove with an integration test before relying on it.

## 6. Tenant isolation checklist for the server part

* Every query goes through `PLUGIN_DB.tenantClient(ctx)` - never cache a client across requests, never build one from a request value.
* Cross-tenant ids answer 404 exactly like missing ones; malformed ids too.
* The organization comes from `ctx.organizationId` only; ids of members/users from the body are verified with `PLUGIN_MEMBERS`.
* Every new table has `organization_id NOT NULL`, the index, the cascade FK and the RLS policy (section 4).
* Authorization is server-side per route; `ModulePageProps.permissions` in the web part is for hiding controls only.
* Integration tests prove it: a second organization cannot read, update or delete the first one's rows (see `project-management.int.test.ts`, and the generic suites
  `tenant-isolation.int.test.ts`, `module-security.int.test.ts`).

## 7. Web part

`web/index.ts` (mirror of `plugins/project-management/web/index.ts`):

```ts
import { defineWebModule } from '@nexuscore/plugin-sdk/web';
import { MODULE_KEY, MN_PERMISSIONS } from '../shared/constants';
import { NotesPage } from './pages/notes-page';
import { NotesWidget } from './components/notes-widget';

export { NotesPage, NotesWidget };   // exported so apps/web tests can render them

export default defineWebModule({
  key: MODULE_KEY,
  routes: [
    { path: '/',      component: NotesPage, requiredPermissions: [MN_PERMISSIONS.NOTES_READ] },
    { path: '/notes', component: NotesPage, requiredPermissions: [MN_PERMISSIONS.NOTES_READ] },
    // { path: '/notes/:noteId', component: NoteDetailPage }   // `:param` segments arrive in props.params
  ],
  widgets: [{ key: 'overview', component: NotesWidget, requiredPermissions: [MN_PERMISSIONS.NOTES_READ] }],
  nav: [{ key: 'notes', label: 'Notes', path: '/notes', requiredPermissions: [MN_PERMISSIONS.NOTES_READ] }],
});
```

* **Views.** A route component receives `ModulePageProps` (`organizationId`, `orgSlug`, `moduleKey`, `path`, `params`, `permissions`). `defineWebModule` validates route paths and that every `nav.path`
  is a declared route. Use **eager** components: the host adapter (`apps/web/src/features/modules/web-module-adapter.tsx`) renders `route.component` directly, so lazy
  `() => import(...)` references from the SDK type are not resolved there. A route's `requiredPermissions` produce a 403 view in the host; they are UX only.
* **Widgets** are overview-dashboard cards and receive `{ orgId, orgSlug, moduleKey }`; the dashboard shows them only while the module is active in the workspace context.
* **`settingsPage`** exists in the SDK type, but the host currently renders the auto-form generated from `configurationSchema` and does not use it.
* **Data fetching.** Write a small `fetch` client with `credentials: 'same-origin'` against `${API_BASE_PATH}/orgs/${orgId}/m/<id>/...` (`API_BASE_PATH` from `@nexuscore/contracts`) and TanStack Query hooks whose
  keys start with `['tenant', orgId, 'm', '<id>']` so the host's organization-wide invalidation refreshes them (`web/api.ts`). Browser requests are same-origin; the web app proxies `/api/*`.
* The web part may import `react`, `antd`, `@tanstack/react-query`, `@nexuscore/contracts`, the SDK web entry and `shared/*`; never `@/` paths of the app, never the server or manifest entry.
* **Transpilation.** `./web` is TypeScript source. Add the package to `transpilePackages` in `apps/web/next.config.ts` and to `apps/web/package.json` dependencies, otherwise `next build` fails on
  the `.ts/.tsx` of a `node_modules` workspace package.

## 8. Registration (the only wiring outside your package)

Add the package as a `workspace:*` dependency of the three consumers, then `pnpm install`:

| File | Change |
|---|---|
| `apps/core-api/package.json`, `apps/billing-service/package.json`, `apps/web/package.json` | `"@nexuscore/module-meeting-notes": "workspace:*"` |
| `apps/core-api/src/modules.generated.ts` | import `.../server` and add it to `BUNDLED_SERVER_MODULES` (mounts the controllers, feeds registry sync) |
| `apps/billing-service/src/modules.generated.ts` | import `.../manifest` and add it to `BUNDLED_MODULE_MANIFESTS` (FeatureCatalogSync). **Keep it in step with core-api's list** |
| `apps/web/src/features/modules/module-registry.ts` | `[meetingNotes.key]: viewFromWebModule(meetingNotes)` in `MODULE_VIEWS` |
| `apps/web/src/features/modules/widget-registry.ts` | `[meetingNotes.key]: widgetsFromWebModule(meetingNotes)` in `MODULE_WIDGETS` |
| `apps/web/next.config.ts` | add the package to `transpilePackages` |

Both `modules.generated.ts` files are hand-maintained (despite the name). At boot, core-api's registry sync registers the manifest, its permissions and role grants; a module whose
manifest leaves the bundle is marked `DISABLED` (never deleted) and re-enabled when it returns. Dockerfiles need no change (`COPY . .` and `pnpm deploy` include workspace packages).
Local check: `pnpm build` (turbo builds the plugin before its consumers), start the stack, then as an org owner open **Modules** and install it.

## 9. Testing

| Level | Where | How |
|---|---|---|
| Manifest / schemas / rules / services (unit) | `plugins/<dir>/__tests__/*.test.ts` | `pnpm --filter @nexuscore/module-meeting-notes test`. Services are tested with fake ports (see `projects.service.test.ts`); manifest test calls `validateManifest(manifest, { coreVersion: '0.1.0' })` |
| Server integration (real Nest app, Postgres, Redis; billing stubbed) | `apps/core-api/src/__tests__/<module>.int.test.ts` | `startCoreApi({}, { manifests: [mod.manifest], serverModules: [mod] })` from `support/test-app.ts`, entitlements via `unlimitedSnapshot` from `support/billing-stub.ts`, users/orgs via `support/rbac.ts`; install through the API and `await runner.idle()` (`ModuleLifecycleRunner`). Model it on `project-management.int.test.ts`. `support/module-fixtures.ts` provides tiny fixture modules for host-level behaviour. `pnpm --filter @nexuscore/core-api test:int` |
| RLS of the new table | `packages/db-core/src/__tests__/rls.int.test.ts` | automatic (every `TENANT_MODELS` table). `pnpm --filter @nexuscore/db-core test:int` |
| Web components | `apps/web/src/features/modules/__tests__/<module>.test.tsx` | jsdom + Testing Library with `renderInWorkspace`/`mockFetch` (see `project-management.test.tsx`); `pnpm --filter @nexuscore/web test` |
| Browser e2e | `apps/web/e2e/*.spec.ts` | `p9-module-install.spec.ts` installs the first installable module and, for project-management, creates a project in its UI. `pnpm e2e` ([e2e/README.md](../../e2e/README.md)) |

Gotchas (also in the [developer guide](./DEVELOPER-GUIDE.md#troubleshooting)): integration suites share one dev database, so run them without a dev worker and one workspace at a time
(`pnpm test:int` uses `--concurrency=1`); a suite that boots without your module in its manifest list marks it `DISABLED` (`disabled_reason = registry_sync`) and the next suite that boots with it
re-enables it, so always bring your manifest to your own suite; clean the rows your suite created (`cleanupOrgs`, plus your tables: they cascade with the organization but delete explicitly like
`project-management.int.test.ts` does).

## 10. Security checklist (review before opening the PR)

- [ ] Every route has `@RequirePermissions` with a key of this manifest; write routes use a distinct, narrower permission than read routes.
- [ ] No route reads an organization id from the client; no `@Public()`, no `@MemberOnly`.
- [ ] Only `PLUGIN_DB`; no raw SQL; no import of Prisma, db packages or app code (lint is green without disables).
- [ ] Table prefix, `organization_id NOT NULL` + index + cascade FK, **RLS ENABLE + FORCE + `tenant_isolation` policy** in the migration; `rls.int.test.ts` green.
- [ ] Cross-tenant and malformed ids answer 404; a second-organization test exists.
- [ ] Input validated by strict Zod DTOs with length limits; pagination capped; user-provided strings never end up in CSV cells unescaped (reporting neutralises `= + - @`).
- [ ] Plan limits and flags enforced server-side with `assertFeature` / snapshot limits (fail closed); the UI only mirrors them.
- [ ] State-changing actions audited with `<id>.<verb>`; no secrets or personal data in audit metadata or logs.
- [ ] Events and notifications use the `<id>.` prefix; emitted events are declared in the manifest.
- [ ] Hooks are idempotent and finish well within 60 s.
- [ ] The web part treats `permissions` as UX only and renders server error codes (403/404/`MODULE_NOT_ACTIVE`/`ENTITLEMENT_REQUIRED`) gracefully.
- [ ] `pnpm lint && pnpm typecheck && pnpm test` and the integration suites of core-api and db-core are green; the module PR includes the migration, seed change (if billing-gated) and tests.

## 11. Gaps in the platform today (as built, so you do not design against them)

* `PLUGIN_ENTITLEMENTS.consume` throws; `assertWithinLimit` depends on a billing `used` gauge that only core features report. Count your own rows and compare with the snapshot limit like project-management.
* `ServerModuleDefinition.eventHandlers` and `.purge` exist in the SDK type but **nothing in core-api calls them** (no event delivery to modules, no data purge after `dataRetentionDays`);
  uninstall keeps the module's rows until the organization is deleted (they cascade).
* `WebModuleDefinition.settingsPage` and the `nav` array are not used by the host (auto-form and server-computed navigation are).
* There is no dynamic module loading, third-party module isolation or per-module database role: modules are trusted first-party code, isolated by the `PLUGIN_DB` proxy, the lint boundary and RLS.
* This tutorial's `meeting-notes` snippets are adapted from project-management and were not compiled as a separate package; `pnpm docs:check-refs` verifies that every path, script, environment
  variable and symbol the guide names exists, not that the snippets compile.
