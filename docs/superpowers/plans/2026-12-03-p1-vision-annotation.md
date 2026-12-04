---
name: P1 Vision Annotation
overview: 基于现有 Express + Vue3 脚手架，打造内网自托管的中小型视觉标注平台：支持分类、检测框、多边形与画笔掩码，含小团队审核流与 COCO/YOLO 导出。
todos:
  - id: scaffold
    content: 搭建 server/Prisma/JWT/脚本与 client 路由壳
    status: completed
  - id: projects-upload
    content: 实现项目、标签、批量上传与图片列表
    status: completed
  - id: editor-cls-bbox
    content: 实现分类+bbox 标注工作台与保存回读
    status: completed
  - id: editor-poly-brush
    content: 实现多边形与画笔掩码（PNG 落盘）
    status: completed
  - id: review-stats
    content: 实现提交/审核流与进度统计
    status: completed
  - id: export-polish
    content: 实现 COCO/YOLO 导出与快捷键/自动保存打磨
    status: completed
  - id: docs-dual
    content: 对齐 JD-vision-device：撰写设计说明、操作SOP、schema.sql、Cursor规则与 README 索引
    status: completed
isProject: false
---

# P1 视觉标注平台实现计划

## 已锁定决策

- **任务**：图像分类 + 目标检测（bbox）+ 多边形分割 + 画笔掩码
- **部署**：内网自托管；图片与掩码落本地磁盘
- **协作**：小团队；角色为管理员 / 标注员 / 审核员；流程 `draft → submitted → approved | rejected`
- **导出**：COCO（框/多边形/掩码）+ YOLO（检测）；分类另导出 JSON/CSV
- **刻意不做（P2）**：视频/3D、内置训练、对象存储、众包一致性统计、SAM 预标注（仅预留 API 位）
- **数据库**：MariaDB（MySQL 协议）；Prisma `provider = "mysql"`；连接串走环境变量
- **文档规范**：对齐 [`JD-vision-device`](../JD-vision-device/)——双真相源手册 + 提交前强制同步

## 文档与运维约定（对齐 JD-vision-device）

与 device 仓一致，**README 只做入口索引**，长期真相源为两份中文手册；功能提交必须同 commit 更新文档。

**落地路径**

```
docs/软件设计说明.md          # 架构真相源
docs/软件操作SOP.md           # 安装/操作/排障
docs/superpowers/specs/schema.sql
docs/superpowers/specs/       # 后续特性 design
docs/superpowers/plans/       # 后续实现计划
.cursor/rules/update-design-doc-before-git.mdc
README.md                     # ## 文档（真相源）表格 + Git 提交边界
```

**《软件设计说明》章节模板**（照 device §1–13 裁剪为本产品）

1. 目标与范围（已实现 / 非目标）
2. 总体架构（部署与 Git 边界）
3. 目录结构
4. 前端设计
5. 后端设计（模块 + HTTP API）
6. 数据模型（对照 schema.sql）
7. 关键交互与状态机（标注/审核流）
8. 安全设计
9. 部署与运维（MariaDB、uploads、环境变量）
10. 标注与导出管线（bbox/polygon/brush/COCO/YOLO）
11. 扩展点（预标注 API 位等）
12. 文档与协作规范
13. 变更记录

文首：维护约定 callout + 元数据表（产品名 / 修订日 / 软件版本 / SOP 链接 / Schema）。

**《软件操作 SOP》章节模板**

1. 软件概述 → 2. 安装与启动（含依赖、勿提交路径）→ 3. 功能说明与操作步骤（按角色/页面）→ 4. 注意事项 → 5. 异常处理 → 6. 数据与备份（MariaDB + uploads）→ 7. 当前阶段限制 → 8. 变更与支持 → 9. SOP 变更记录

**Cursor 规则**：从 device 仓复制并改路径说明到 `.cursor/rules/update-design-doc-before-git.mdc`（`alwaysApply: true`）。

**写作节奏**：骨架阶段先建两份文档骨架与 schema；每完成一个可验收切片，同步改设计说明受影响章 + SOP 操作/排障 + 双方变更记录；最终 README 链到真相源。

## 方案选择（已选定）

对比后采用 **方案 A：Express 单体 + Vue3 + MariaDB + Canvas 自研编辑器**。

- **A（选定）**：沿用现有 [`package.json`](package.json) / [`client/`](client/)；Prisma + MariaDB；`vue-konva` 自研标注画布；本地 `uploads/`。匹配内网小团队与并发标注/审核。
- **B**：NestJS + 更重模块拆分——过度工程。
- **C**：二次封装 CVAT/Label Studio——依赖与定制成本高，不符合「自建中小平台」。

## 架构

```mermaid
flowchart TB
  VueApp[Vue3_SPA] --> Api[Express_API]
  Api --> Auth[JWT_RBAC]
  Api --> Db[(MariaDB_Prisma)]
  Api --> Disk[uploads_images_masks]
  VueApp --> Editor[Konva_Editor]
  Editor --> AnnApi[annotations_API]
  Api --> Export[COCO_YOLO_Export]
```

