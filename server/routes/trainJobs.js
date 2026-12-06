const express = require('express');
const path = require('path');
const fs = require('fs');
const { prisma } = require('../lib/prisma');
const { authRequired, requireRoles } = require('../middleware/auth');
const { UPLOAD_ROOT, trainArtifactDir } = require('../lib/paths');
const { enqueueJob, requestCancel } = require('../lib/trainRunner');
const {
  parseJson,
  normalizeGpuParams,
  nodeGpuCapacity,
  sumUsedGpuSlots,
} = require('../lib/gpuSlots');

const router = express.Router();
const canTrain = requireRoles('admin', 'manager');
const canDelete = requireRoles('admin');

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);
const ACTIVE = ['pending', 'syncing', 'running', 'cancelling'];

function removeArtifactDir(id) {
  try {
    fs.rmSync(trainArtifactDir(id), { recursive: true, force: true });
  } catch {
    /* ignore missing dir */
  }
}

function serializeJob(j, { includeLog = true } = {}) {
  const out = {
    id: j.id,
    nodeId: j.nodeId,
    datasetId: j.datasetId,
    createdById: j.createdById,
    status: j.status,
    params: parseJson(j.paramsJson, {}),
    progress: parseJson(j.progressJson, null),
    artifactPath: j.artifactPath,
    error: j.error,
    archivedAt: j.archivedAt || null,
    archiveNote: j.archiveNote || null,
    archived: Boolean(j.archivedAt),
    startedAt: j.startedAt,
    finishedAt: j.finishedAt,
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
    node: j.node
      ? {
          id: j.node.id,
          name: j.node.name,
          host: j.node.host,
          status: j.node.status,
        }
      : undefined,
    datasetName: j.datasetName,
  };
  if (includeLog) out.logTail = j.logTail;
  return out;
}

async function attachDatasetNames(jobs) {
  const dsIds = [...new Set(jobs.map((j) => j.datasetId))];
  const datasets = dsIds.length
    ? await prisma.dataset.findMany({
        where: { id: { in: dsIds } },
        select: { id: true, name: true },
      })
    : [];
  const nameById = Object.fromEntries(datasets.map((d) => [d.id, d.name]));
  return jobs.map((j) => ({
    ...j,
    datasetName: nameById[j.datasetId] || `#${j.datasetId}`,
  }));
}

function buildListWhere(query) {
  const where = {};
  const archived = String(query.archived ?? 'all').toLowerCase();
  if (archived === '0' || archived === 'false') {
    where.archivedAt = null;
  } else if (archived === '1' || archived === 'true') {
    where.archivedAt = { not: null };
  }
  // archived=all / 缺省 → 不按归档过滤

  const statusRaw = query.status;
  if (statusRaw != null && String(statusRaw).trim() !== '' && String(statusRaw) !== 'all') {
    const s = String(statusRaw).trim();
    if (s === 'active') {
      where.status = { in: ACTIVE };
    } else if (TERMINAL.has(s) || ACTIVE.includes(s)) {
      where.status = s;
    }
  }
  return where;
}

router.use(authRequired);

router.get('/', async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
  const where = buildListWhere(req.query);
  const [total, rows] = await Promise.all([
    prisma.trainJob.count({ where }),
    prisma.trainJob.findMany({
      where,
      orderBy: { id: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { node: true },
    }),
  ]);
  const jobs = await attachDatasetNames(rows);
  return res.json({
    items: jobs.map((j) => serializeJob(j, { includeLog: false })),
    total,
    page,
    pageSize,
  });
});

