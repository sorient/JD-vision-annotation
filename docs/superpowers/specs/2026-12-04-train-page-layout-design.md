# 训练页布局 / 任务分页删除 — 设计

| 项 | 内容 |
|----|------|
| 日期 | 2026-12-04 |
| 状态 | 已批准（方案 A） |
| 范围 | TrainView + `/api/train/jobs` |

## 决策

- **布局 A**：「训练任务」= 工具条（新建→抽屉）+ 分页任务表 + 选中行下方监控；「训练机」仍独立 Tab。
- **删除**：仅 `role===admin`；仅 `succeeded|failed|cancelled`；确认后删 DB + 本地 `train-artifacts/{id}/`。
- **分页**：`GET /train/jobs?page&pageSize` → `{ items, total, page, pageSize }`，默认 pageSize=20。
- **列表瘦身**：列表不返回 `logTail`；选中任务再 `GET /train/jobs/:id` 拉详情（含日志），轮询时同步刷新选中详情。

## 非目标

- 不改训练机 Tab 核心逻辑（可做轻微样式对齐）。
- 不删除远端 `~/AItrain/runs`（与删节点一致：不卸远端）。
