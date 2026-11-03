# One lab image for the migrate, api, worker and buyer services. Services run their TypeScript
# sources with Node's built-in type stripping; the only compiled output is the dashboard bundle.
ARG NODE_IMAGE=node:24.22.0-bookworm-slim@sha256:a5f4366e834695d5f363b920c104953a535d3a9864d1bdf74566a0ebe01daee5

FROM ${NODE_IMAGE} AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
RUN corepack enable pnpm

# Every workspace manifest, so the frozen lockfile matches the workspace exactly.
FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/buyer/package.json apps/buyer/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/payments/package.json packages/payments/
COPY packages/report/package.json packages/report/
COPY packages/runtime/package.json packages/runtime/
COPY scripts/lab/package.json scripts/lab/
COPY spikes/m0/package.json spikes/m0/

FROM manifests AS build
RUN pnpm install --frozen-lockfile --filter "@fulfill402/web..."
# Vite resolves each package's tsconfig.json, and every one extends the root base config.
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY apps/web apps/web
RUN pnpm --filter @fulfill402/web run build

# Production dependencies of the services only: no build tools, no M0 spike packages.
FROM manifests AS prod-deps
RUN pnpm install --frozen-lockfile --prod --filter "@fulfill402/api..." --filter "@fulfill402/worker..." --filter "@fulfill402/buyer..."

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /app /app
COPY packages/contracts/src packages/contracts/src
COPY packages/db/src packages/db/src
COPY packages/db/migrations packages/db/migrations
COPY packages/payments/src packages/payments/src
COPY packages/report/src packages/report/src
COPY packages/runtime/src packages/runtime/src
COPY apps/api/src apps/api/src
COPY apps/worker/src apps/worker/src
COPY apps/buyer/src apps/buyer/src
COPY fixtures fixtures
COPY --from=build /app/apps/web/dist apps/web/dist
# The buyer's named volume is initialized from this directory, so it starts owned by the node user.
RUN mkdir -p /var/lib/fulfill402/buyer && chown node:node /var/lib/fulfill402/buyer && chmod 700 /var/lib/fulfill402/buyer
USER node
CMD ["node", "apps/api/src/main.ts"]