router.post('/batch-delete', canDelete, async (req, res) => {
  const ids = Array.isArray(req.body?.ids)
    ? [...new Set(req.body.ids.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  if (!ids.length) return res.status(400).json({ error: '请选择要删除的任务' });

  const rows = await prisma.trainJob.findMany({ where: { id: { in: ids } } });
  if (rows.length !== ids.length) {
    return res.status(400).json({ error: '部分任务不存在，未删除任何记录' });
  }
  const nonTerminal = rows.filter((j) => !TERMINAL.has(j.status));
  if (nonTerminal.length) {
    return res.status(400).json({
      error: `任务 #${nonTerminal.map((j) => j.id).join(', #')} 尚未结束，整批未删除`,
    });
  }

  for (const j of rows) {
    removeArtifactDir(j.id);
  }
  await prisma.trainJob.deleteMany({ where: { id: { in: ids } } });
  return res.json({ ok: true, deleted: ids.length, ids });
});

router.post('/clear-unarchived', canDelete, async (req, res) => {
  const rows = await prisma.trainJob.findMany({
    where: {
      status: { in: [...TERMINAL] },
      archivedAt: null,
    },
    select: { id: true },
  });
  if (!rows.length) {
    return res.json({ ok: true, deleted: 0, ids: [] });
  }
  const ids = rows.map((r) => r.id);
  for (const id of ids) {
    removeArtifactDir(id);
  }
  await prisma.trainJob.deleteMany({ where: { id: { in: ids } } });
  return res.json({ ok: true, deleted: ids.length, ids });
});

/** 同 task+model 且已回收权重的历史任务，供续训选择 */
async function listWeightCandidates(task, model) {
  const taskNorm = String(task || 'detect').toLowerCase();
  const modelNorm = String(model || '').trim();
  const rows = await prisma.trainJob.findMany({
    where: { status: 'succeeded', artifactPath: { not: null } },
    orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
    take: 300,
    select: {
      id: true,
      datasetId: true,
      paramsJson: true,
      artifactPath: true,
      finishedAt: true,
      archivedAt: true,
      archiveNote: true,
    },
  });
  const matched = [];
  for (const j of rows) {
    const p = parseJson(j.paramsJson, {});
    const t = String(p.task || 'detect').toLowerCase();
    const m = String(p.model || '').trim();
    if (t !== taskNorm || m !== modelNorm) continue;
    const abs = path.join(UPLOAD_ROOT, j.artifactPath);
    if (!fs.existsSync(abs)) continue;
    matched.push(j);
  }
  const dsIds = [...new Set(matched.map((j) => j.datasetId))];
  const datasets = dsIds.length
    ? await prisma.dataset.findMany({
        where: { id: { in: dsIds } },
        select: { id: true, name: true },
      })
    : [];
  const nameById = Object.fromEntries(datasets.map((d) => [d.id, d.name]));
  const items = matched.map((j) => {
    const p = parseJson(j.paramsJson, {});
    return {
      id: j.id,
      datasetId: j.datasetId,
      datasetName: nameById[j.datasetId] || `#${j.datasetId}`,
      model: p.model,
      task: p.task || 'detect',
      finishedAt: j.finishedAt,
      archivedAt: j.archivedAt,
      archiveNote: j.archiveNote,
      label: `#${j.id} · ${nameById[j.datasetId] || '数据集' + j.datasetId}${
        j.archivedAt ? ' · 已归档' : ''
      }`,
    };
  });
  return { latest: items[0] || null, items };
}

router.get('/weight-candidates', async (req, res) => {
  const task = String(req.query.task || 'detect').toLowerCase();
  const model = String(req.query.model || '').trim();
  if (!model) return res.status(400).json({ error: '请指定 model' });
  const data = await listWeightCandidates(task, model);
  return res.json(data);
});

router.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const j = await prisma.trainJob.findUnique({ where: { id }, include: { node: true } });
  if (!j) return res.status(404).json({ error: '任务不存在' });
  const ds = await prisma.dataset.findUnique({
    where: { id: j.datasetId },
    select: { name: true },
  });
  return res.json(serializeJob({ ...j, datasetName: ds?.name }, { includeLog: true }));
});

