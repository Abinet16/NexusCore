# syntax=docker/dockerfile:1
# =============================================================================
# billing-service image (ARCHITECTURE §13). Build from the repo root:
#   docker build -f infra/docker/billing-service.Dockerfile -t nexuscore/billing-service .
# Stages: base (Node 22 + pnpm) → build (frozen install, turbo build, `pnpm deploy --prod`)
#         → runtime (slim, non-root, production deps + dist only).
# The `base`/`deps` stages are identical in every app Dockerfile so BuildKit shares their cache.
# No env files or keys are baked in: config comes from the environment, service keys are mounted
# at runtime as /app/.env.local (see infra/compose/docker-compose.yml).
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
RUN pnpm turbo run build --filter=@nexuscore/billing-service...
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @nexuscore/billing-service deploy --legacy --prod --prefer-offline /out \
 && rm -rf /out/src /out/test /out/.turbo /out/*.config.* /out/tsconfig*.json /out/.env.example

FROM ${NODE_IMAGE} AS runtime
# runtime needs only `node`: drop npm/corepack/yarn (smaller image, fewer scanner findings); apk upgrade picks up
# Alpine security fixes released after the node base image was built (e.g. busybox)
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4300 \
    INTERNAL_PORT=4200
WORKDIR /app
COPY --from=build --chown=root:root /out ./
USER node
EXPOSE 4300 4200
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||4300)+'/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
