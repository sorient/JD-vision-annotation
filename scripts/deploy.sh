#!/usr/bin/env bash
# 统一部署入口（自动识别场景）
#   up       源码树：compose up --build
#   install  完整包：load 镜像并启动
#   update   精简包：热更新 server + client/dist
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
if [[ -f "$HERE/docker-compose.yml" || (-d "$HERE/server" && -d "$HERE/client") ]]; then
  ROOT="$HERE"
elif [[ -f "$HERE/../docker-compose.yml" ]]; then
  ROOT="$(cd "$HERE/.." && pwd)"
else
  ROOT="$HERE"
fi
cd "$ROOT"

CONTAINER="${CONTAINER:-jd-vision-annotation-app}"
DEFAULT_APP_PORT=8088

log() { echo "[deploy] $*"; }
die() { echo "[deploy] ERROR: $*" >&2; exit 1; }

usage() {
  cat <<'EOF'
用法: bash deploy.sh [up|install|update]
      bash scripts/deploy.sh […]   # 在仓库内

省略子命令时自动判断：
  · 有 images.tar.gz           → install
  · 有 server + client/dist    → update（精简包）
  · 有 Dockerfile              → up

环境变量：
  APP_PORT=9080     覆盖端口（默认 ${DEFAULT_APP_PORT:-8088}）
  CONTAINER=名      update 默认 jd-vision-annotation-app
EOF
}

ensure_docker() {
  command -v docker >/dev/null || die "未安装 Docker"
}

wait_health() {
  local port="${1:-8088}"
  log "等待健康检查 http://127.0.0.1:${port}/api/health ..."
  local ok=0
  for _ in $(seq 1 60); do
    if curl -fsS "http://127.0.0.1:${port}/api/health" >/dev/null 2>&1; then
      ok=1
      break
    fi
    sleep 2
  done
  if [[ "$ok" -eq 1 ]]; then
    log "成功：http://<本机IP>:${port}"
    return 0
  fi
  log "健康检查未通过。查看：docker logs -f $CONTAINER 或 docker compose logs -f app"
  return 1
}

read_app_port() {
  local port="$DEFAULT_APP_PORT"
  if [[ -f .env ]] && grep -q '^APP_PORT=' .env; then
    port="$(grep -E '^APP_PORT=' .env | tail -1 | cut -d= -f2- | tr -d '\r')"
  fi
  echo "${port:-$DEFAULT_APP_PORT}"
}

# 强制 8088（旧 .env 里的 8080 一律覆盖；仅当启动前已 export/传入 APP_PORT 时才改端口）
ensure_app_port() {
  local port="${APP_PORT:-$DEFAULT_APP_PORT}"
  if [[ ! -f .env ]]; then
    if [[ -f .env.docker.example ]]; then
      cp .env.docker.example .env
    else
      touch .env
    fi
  fi
  if grep -q '^APP_PORT=' .env 2>/dev/null; then
    sed -i "s/^APP_PORT=.*/APP_PORT=${port}/" .env
  else
    echo "APP_PORT=${port}" >> .env
  fi
  sed -i 's/\r$//' .env
  # 同步改 compose 端口映射，避免旧包 docker-compose.yml 仍写 8080
  if [[ -f docker-compose.yml ]]; then
    sed -i -E 's/- "[0-9]+:3000"/- "'"${port}"':3000"/' docker-compose.yml
    sed -i -E 's/- "\$\{APP_PORT(:-[0-9]+)?\}:3000"/- "'"${port}"':3000"/' docker-compose.yml
    sed -i -E 's/- \$\{APP_PORT(:-[0-9]+)?\}:3000/- "'"${port}"':3000"/' docker-compose.yml
  fi
  export APP_PORT="$port"
  log "部署端口固定为 ${port}（已写入 .env 与 docker-compose.yml）"
}

