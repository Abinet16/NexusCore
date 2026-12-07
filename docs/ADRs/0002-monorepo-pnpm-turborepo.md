# ADR-0002: Monorepo with pnpm workspaces + Turborepo

- Status: Accepted (user approval 2026-12-07) · Date: 2026-12-05

## Context
Web, API, worker, shared contracts, database package, plugin SDK, UI kit and plugins must evolve together with shared types.

## Decision
Single repository using pnpm workspaces (`apps/*`, `packages/*`, `plugins/*`) and Turborepo for task orchestration and caching. Layout and package dependency rules in ARCHITECTURE §3.

## Consequences
+ Atomic cross-package changes, one lockfile, strict dependency isolation (pnpm), cached builds/tests.
− Requires boundary lint rules to avoid apps importing each other.

## Alternatives
Nx (more features, heavier, more opinionated generators); polyrepo (contract drift); npm/yarn workspaces (weaker isolation/perf).