**目录（计划落地）**

- [`server/`](server/)：Express 入口、路由、Prisma、导出逻辑
- [`client/src/`](client/src/)：路由页面 + `components/editor/` 标注工作台
- [`uploads/`](uploads/)：`projects/{id}/images/`、`projects/{id}/masks/`
- 根目录 monorepo 脚本：`dev:server` / `dev:client`

## 数据模型（核心）

- **User**：`role = admin | annotator | reviewer`
- **Project**：名称、任务类型集合、状态
- **Label**：项目下类别（name/color）；分类与检测/分割共用 ontology
- **Image**：文件路径、宽高、状态（`pending | in_progress | submitted | approved | rejected`）、`assignedToId`、`reviewedById`、驳回备注
- **Annotation**：`type = classification | bbox | polygon | brush`；几何 JSON；可选 `maskPath`；`labelId`；版本/更新时间

几何约定：

- bbox：`{x,y,w,h}` 图像像素坐标
- polygon：`{points: number[]}` 即 `[x1,y1,...]`
- brush：落盘 PNG（透明底、实例或类别色）；库内保留笔触元数据可选，**以 mask 文件为准**
- classification：图级，一条或多条（先做单标签；多标签用多条 classification）

## Web 功能模块（P1）

| 模块 | 能力 |
|------|------|
| 账号 | 登录/登出；管理员建用户；JWT |
| 项目 | CRUD；配置启用的任务工具；标签管理 |
| 数据 | 批量上传图片；列表筛选（状态/分配人）；静态图访问 |
| 工作台 | 缩放平移、框/多边形/画笔/橡皮、类别选择、撤销、自动保存、上下张、快捷键 |
| 审核 | 标注员提交；审核员通过/打回；管理员可重开 |
| 进度 | 项目完成率、按人统计 |
| 导出 | 项目级导出 zip（COCO json + images；检测另可选 YOLO txt） |

## 前端页面

1. 登录
2. 项目列表 / 创建
3. 项目详情：标签、上传、成员进度、导出
4. 任务队列：待标 / 待审列表
5. **标注页**（核心）：左工具栏 + 画布 + 右实例列表与状态操作

编辑器实现要点：统一 `Annotation` 列表；工具切换不丢数据；画笔实时画到离屏 canvas 再导出 PNG 上传；多边形闭合与顶点编辑。

## 后端 API（摘要）

- `POST /api/auth/login`
- `CRUD /api/projects`、`/api/projects/:id/labels`
- `POST /api/projects/:id/images`（multer 批量）
- `GET /api/projects/:id/images`（筛选）
- `GET/PUT /api/images/:id/annotations`（整图替换或按条 upsert + 自动保存）
- `POST /api/images/:id/submit|approve|reject`
- `GET /api/projects/:id/stats`
- `GET /api/projects/:id/export?format=coco|yolo`

## 实施顺序（可验收切片）

1. **骨架 + 文档骨架**：server/Prisma（MariaDB）、JWT、CORS、uploads；建立 `docs/软件设计说明.md`、`docs/软件操作SOP.md`、`schema.sql`、Cursor 提交规则、README 真相源索引
2. **项目与上传**：项目/标签 CRUD + 图片批量上传与列表；同步更新设计说明数据模型/API 与 SOP 操作步骤
3. **分类 + bbox 编辑器**：最小闭环（标→存→读回）；更新设计说明状态机与 SOP 标注页
4. **多边形 + 画笔掩码**：mask 落盘与回显；更新导出相关设计与 SOP
5. **审核流与进度看板**：同步 SOP 审核员流程与排障
6. **COCO/YOLO 导出** + 快捷键/自动保存打磨；补齐设计说明导出章与 SOP 导出步骤
7. **种子管理员、安装/启动脚本说明收口**；双方变更记录与版本号对齐

## 技术选型细节

- DB：`prisma` + **MariaDB**（MySQL 兼容）；库名建议 `jd_vision`；开发/生产均用同一引擎，避免后期迁移
- 鉴权：`jsonwebtoken` + `bcryptjs`；路由中间件按角色鉴权
- 画布：`konva` + `vue-konva`
- 路由：`vue-router`；请求：`axios`
- 图像处理（导出/掩码尺寸）：`sharp`（服务端）
- 运维前提：本机或内网已有 MariaDB；用 `.env` 的 `DATABASE_URL` 连接（例：`mysql://user:pass@127.0.0.1:3306/jd_vision`）

## 验收标准

- 管理员可建项目、配标签、上传图片、建标注员/审核员
- 标注员能完成四类标注并提交；刷新不丢
- 审核员可通过/打回；打回后可改再提
- 导出 COCO 可被常见训练工具识别；YOLO 检测导出可用
- 纯内网、无外部云依赖；元数据落 MariaDB，图片/掩码仍在本地磁盘
- 存在与 device 同级的 `docs/软件设计说明.md`、`docs/软件操作SOP.md`、`schema.sql`、提交前文档同步规则；README 仅作入口且链接正确