pids_on_port() {
  local p="$1" out=""
  if command -v ss >/dev/null 2>&1; then
    out="$(ss -lptn "sport = :${p}" 2>/dev/null | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | sort -u || true)"
  fi
  if [[ -z "$out" ]] && command -v lsof >/dev/null 2>&1; then
    out="$(lsof -t -iTCP:"${p}" -sTCP:LISTEN 2>/dev/null || true)"
  fi
  # fuser：WSL 上常能打到 docker-proxy
  if [[ -z "$out" ]] && command -v fuser >/dev/null 2>&1; then
    out="$(fuser "${p}/tcp" 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9]+$' | sort -u || true)"
  fi
  echo "$out"
}

kill_port() {
  local p="$1" ids pid
  ids="$(pids_on_port "$p")"
  [[ -n "$ids" ]] || return 0
  for pid in $ids; do
    log "  结束占用 :${p} 的进程 pid=$pid"
    kill "$pid" >/dev/null 2>&1 || true
  done
  sleep 0.8
  ids="$(pids_on_port "$p")"
  for pid in $ids; do
    kill -9 "$pid" >/dev/null 2>&1 || true
  done
}

# 完整部署前清理：compose、容器名、占用端口的容器与宿主机进程
# 不删 volume（库 / 上传数据保留）
cleanup_previous_deploy() {
  local port c
  port="$(read_app_port)"
  log "清理旧部署（容器 / 端口；数据卷保留）..."

  if [[ -f docker-compose.yml ]] && docker compose version >/dev/null 2>&1; then
    docker compose down --remove-orphans >/dev/null 2>&1 || true
  fi

  while IFS= read -r c; do
    [[ -n "$c" ]] || continue
    log "  删除容器 $(docker inspect -f '{{.Name}}' "$c" 2>/dev/null | sed 's#^/##' || echo "$c")"
    docker rm -f "$c" >/dev/null 2>&1 || true
  done < <(
    {
      docker ps -aq --filter "name=jd-vision-annotation"
      docker ps -aq --filter "publish=${port}"
      docker ps -aq --filter "publish=8088"
      docker ps -aq --filter "publish=8080"
      docker ps -aq --filter "publish=3306"
    } 2>/dev/null | sort -u
  )

  kill_port "$port"
  kill_port 8088
  kill_port 8080
  kill_port 3306

  # 给 WSL/docker-proxy 一点时间释放端口
  sleep 2

  if [[ -n "$(pids_on_port "$port")" ]]; then
    log "  警告：:${port} 仍被占用。可换端口：APP_PORT=9080 bash deploy.sh"
    log "  或在 Windows/WSL 查：ss -lptn 'sport = :${port}'"
  fi
}

compose_up() {
  local extra=("$@") err rc
  ensure_app_port
  set +e
  err="$(APP_PORT="$APP_PORT" docker compose up -d "${extra[@]}" 2>&1)"
  rc=$?
  set -e
  printf '%s\n' "$err"
  if [[ "$rc" -eq 0 ]]; then
    return 0
  fi
  if printf '%s\n' "$err" | grep -qiE 'address already in use|external connectivity|port is already allocated'; then
    log "端口仍冲突，再清理一次并重试..."
    cleanup_previous_deploy
    ensure_app_port
    APP_PORT="$APP_PORT" docker compose up -d "${extra[@]}"
    return $?
  fi
  return "$rc"
}

cmd_up() {
  ensure_docker
  docker compose version >/dev/null 2>&1 || die "未安装 Docker Compose"
  if [[ ! -f .env && -f .env.docker.example ]]; then
    cp .env.docker.example .env
    log "已生成 .env，请修改 JWT_SECRET / 密码"
  fi
  ensure_app_port
  cleanup_previous_deploy
  compose_up --build
  wait_health "$(read_app_port)" || die "启动后健康检查失败"
  docker compose ps
}