router.post('/', canTrain, async (req, res) => {
  const { nodeId, datasetId, params } = req.body || {};
  const nid = Number(nodeId);
  const did = Number(datasetId);
  if (!nid || !did) return res.status(400).json({ error: '请选择训练机与数据集' });

  const node = await prisma.trainNode.findUnique({ where: { id: nid } });
  if (!node) return res.status(404).json({ error: '训练机不存在' });

  const ds = await prisma.dataset.findUnique({
    where: { id: did },
    include: { _count: { select: { items: true } } },
  });
  if (!ds) return res.status(404).json({ error: '数据集不存在' });
  if (!ds._count.items) return res.status(400).json({ error: '数据集为空' });

  const TASKS = new Set(['detect', 'segment', 'classify']);
  const taskRaw = String(params?.task || 'detect').toLowerCase();
  if (!TASKS.has(taskRaw)) {
    return res.status(400).json({ error: 'task 须为 detect / segment / classify' });
  }
  const defaultModel =
    taskRaw === 'segment' ? 'yolo11n-seg.pt' : taskRaw === 'classify' ? 'yolo11n-cls.pt' : 'yolo11n.pt';
  const model = String(params?.model || defaultModel).trim();
  const modelLower = model.toLowerCase();
  if (taskRaw === 'segment') {
    if (!modelLower.includes('-seg')) {
      return res.status(400).json({ error: '实例分割请选择 *-seg.pt 模型（如 yolo11n-seg.pt）' });
    }
  } else if (taskRaw === 'classify') {
    if (!modelLower.includes('-cls')) {
      return res.status(400).json({ error: '图像分类请选择 *-cls.pt 模型（如 yolo11n-cls.pt）' });
    }
  } else if (modelLower.includes('-seg') || modelLower.includes('-cls')) {
    return res.status(400).json({ error: '目标检测请使用检测权重（勿选 -seg / -cls）' });
  }

  const { gpuMode, gpuCount } = normalizeGpuParams(params);
  const capacity = nodeGpuCapacity(node);
  if (gpuCount > capacity) {
    return res.status(400).json({
      error: `该训练机仅 ${capacity} 张 GPU，无法分配 ${gpuCount} 卡`,
    });
  }
  const used = await sumUsedGpuSlots(prisma, nid);
  if (used + gpuCount > capacity) {
    return res.status(400).json({
      error: `GPU 卡槽不足：已用 ${used}/${capacity}，本任务需 ${gpuCount} 卡`,
    });
  }

  let weightSource = String(params?.weightSource || 'previous').toLowerCase();
  if (!['official', 'previous', 'job'].includes(weightSource)) {
    weightSource = 'previous';
  }
  let baseJobId = null;
  if (weightSource === 'official') {
    baseJobId = null;
  } else if (weightSource === 'job') {
    const bid = Number(params?.baseJobId);
    if (!bid) return res.status(400).json({ error: '请选择起始权重任务' });
    const base = await prisma.trainJob.findUnique({ where: { id: bid } });
    if (!base || base.status !== 'succeeded' || !base.artifactPath) {
      return res.status(400).json({ error: '起始权重任务无效或尚无权重' });
    }
    const bp = parseJson(base.paramsJson, {});
    if (String(bp.task || 'detect').toLowerCase() !== taskRaw || String(bp.model || '').trim() !== model) {
      return res.status(400).json({ error: '起始权重须与当前任务类型、网络结构一致' });
    }
    if (!fs.existsSync(path.join(UPLOAD_ROOT, base.artifactPath))) {
      return res.status(400).json({ error: '起始权重文件已丢失，请改选其它任务或官方预训练' });
    }
    baseJobId = bid;
  } else {
    // previous：同结构最近一次；没有则回退官方
    const { latest } = await listWeightCandidates(taskRaw, model);
    if (latest) {
      baseJobId = latest.id;
      weightSource = 'previous';
    } else {
      weightSource = 'official';
      baseJobId = null;
    }
  }

  const p = {
    task: taskRaw,
    model,
    epochs: Math.min(1000, Math.max(1, Number(params?.epochs) || 500)),
    imgsz: Math.min(1280, Math.max(32, Number(params?.imgsz) || 640)),
    batch: Math.min(128, Math.max(1, Number(params?.batch) || 16)),
    // device 由远端 train.py 按空闲显存自动选卡，不接受前端指定索引
    gpuMode,
    gpuCount,
    weightSource,
    baseJobId,
    valRatio: Math.min(0.5, Math.max(0, Number(params?.valRatio ?? 0.2))),
    seed: Math.max(0, Number(params?.seed) || 42),
    patience: Math.min(200, Math.max(0, Number(params?.patience ?? 50))),
    workers: Math.min(16, Math.max(0, Number(params?.workers ?? 4))),
  };

  const job = await prisma.trainJob.create({
    data: {
      nodeId: nid,
      datasetId: did,
      createdById: req.user?.id || null,
      status: 'pending',
      paramsJson: JSON.stringify(p),
    },
    include: { node: true },
  });

  enqueueJob(job.id);
  return res.status(201).json(serializeJob({ ...job, datasetName: ds.name }, { includeLog: true }));
});

