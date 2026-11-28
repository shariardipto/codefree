# syntax=docker/dockerfile:1
# Codefree self-host image (doc/09-hosting.md, self-host). Build from the repo root:
#   docker build -f deploy/docker/Dockerfile -t codefree-server .
FROM node:22-bookworm-slim AS build
WORKDIR /repo
RUN npm install -g pnpm@12.23.0
COPY . .
RUN pnpm install --frozen-lockfile --filter "@codefree/api..." --filter "@codefree/web..." \
 && pnpm --filter @codefree/api build:node \
 && pnpm --filter @codefree/web build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=8787 \
    CODEFREE_DB=/data/codefree.db CODEFREE_MIGRATIONS=/app/migrations CODEFREE_WEB_DIR=/app/web
COPY --from=build /repo/apps/api/dist/ ./
COPY --from=build /repo/apps/web/dist/ ./web/
RUN npm install --omit=dev --no-save --no-audit --no-fund better-sqlite3@13.2.0 \
 && mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.mjs"]
