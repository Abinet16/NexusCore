# syntax=docker/dockerfile:1
# =============================================================================
# one-shot migration + seed image for one database package (ARCHITECTURE §13,
# docs/DATABASE.md §9.3). Build from the repo root, once per package:
#   docker build -f infra/docker/migrate.Dockerfile --build-arg DB_PACKAGE=db-core -t nexuscore/migrate-core .
#   docker build -f infra/docker/migrate.Dockerfile --build-arg DB_PACKAGE=db-billing -t nexuscore/migrate-billing .
# Runs `prisma migrate deploy` as the package's MIGRATOR role (<X>_MIGRATOR_DATABASE_URL, DDL on its
# own schema only), then the idempotent seed as the RUNTIME role (<X>_DATABASE_URL, DML only).
# The `base`/`deps` stages are identical in every app Dockerfile so BuildKit shares their cache.
# Contains the Prisma CLI (dev dependency) — used only by the migrate-* jobs, never by app containers.
# =============================================================================
# Alpine ships libssl3 (needed by the Prisma engines) — no package installs; the runtime stage only runs `apk upgrade`.
ARG NODE_IMAGE=node:22-alpine

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true \
    TURBO_TELEMETRY_DISABLED=1 \
    NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack install && pnpm --version
# --prefer-offline (not --offline): CI's layer cache does not persist cache mounts, so the store can be empty when the
# fetch layer is restored from cache; pnpm then downloads what is missing
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm fetch --frozen-lockfile
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --frozen-lockfile --prefer-offline

FROM deps AS build
ARG DB_PACKAGE
RUN test "$DB_PACKAGE" = db-core || test "$DB_PACKAGE" = db-billing || (echo "DB_PACKAGE must be db-core or db-billing" >&2; exit 1)
RUN pnpm turbo run build --filter=@nexuscore/${DB_PACKAGE}...
# full deploy (incl. dev deps): prisma CLI + tsx + @nexuscore/contracts for the seed
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @nexuscore/${DB_PACKAGE} deploy --legacy --prefer-offline /out \
 && cp -r packages/${DB_PACKAGE}/scripts packages/${DB_PACKAGE}/prisma packages/${DB_PACKAGE}/src /out/ \
 && rm -rf /out/src/__tests__

FROM ${NODE_IMAGE} AS runtime
# runtime needs only `node`: drop npm/corepack/yarn (smaller image, fewer scanner findings); apk upgrade picks up
# Alpine security fixes released after the node base image was built (e.g. busybox)
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1 \
    PATH=/app/node_modules/.bin:$PATH
WORKDIR /app
COPY --from=build --chown=root:root /out ./
USER node
CMD ["sh", "-c", "node scripts/prisma-as-migrator.mjs migrate deploy && node --import tsx prisma/seed.ts"]
