# Presence server for Gamla Stan. Build from the workspace root:
#   docker build -f apps/server/Dockerfile -t gamlastan-server .
#   docker run -p 4100:4100 -v gamlastan-data:/data gamlastan-server
# The SQLite file (accounts, sessions) lives in /data: mount a volume or it goes with the container.
FROM node:22-alpine

WORKDIR /app

# pnpm via corepack, pinned by the root package.json "packageManager" field.
RUN corepack enable

# Workspace manifests first so the dependency layer caches across source changes.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/protocol/package.json packages/protocol/
COPY apps/server/package.json apps/server/

# Install only the server and what it depends on (the protocol package).
RUN pnpm install --frozen-lockfile --filter server...

# Sources. The protocol package resolves to its TS source; tsx runs it directly.
COPY packages/protocol packages/protocol
COPY apps/server apps/server

ENV NODE_ENV=production
ENV PORT=4100
ENV DATA_DIR=/data
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 4100

CMD ["pnpm", "--filter", "server", "start"]
