# syntax=docker/dockerfile:1
# =============================================================================
# web image (Next.js standalone server, ARCHITECTURE §6.1, §13). Build from the repo root:
#   docker build -f infra/docker/web.Dockerfile -t nexuscore/web .
# Stages: base → deps (frozen install) → build (`next build`, output: standalone) → runtime.
# The `base`/`deps` stages are identical in every app Dockerfile so BuildKit shares their cache.
# Rewrite targets are resolved by Next.js at BUILD time (routes manifest): pass the in-network
# service URLs as build args (defaults match infra/compose). Changing them requires a rebuild.
# The web container holds no secrets and needs no keys.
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
ARG CORE_API_URL=http://core-api:4000
ARG BILLING_API_URL=http://billing-service:4300
ARG NEXT_PUBLIC_APP_URL=http://localhost:3000
ENV CORE_API_URL=${CORE_API_URL} \
    BILLING_API_URL=${BILLING_API_URL} \
    NEXT_PUBLIC_APP_URL=${NEXT_PUBLIC_APP_URL} \
    NEXT_OUTPUT=standalone
RUN pnpm turbo run build --filter=@nexuscore/web...

FROM ${NODE_IMAGE} AS runtime
# runtime needs only `node`: drop npm/corepack/yarn (smaller image, fewer scanner findings); apk upgrade picks up
# Alpine security fixes released after the node base image was built (e.g. busybox)
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app
# standalone server (traced node_modules, monorepo layout) + static assets (not traced by Next.js)
COPY --from=build --chown=root:root /repo/apps/web/.next/standalone ./
COPY --from=build --chown=root:root /repo/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]
