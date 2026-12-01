# syntax=docker/dockerfile:1
# Multi-target image for the Node services. Build context: repository root.
#   --target api      Core API
#   --target worker   Background worker
#   --target migrate  One-shot `prisma migrate deploy`

FROM node:24-bookworm-slim AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /repo

# ---- dependencies (cached unless manifests change) ----
FROM base AS deps
COPY package.json package-lock.json ./
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/observability/package.json packages/observability/
COPY packages/configuration/package.json packages/configuration/
COPY packages/crypto/package.json packages/crypto/
COPY packages/detection/package.json packages/detection/
COPY packages/search/package.json packages/search/
COPY packages/api-contracts/package.json packages/api-contracts/
COPY packages/integration-sdk/package.json packages/integration-sdk/
COPY packages/entitlements/package.json packages/entitlements/
COPY packages/billing/package.json packages/billing/
COPY database/package.json database/
COPY integrations/forgejo/package.json integrations/forgejo/
COPY integrations/splunk/package.json integrations/splunk/
COPY integrations/cortex-xsiam/package.json integrations/cortex-xsiam/
COPY integrations/catalog/package.json integrations/catalog/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
# Lifecycle scripts are disabled for supply-chain safety; Prisma engines are
# fetched explicitly by `prisma generate` below.
RUN npm ci --ignore-scripts --no-audit --no-fund

# ---- build ----
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared-types packages/shared-types
COPY packages/observability packages/observability
COPY packages/configuration packages/configuration
COPY packages/crypto packages/crypto
COPY packages/detection packages/detection
COPY packages/search packages/search
COPY packages/api-contracts packages/api-contracts
COPY packages/integration-sdk packages/integration-sdk
COPY packages/entitlements packages/entitlements
COPY packages/billing packages/billing
COPY database database
COPY integrations/forgejo integrations/forgejo
COPY integrations/splunk integrations/splunk
COPY integrations/cortex-xsiam integrations/cortex-xsiam
COPY integrations/catalog integrations/catalog
COPY apps/api apps/api
COPY apps/worker apps/worker
RUN npm run prisma:generate \
 && npm run build \
 && npm prune --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm run prisma:generate

# ---- runtime base: production deps + compiled output only ----
FROM base AS runtime
ENV NODE_ENV=production \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1
# Package managers are build-time tools: removing them from the runtime image
# shrinks the attack surface and drops their bundled dependencies (Trivy, Phase 7).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY --from=build --chown=root:root /repo/node_modules ./node_modules
COPY --from=build --chown=root:root /repo/package.json ./
COPY --from=build --chown=root:root /repo/packages/shared-types/package.json packages/shared-types/
COPY --from=build --chown=root:root /repo/packages/shared-types/dist packages/shared-types/dist
COPY --from=build --chown=root:root /repo/packages/observability/package.json packages/observability/
COPY --from=build --chown=root:root /repo/packages/observability/dist packages/observability/dist
COPY --from=build --chown=root:root /repo/packages/configuration/package.json packages/configuration/
COPY --from=build --chown=root:root /repo/packages/configuration/dist packages/configuration/dist
COPY --from=build --chown=root:root /repo/packages/crypto/package.json packages/crypto/
COPY --from=build --chown=root:root /repo/packages/crypto/dist packages/crypto/dist
COPY --from=build --chown=root:root /repo/packages/detection/package.json packages/detection/
COPY --from=build --chown=root:root /repo/packages/detection/dist packages/detection/dist
COPY --from=build --chown=root:root /repo/packages/search/package.json packages/search/
COPY --from=build --chown=root:root /repo/packages/search/dist packages/search/dist
COPY --from=build --chown=root:root /repo/packages/api-contracts/package.json packages/api-contracts/
COPY --from=build --chown=root:root /repo/packages/api-contracts/dist packages/api-contracts/dist
COPY --from=build --chown=root:root /repo/packages/integration-sdk/package.json packages/integration-sdk/
COPY --from=build --chown=root:root /repo/packages/integration-sdk/dist packages/integration-sdk/dist
COPY --from=build --chown=root:root /repo/packages/entitlements/package.json packages/entitlements/
COPY --from=build --chown=root:root /repo/packages/entitlements/dist packages/entitlements/dist
COPY --from=build --chown=root:root /repo/packages/billing/package.json packages/billing/
COPY --from=build --chown=root:root /repo/packages/billing/dist packages/billing/dist
COPY --from=build --chown=root:root /repo/integrations/forgejo/package.json integrations/forgejo/
COPY --from=build --chown=root:root /repo/integrations/forgejo/dist integrations/forgejo/dist
COPY --from=build --chown=root:root /repo/integrations/splunk/package.json integrations/splunk/
COPY --from=build --chown=root:root /repo/integrations/splunk/dist integrations/splunk/dist
COPY --from=build --chown=root:root /repo/integrations/cortex-xsiam/package.json integrations/cortex-xsiam/
COPY --from=build --chown=root:root /repo/integrations/cortex-xsiam/dist integrations/cortex-xsiam/dist
COPY --from=build --chown=root:root /repo/integrations/catalog/package.json integrations/catalog/
COPY --from=build --chown=root:root /repo/integrations/catalog/dist integrations/catalog/dist
COPY --from=build --chown=root:root /repo/database/package.json /repo/database/prisma.config.ts database/
COPY --from=build --chown=root:root /repo/database/dist database/dist
COPY --from=build --chown=root:root /repo/database/prisma database/prisma
COPY --from=build --chown=root:root /repo/database/migrations database/migrations
COPY --from=build --chown=root:root /repo/database/seeds database/seeds
# Files are root-owned and read-only for the runtime user.
USER node

FROM runtime AS api
COPY --from=build --chown=root:root /repo/apps/api/package.json apps/api/
COPY --from=build --chown=root:root /repo/apps/api/dist apps/api/dist
EXPOSE 3000
CMD ["node", "--enable-source-maps", "apps/api/dist/main.js"]

# Connector gateway (ADR-0016): same build, mTLS listener for agents.
FROM runtime AS connector-gateway
COPY --from=build --chown=root:root /repo/apps/api/package.json apps/api/
COPY --from=build --chown=root:root /repo/apps/api/dist apps/api/dist
EXPOSE 8443
CMD ["node", "--enable-source-maps", "apps/api/dist/connector-gateway/main.js"]

FROM runtime AS worker
COPY --from=build --chown=root:root /repo/apps/worker/package.json apps/worker/
COPY --from=build --chown=root:root /repo/apps/worker/dist apps/worker/dist
EXPOSE 3001
CMD ["node", "--enable-source-maps", "apps/worker/dist/main.js"]

FROM runtime AS migrate
WORKDIR /repo/database
# Migrations, then idempotent reference data (MITRE ATT&CK catalogue).
CMD ["sh", "-c", "/repo/node_modules/.bin/prisma migrate deploy && node dist/seed.js"]