router.post('/:id/archive', canTrain, async (req, res) => {
  const id = Number(req.params.id);
  const j = await prisma.trainJob.findUnique({ where: { id }, include: { node: true } });
  if (!j) return res.status(404).json({ error: '任务不存在' });
  if (j.status !== 'succeeded' || !j.artifactPath) {
    return res.status(400).json({ error: '仅训练成功且已回收权重的任务可归档' });
  }
  if (j.archivedAt) {
    return res.status(400).json({ error: '该任务已归档' });
  }
  const noteRaw = req.body?.note;
  const archiveNote =
    noteRaw == null || String(noteRaw).trim() === '' ? null : String(noteRaw).trim().slice(0, 4000);

  const updated = await prisma.trainJob.update({
    where: { id },
    data: { archivedAt: new Date(), archiveNote },
    include: { node: true },
  });
  const ds = await prisma.dataset.findUnique({
    where: { id: updated.datasetId },
    select: { name: true },
  });
  return res.json(serializeJob({ ...updated, datasetName: ds?.name }, { includeLog: true }));
});

router.post('/:id/unarchive', canTrain, async (req, res) => {
  const id = Number(req.params.id);
  const j = await prisma.trainJob.findUnique({ where: { id }, include: { node: true } });
  if (!j) return res.status(404).json({ error: '任务不存在' });
  if (!j.archivedAt) {
    return res.status(400).json({ error: '该任务未归档' });
  }
  const updated = await prisma.trainJob.update({
    where: { id },
    data: { archivedAt: null, archiveNote: null },
    include: { node: true },
  });
  const ds = await prisma.dataset.findUnique({
    where: { id: updated.datasetId },
    select: { name: true },
  });
  return res.json(serializeJob({ ...updated, datasetName: ds?.name }, { includeLog: true }));
});

router.post('/:id/cancel', canTrain, async (req, res) => {
  const id = Number(req.params.id);
  try {
    await requestCancel(id);
    const j = await prisma.trainJob.findUnique({ where: { id }, include: { node: true } });
    return res.json(serializeJob(j, { includeLog: true }));
  } catch (e) {
    return res.status(400).json({ error: e.message || '取消失败' });
  }
});

router.delete('/:id', canDelete, async (req, res) => {
  const id = Number(req.params.id);
  const j = await prisma.trainJob.findUnique({ where: { id } });
  if (!j) return res.status(404).json({ error: '任务不存在' });
  if (!TERMINAL.has(j.status)) {
    return res.status(400).json({
      error: '仅可删除已结束的任务（成功 / 失败 / 已取消）；进行中请先取消',
    });
  }
  removeArtifactDir(id);
  await prisma.trainJob.delete({ where: { id } });
  return res.json({ ok: true, id });
});

function artifactFilename(job) {
  const params = parseJson(job.paramsJson, {});
  const task = String(params.task || 'detect')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '');
  const model = String(params.model || 'model')
    .replace(/\.pt$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_');
  const safeTask = task || 'detect';
  const safeModel = model || 'model';
  return `job-${job.id}-${safeTask}-${safeModel}-best.pt`;
}

router.get('/:id/artifact', async (req, res) => {
  const id = Number(req.params.id);
  const j = await prisma.trainJob.findUnique({ where: { id } });
  if (!j) return res.status(404).json({ error: '任务不存在' });
  if (!j.artifactPath) return res.status(404).json({ error: '暂无权重文件' });
  const abs = path.join(UPLOAD_ROOT, j.artifactPath);
  if (!fs.existsSync(abs)) return res.status(404).json({ error: '权重文件不存在' });
  const filename = artifactFilename(j);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  return fs.createReadStream(abs).pipe(res);
});

module.exports = router;
