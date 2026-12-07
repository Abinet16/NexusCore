# ADR-0007: First-party, in-process, manifest-driven modules

- Status: Accepted (user approval 2026-12-07) · Date: 2026-12-05

## Context
NexusCore must support independent business modules without compromising the core. Arbitrary third-party JavaScript must not run inside the API.

## Decision
Modules are first-party packages in `plugins/*`, compiled into the api and web builds. Each declares a versioned `ModuleManifest` (id, version, dependencies, namespaced permissions, navigation, required features, configuration JSON Schema, lifecycle hooks). A registry syncs manifests at boot; per-org installations follow a state machine (INSTALLING/ACTIVE/INACTIVE/FAILED/UNINSTALLING/UNINSTALLED). Modules access core only through `@nexuscore/plugin-sdk` services and a tenant-scoped DB client. Third-party modules are deferred to an out-of-process model.

## Consequences
+ Safe, type-checked extensibility; permissions/entitlements/navigation integrate automatically.
− Adding a module requires a deploy; no marketplace uploads in MVP.
− Module tables share the single Prisma schema (prefixed sections) until multi-file schema is adopted.
