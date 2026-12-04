#!/usr/bin/env bash
# 开发机打包
#   --full       app + mariadb 完整离线包（首次）
#   --app-only   仅 app 镜像
#   --slim       仅 server + client/dist（日常，通常 <2MB）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

APP_IMAGE="${APP_IMAGE:-jd-vision-annotation:0.1.0}"
DB_IMAGE="${DB_IMAGE:-mariadb:11}"
OUT_DIR="${OUT_DIR:-$ROOT/dist-release}"
PKG_NAME="jd-vision-annotation"
MODE=full

log() { echo "[pack] $*"; }
die() { echo "[pack] ERROR: $*" >&2; exit 1; }

for arg in "$@"; do
  case "$arg" in
    --full) MODE=full ;;
    --app-only) MODE=app-only ;;
    --slim) MODE=slim ;;
    -h|--help)
      cat <<'EOF'
用法: bash scripts/pack.sh [--slim|--app-only|--full]

  --slim      精简包（server + 前端 dist）→ 目标机 bash deploy.sh
  --app-only  仅 app 镜像（目标机已有 mariadb）
  --full      默认；app + mariadb 首次离线包

产出统一为: dist-release/jd-vision-annotation.tar.gz
目标机统一: tar -xzf … && cd jd-vision-annotation && bash deploy.sh
EOF
      exit 0
      ;;
    *) die "未知参数: $arg（见 --help）" ;;
  esac
done

command -v docker >/dev/null || die "未找到 docker"

# 打包前清空输出目录（仅允许仓库内 dist-release，避免误删）
OUT_DIR="$(cd "$(dirname "$OUT_DIR")" && pwd)/$(basename "$OUT_DIR")"
case "$OUT_DIR" in
  "$ROOT/dist-release"|*/dist-release)
    mkdir -p "$OUT_DIR"
    log "清空 $OUT_DIR ..."
    find "$OUT_DIR" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
    ;;
  *)
    die "拒绝清空非 dist-release 目录: $OUT_DIR（请使用默认或 …/dist-release）"
    ;;
esac

finish_archive() {
  local PKG_DIR="$1"
  local kind="$2"
  local ARCHIVE="$OUT_DIR/${PKG_NAME}.tar.gz"
  tar -C "$OUT_DIR" -czf "$ARCHIVE" "$PKG_NAME"
  rm -rf "$PKG_DIR"
  log "完成（${kind}）：$ARCHIVE （$(du -h "$ARCHIVE" | awk '{print $1}')）"
  log "目标机：tar -xzf jd-vision-annotation.tar.gz && cd jd-vision-annotation && bash deploy.sh"
}

pack_slim() {
  local PKG_DIR="$OUT_DIR/$PKG_NAME"
  rm -rf "$PKG_DIR"
  mkdir -p "$PKG_DIR/client" "$PKG_DIR/server"

  log "构建前端..."
  if [[ -d client/node_modules ]]; then
    npm --prefix client run build
    cp -a client/dist "$PKG_DIR/client/dist"
  else
    log "无 client/node_modules，用 Docker 抽出 dist..."
    docker compose version >/dev/null 2>&1 || die "需要 docker compose"
    docker compose build app
    local cid
    cid="$(docker create "$APP_IMAGE")"
    docker cp "$cid:/app/client/dist" "$PKG_DIR/client/dist"
    docker rm "$cid" >/dev/null
  fi

  cp -a server/. "$PKG_DIR/server/"
  rm -rf "$PKG_DIR/server/node_modules" \
    "$PKG_DIR/server/prisma/"*.db \
    "$PKG_DIR/server/prisma/"*.db-journal 2>/dev/null || true

  # 训练入口脚本随精简包更新（否则容器内仍是旧镜像里的 train-bundle）
  if [[ -d train-bundle ]]; then
    cp -a train-bundle "$PKG_DIR/train-bundle"
  fi

  cp package.json "$PKG_DIR/"
  cp scripts/deploy.sh "$PKG_DIR/deploy.sh"
  cp scripts/docker-entrypoint.sh "$PKG_DIR/docker-entrypoint.sh"
  chmod +x "$PKG_DIR/deploy.sh" "$PKG_DIR/docker-entrypoint.sh"

  cat > "$PKG_DIR/README-部署说明.txt" <<'EOF'
精简更新包 — 目标机须已完整部署过
  tar -xzf jd-vision-annotation.tar.gz
  cd jd-vision-annotation && bash deploy.sh
含：server、client/dist、train-bundle（训练机脚本）
若改了 npm 依赖 / 基础镜像：改用 bash scripts/pack.sh --app-only 或 --full
EOF

  finish_archive "$PKG_DIR" "精简"
}

# 阿里云等 mirror 常 403；确保本机有 node:22-bookworm-slim 后再 --pull=false 构建
ensure_node_bases() {
  if docker image inspect node:22-bookworm-slim >/dev/null 2>&1; then
    log "已有本地 node:22-bookworm-slim"
    return 0
  fi
  log "本机缺少 node:22-bookworm-slim，尝试备用源..."
  local m
  for m in \
    docker.m.daocloud.io/library \
    docker.1ms.run/library \
    dockerproxy.net/library; do
    log "尝试 $m/node:22-bookworm-slim ..."
    if docker pull "$m/node:22-bookworm-slim"; then
      docker tag "$m/node:22-bookworm-slim" node:22-bookworm-slim
      log "已标记为 node:22-bookworm-slim"
      return 0
    fi
  done
  die "无法拉取 node:22-bookworm-slim（Registry Mirror 可能 403）。请更换 Docker 镜像加速地址后重试"
}

pack_image() {
  docker compose version >/dev/null 2>&1 || die "需要 docker compose"

  local PKG_DIR="$OUT_DIR/$PKG_NAME"
  rm -rf "$PKG_DIR"
  mkdir -p "$PKG_DIR"

  ensure_node_bases
  log "构建 $APP_IMAGE（--pull=false，不走坏掉的 mirror 元数据）..."
  docker compose build --pull=false app

  local SAVE_IMAGES=("$APP_IMAGE")
  if [[ "$MODE" == "full" ]]; then
    if ! docker image inspect "$DB_IMAGE" >/dev/null 2>&1; then
      log "拉取 $DB_IMAGE ..."
      docker pull "$DB_IMAGE"
    fi
    SAVE_IMAGES+=("$DB_IMAGE")
  else
    log "--app-only：不含 mariadb"
  fi

  log "导出 images.tar.gz ..."
  docker save "${SAVE_IMAGES[@]}" | gzip -9 > "$PKG_DIR/images.tar.gz"

  cp docker-compose.yml .env.docker.example "$PKG_DIR/"
  cp scripts/deploy.sh "$PKG_DIR/deploy.sh"
  chmod +x "$PKG_DIR/deploy.sh"

  cat > "$PKG_DIR/README-部署说明.txt" <<'EOF'
完整离线包（端口 8088）
  tar -xzf jd-vision-annotation.tar.gz
  cd jd-vision-annotation && bash deploy.sh
日常改代码: bash scripts/pack.sh --slim
EOF

  finish_archive "$PKG_DIR" "$MODE"
}

case "$MODE" in
  slim) pack_slim ;;
  full|app-only) pack_image ;;
  *) die "内部错误 MODE=$MODE" ;;
esac
