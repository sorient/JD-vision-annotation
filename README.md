# JD-vision-annotation

内网自托管的**中小型视觉标注平台**：图像分类、目标检测（框）、多边形分割、画笔掩码；含小团队审核流与 COCO / YOLO 导出。  
技术栈：Vue3 + Express + Prisma + **MariaDB**。  
**推荐部署方式：Docker Compose**（目标机只需 Docker，不必再装 Node / MariaDB）。

## 文档（真相源）

| 文档 | 说明 |
|------|------|
| [`docs/软件设计说明.md`](docs/软件设计说明.md) | 架构、API、数据模型、状态机 |
| [`docs/软件操作SOP.md`](docs/软件操作SOP.md) | 安装、启停、操作与排障 |
| [`docs/superpowers/specs/schema.sql`](docs/superpowers/specs/schema.sql) | MariaDB DDL 参考 |

## Git：什么提交 / 什么不提交

**须提交**：`server/`、`client/` 源码、`docs/`、`scripts/`、根与 client 的 `package.json` / lock、`Dockerfile`、`docker-compose.yml`、`.env.example`、`.env.docker.example`、`.cursor/rules/`。

**勿提交**（`.gitignore` 已忽略）：

| 路径 | 说明 |
|------|------|
| `node_modules/` | npm 依赖 |
| `uploads/` | 图片与掩码运行时数据 |
| `client/dist/` | 前端构建产物 |
| `dist-release/` | Docker 离线发布包输出 |
| `.env` | 密钥与数据库连接 |
| `.vscode/` `.idea/` | 编辑器本地配置 |

## 生产部署（Docker，推荐）

目标机器**只需安装 Docker**（含 Compose 插件），无需 Node / MariaDB。

### 首次部署（完整包）

```bash
# 开发机
bash scripts/pack.sh --full
# → dist-release/jd-vision-annotation.tar.gz

# 目标机
tar -xzf jd-vision-annotation.tar.gz && cd jd-vision-annotation
bash deploy.sh
```

### 日常改代码（精简包，约几百 KB）

```bash
# 开发机
bash scripts/pack.sh --slim
# → 同样是 dist-release/jd-vision-annotation.tar.gz

# 目标机（须已完整部署过；可覆盖同名目录）
tar -xzf jd-vision-annotation.tar.gz && cd jd-vision-annotation
bash deploy.sh
```

依赖变更用 `--app-only` / `--full`。源码树本机：`bash scripts/deploy.sh`（或 `up`）。

```bash
docker compose logs -f app
docker compose down            # 保留数据卷
```

| 脚本 | 用途 |
|------|------|
| `pack.sh --slim/--full/--app-only` | 开发机打包 |
| `deploy.sh` | 目标机安装/热更新；源码树本机构建启动 |
| `dev.sh` | 本地 `npm run dev` |
| `docker-entrypoint.sh` | 容器内启动（勿手工跑） |

## 本地开发（可选）

```bash
cp .env.example .env
docker compose up -d db       # 仅起数据库时，请临时打开 compose 中 db 的 ports
npm install && npm --prefix client install
npm run db:setup
npm run dev                   # API :3000 + UI :5173
```

默认账号见 [`docs/软件操作SOP.md`](docs/软件操作SOP.md)。

## 目录

```
client/              Vue3 + Vite + Konva
server/              Express API + Prisma
Dockerfile           应用镜像（含前端构建产物）
docker-compose.yml   app + MariaDB
scripts/             pack.sh · deploy.sh · docker-entrypoint.sh · dev.sh
docs/                设计说明 · SOP · schema
uploads/             开发时本地上传目录（生产用 volume）
```
