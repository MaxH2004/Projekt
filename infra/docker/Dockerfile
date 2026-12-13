# syntax=docker/dockerfile:1.7
# One build, four images. Build from the repository root:
#   docker build -f infra/docker/Dockerfile --target api -t hv-api .
#   docker build -f infra/docker/Dockerfile --target web -t hv-web .
#   docker build -f infra/docker/Dockerfile --target worker -t hv-worker .
#   docker build -f infra/docker/Dockerfile --target migrate -t hv-migrate .
# Behind a TLS-intercepting proxy, pass its CA as a build secret:
#   --secret id=ca,src=/path/to/ca.pem

FROM node:22-bookworm-slim AS base
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

FROM base AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/integrations/package.json packages/integrations/
COPY packages/pdf-templates/package.json packages/pdf-templates/
COPY packages/settlement-engine/package.json packages/settlement-engine/
COPY packages/ui/package.json packages/ui/
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    corepack install && pnpm install --frozen-lockfile
COPY . .
RUN pnpm build
# Isolate each runtime package with only its production dependencies and
# compiled files (declared in "files" of each package.json).
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    pnpm --filter @hv/api deploy --prod --legacy /prod/api && \
    pnpm --filter @hv/worker deploy --prod --legacy /prod/worker && \
    pnpm --filter @hv/db deploy --prod --legacy /prod/migrate

# Runtime images run as the unprivileged "node" user and carry only production
# dependencies and compiled code.
FROM base AS runtime
ENV NODE_ENV=production
USER node

FROM runtime AS api
COPY --from=build --chown=node:node /prod/api /app/apps/api
# Operational scripts (backup upload, bucket checks) run inside the api image
# and import ../../packages/integrations/dist/index.js.
COPY --from=build --chown=node:node \
    /app/infra/scripts/upload-backup.mjs \
    /app/infra/scripts/check-object-storage.mjs \
    /app/infra/scripts/apply-bucket-lifecycle.mjs \
    /app/infra/scripts/
# Uploaded files when FILE_STORAGE=local; mount a volume here. Created as
# root, owned by the user the API runs as, so a fresh volume is writable.
USER root
RUN mkdir -p /data/files /app/packages && \
    ln -s /app/apps/api/node_modules/@hv/integrations /app/packages/integrations && \
    chown node:node /data/files /app/packages
USER node
WORKDIR /app/apps/api
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT??3001)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/main.js"]

FROM runtime AS worker
COPY --from=build --chown=node:node /prod/worker /app/apps/worker
WORKDIR /app/apps/worker
CMD ["node", "dist/main.js"]

# Migrations run once per deployment as the schema owner, before the API starts.
FROM runtime AS migrate
COPY --from=build --chown=node:node /prod/migrate /app/packages/db
WORKDIR /app/packages/db
CMD ["node", "dist/cli.js"]

FROM runtime AS web
COPY --from=build --chown=node:node /app/apps/web/.next/standalone /app
COPY --from=build --chown=node:node /app/apps/web/.next/static /app/apps/web/.next/static
COPY --from=build --chown=node:node /app/apps/web/public /app/apps/web/public
WORKDIR /app/apps/web
EXPOSE 3000
ENV HOSTNAME=0.0.0.0 PORT=3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT??3000)+'/login').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.js"]
