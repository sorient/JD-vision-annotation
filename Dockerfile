# ---- build client + prisma client ----
# 与 runtime 同用 slim，减少基础镜像拉取（国内 mirror 常 403）
FROM node:22-bookworm-slim AS build
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

# npm ci 时 Prisma postinstall 就会拉引擎；必须在安装前设置镜像，并允许重试（易 ECONNRESET）
ENV PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma \
    PRISMA_BINARIES_MIRROR=https://registry.npmmirror.com/-/binary/prisma \
    npm_config_registry=https://registry.npmmirror.com

COPY package.json package-lock.json ./
COPY client/package.json client/package-lock.json ./client/
RUN set -eux; \
  npm config set registry https://registry.npmmirror.com; \
  for i in 1 2 3 4 5; do \
    npm ci && break; \
    echo "npm ci failed (try $i), retrying in 8s..."; \
    rm -rf node_modules; \
    sleep 8; \
  done; \
  test -d node_modules; \
  for i in 1 2 3 4 5; do \
    npm --prefix client ci && break; \
    echo "client npm ci failed (try $i), retrying in 8s..."; \
    rm -rf client/node_modules; \
    sleep 8; \
  done; \
  test -d client/node_modules

COPY . .
RUN npx prisma generate --schema server/prisma/schema.prisma \
  && npm --prefix client run build \
  && npm prune --omit=dev \
  && node scripts/docker-slim-node-modules.js

# ---- runtime ----
FROM node:22-bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates openssh-client \
  && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server ./server
COPY --from=build /app/client/dist ./client/dist
COPY --from=build /app/train-bundle ./train-bundle
COPY scripts/docker-entrypoint.sh /docker-entrypoint.sh

RUN chmod +x /docker-entrypoint.sh \
  && mkdir -p /data/uploads /data/ssh

ENV NODE_ENV=production \
    PORT=3000 \
    UPLOAD_ROOT=/data/uploads \
    SSH_ROOT=/data/ssh

EXPOSE 3000
VOLUME ["/data/uploads", "/data/ssh"]

ENTRYPOINT ["/docker-entrypoint.sh"]