cmd_install() {
  ensure_docker
  docker compose version >/dev/null 2>&1 || die "未安装 Docker Compose"
  [[ -f docker-compose.yml ]] || die "缺少 docker-compose.yml"

  if [[ ! -f .env ]]; then
    [[ -f .env.docker.example ]] || die "缺少 .env 与 .env.docker.example"
    cp .env.docker.example .env
    log "已生成 .env，请尽快改 JWT_SECRET / 密码"
  fi
  ensure_app_port

  if [[ -f images.tar.gz ]]; then
    log "加载 images.tar.gz ..."
    gunzip -c images.tar.gz | docker load
  elif [[ -f images.tar ]]; then
    docker load -i images.tar
  else
    die "未找到 images.tar.gz"
  fi

  cleanup_previous_deploy
  log "启动..."
  compose_up
  wait_health "$(read_app_port)" || die "启动后健康检查失败"
  docker compose ps
}

cmd_update() {
  ensure_docker
  [[ -d server && -d client/dist ]] || die "精简包需含 server/ 与 client/dist/"

  if ! docker inspect "$CONTAINER" >/dev/null 2>&1; then
    die "找不到容器 $CONTAINER（先完整部署，或 CONTAINER=名 bash deploy.sh update）"
  fi

  # 若在 restarting/exited，先停稳再拷，避免拷进崩溃循环的容器
  local state
  state="$(docker inspect -f '{{.State.Status}}' "$CONTAINER")"
  if [[ "$state" != "running" ]]; then
    log "容器状态=$state，先 stop 再更新..."
    docker stop "$CONTAINER" >/dev/null 2>&1 || true
  else
    log "暂停容器以便同步文件..."
    docker stop "$CONTAINER" >/dev/null
  fi

  log "同步 server/、client/dist/ → $CONTAINER"
  docker cp "$ROOT/server/." "$CONTAINER:/app/server/"
  docker cp "$ROOT/client/dist/." "$CONTAINER:/app/client/dist/"
  if [[ -d "$ROOT/train-bundle" ]]; then
    log "同步 train-bundle/ → $CONTAINER:/app/train-bundle/"
    docker cp "$ROOT/train-bundle/." "$CONTAINER:/app/train-bundle/"
  else
    log "警告：包内无 train-bundle/，远端训练脚本可能仍是旧版"
  fi
  if [[ -f "$ROOT/docker-entrypoint.sh" ]]; then
    log "同步 docker-entrypoint.sh"
    docker cp "$ROOT/docker-entrypoint.sh" "$CONTAINER:/docker-entrypoint.sh"
    docker exec "$CONTAINER" chmod +x /docker-entrypoint.sh >/dev/null 2>&1 || true
  fi

  log "启动容器（entrypoint 会 prisma generate + 迁移 + db push）..."
  docker start "$CONTAINER" >/dev/null

  local port
  port="$(read_app_port)"
  if docker port "$CONTAINER" 3000 >/dev/null 2>&1; then
    port="$(docker port "$CONTAINER" 3000 | head -1 | sed -E 's/.*:([0-9]+)$/\1/' || echo "$port")"
  fi

  if ! wait_health "$port"; then
    log "最近日志："
    docker logs --tail 80 "$CONTAINER" 2>&1 || true
    die "热更新后服务未就绪。若改了依赖请改用 pack.sh --app-only/--full"
  fi
}

detect_mode() {
  if [[ -f images.tar.gz || -f images.tar ]]; then
    echo install
  elif [[ -d server && -d client/dist && ! -f Dockerfile ]]; then
    echo update
  elif [[ -f Dockerfile ]]; then
    echo up
  elif [[ -d server && -d client/dist ]]; then
    echo update
  else
    die "无法识别场景（见 --help）"
  fi
}

MODE="${1:-}"
case "$MODE" in
  -h|--help) usage; exit 0 ;;
  up|install|update) ;;
  "") MODE="$(detect_mode)"; log "自动模式：$MODE" ;;
  *) die "未知参数: $MODE（见 --help）" ;;
esac

case "$MODE" in
  up) cmd_up ;;
  install) cmd_install ;;
  update) cmd_update ;;
esac
