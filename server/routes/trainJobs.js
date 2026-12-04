const express = require('express');
const path = require('path');
const fs = require('fs');
const { prisma } = require('../lib/prisma');
const { authRequired, requireRoles } = require('../middleware/auth');
const { UPLOAD_ROOT, trainArtifactDir } = require('../lib/paths');
const { enqueueJob, requestCancel } = require('../lib/trainRunner');

const router = express.Router();
const canTrain = requireRoles('admin', 'manager');
const canDelete = requireRoles('admin');

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

function parseJson(raw, fallback) {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw ?? fallback;
  } catch {
    return fallback;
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

router.use(authRequired);

router.get('/', async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
  const [total, rows] = await Promise.all([
    prisma.trainJob.count(),
    prisma.trainJob.findMany({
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

  const busy = await prisma.trainJob.count({
    where: { nodeId: nid, status: { in: ['pending', 'syncing', 'running', 'cancelling'] } },
  });
  if (busy) return res.status(400).json({ error: '该训练机忙碌中，请等待当前任务结束' });

  const ds = await prisma.dataset.findUnique({
    where: { id: did },
    include: { _count: { select: { items: true } } },
  });
  if (!ds) return res.status(404).json({ error: '数据集不存在' });
  if (!ds._count.items) return res.status(400).json({ error: '数据集为空' });

  const p = {
    model: String(params?.model || 'yolo11n.pt'),
    epochs: Math.min(1000, Math.max(1, Number(params?.epochs) || 100)),
    imgsz: Math.min(1280, Math.max(32, Number(params?.imgsz) || 640)),
    batch: Math.min(128, Math.max(1, Number(params?.batch) || 16)),
    // device 由远端 train.py 自动选 GPU，不接受前端指定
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
  try {
    const artDir = trainArtifactDir(id);
    fs.rmSync(artDir, { recursive: true, force: true });
  } catch {
    /* ignore missing dir */
  }
  await prisma.trainJob.delete({ where: { id } });
  return res.json({ ok: true, id });
});

router.get('/:id/artifact', async (req, res) => {
  const id = Number(req.params.id);
  const j = await prisma.trainJob.findUnique({ where: { id } });
  if (!j) return res.status(404).json({ error: '任务不存在' });
  if (!j.artifactPath) return res.status(404).json({ error: '暂无权重文件' });
  const abs = path.join(UPLOAD_ROOT, j.artifactPath);
  if (!fs.existsSync(abs)) return res.status(404).json({ error: '权重文件不存在' });
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="job-${id}-best.pt"`);
  return fs.createReadStream(abs).pipe(res);
});

module.exports = router;
