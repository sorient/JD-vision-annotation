const express = require('express');
const path = require('path');
const fs = require('fs');
const { randomUUID } = require('crypto');
const { prisma } = require('../lib/prisma');
const { authRequired, requireRoles } = require('../middleware/auth');
const {
  UPLOAD_ROOT,
  ensureDir,
  datasetImageDir,
  datasetMaskDir,
} = require('../lib/paths');
const { streamExport, parseGeometry } = require('../lib/exportFormats');

const router = express.Router();
const canWrite = requireRoles('admin', 'manager'); // manager：旧角色兼容
const canDelete = requireRoles('admin');

function parseJson(raw, fallback) {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw ?? fallback;
  } catch {
    return fallback;
  }
}

router.use(authRequired);

router.get('/', async (_req, res) => {
  const list = await prisma.dataset.findMany({
    orderBy: { id: 'desc' },
    include: {
      labelGroup: { select: { id: true, name: true } },
      _count: { select: { items: true } },
    },
  });
  return res.json(list);
});

router.post('/', canWrite, async (req, res) => {
  const { name, description } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: '数据集名称必填' });
  }
  const ds = await prisma.dataset.create({
    data: {
      name: String(name).trim(),
      description: description ? String(description).trim() : null,
    },
  });
  ensureDir(datasetImageDir(ds.id));
  ensureDir(datasetMaskDir(ds.id));
  return res.status(201).json(ds);
});

router.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize) || 50));

  const ds = await prisma.dataset.findUnique({
    where: { id },
    include: {
      labelGroup: { include: { labels: { orderBy: { id: 'asc' } } } },
      _count: { select: { items: true } },
    },
  });
  if (!ds) return res.status(404).json({ error: '数据集不存在' });

  const [total, rawItems] = await Promise.all([
    prisma.datasetItem.count({ where: { datasetId: id } }),
    prisma.datasetItem.findMany({
      where: { datasetId: id },
      orderBy: { id: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  return res.json({
    ...ds,
    items: rawItems.map((it) => ({
      ...it,
      annotations: parseJson(it.annotationsJson, []),
    })),
    total,
    page,
    pageSize,
  });
});

router.patch('/:id', canWrite, async (req, res) => {
  const id = Number(req.params.id);
  const { name, description } = req.body || {};
  const data = {};
  if (name !== undefined) {
    if (!String(name).trim()) return res.status(400).json({ error: '名称不能为空' });
    data.name = String(name).trim();
  }
  if (description !== undefined) {
    data.description = description ? String(description).trim() : null;
  }
  if (!Object.keys(data).length) return res.status(400).json({ error: '无更新内容' });
  try {
    const ds = await prisma.dataset.update({ where: { id }, data });
    return res.json(ds);
  } catch {
    return res.status(404).json({ error: '数据集不存在' });
  }
});

router.delete('/:id', canDelete, async (req, res) => {
  const id = Number(req.params.id);
  try {
    await prisma.dataset.delete({ where: { id } });
    // 尽力清理文件
    const dir = path.join(UPLOAD_ROOT, 'datasets', String(id));
    fs.rmSync(dir, { recursive: true, force: true });
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: '数据集不存在' });
  }
});

router.post('/:id/items', canWrite, async (req, res) => {
  const datasetId = Number(req.params.id);
  const { imageIds, force } = req.body || {};
  const ids = Array.isArray(imageIds) ? imageIds.map(Number).filter(Number.isFinite) : [];
  if (!ids.length) return res.status(400).json({ error: '请选择图片' });

  const useForce = Boolean(force);
  if (useForce && !['admin', 'manager'].includes(req.user.role)) {
    return res.status(403).json({ error: '仅系统管理员可强制加入非通过状态的图片' });
  }

  const dataset = await prisma.dataset.findUnique({ where: { id: datasetId } });
  if (!dataset) return res.status(404).json({ error: '数据集不存在' });

  const images = await prisma.image.findMany({
    where: { id: { in: ids } },
    include: {
      annotations: true,
      project: { select: { id: true, labelGroupId: true } },
    },
  });
  if (!images.length) return res.status(400).json({ error: '未找到所选图片' });

  const errors = [];
  const added = [];

  for (const img of images) {
    if (!useForce && img.status !== 'approved') {
      errors.push({ imageId: img.id, error: '仅已通过(approved)可入集，或勾选强制加入' });
      continue;
    }
    const groupId = img.project.labelGroupId;
    if (dataset.labelGroupId && dataset.labelGroupId !== groupId) {
      errors.push({ imageId: img.id, error: '与数据集已锁定的标签组不一致' });
      continue;
    }

    const existing = await prisma.datasetItem.findFirst({
      where: { datasetId, sourceImageId: img.id },
    });
    if (existing) {
      errors.push({ imageId: img.id, error: '已在数据集中' });
      continue;
    }

    // 锁定标签组
    if (!dataset.labelGroupId) {
      await prisma.dataset.update({
        where: { id: datasetId },
        data: { labelGroupId: groupId },
      });
      dataset.labelGroupId = groupId;
    }

    ensureDir(datasetImageDir(datasetId));
    ensureDir(datasetMaskDir(datasetId));

    const ext = path.extname(img.filename) || '.jpg';
    const newFilename = `${randomUUID()}${ext}`;
    const relImagePath = path.join('datasets', String(datasetId), 'images', newFilename);
    const absSrc = path.join(UPLOAD_ROOT, img.path);
    const absDst = path.join(UPLOAD_ROOT, relImagePath);
    if (!fs.existsSync(absSrc)) {
      errors.push({ imageId: img.id, error: '源图片文件缺失' });
      continue;
    }
    fs.copyFileSync(absSrc, absDst);

    const snapAnns = [];
    for (const ann of img.annotations) {
      let maskPath = ann.maskPath || null;
      if (ann.type === 'brush' && ann.maskPath) {
        const srcMask = path.join(UPLOAD_ROOT, ann.maskPath);
        if (fs.existsSync(srcMask)) {
          const maskName = `${randomUUID()}${path.extname(ann.maskPath) || '.png'}`;
          const relMask = path.join('datasets', String(datasetId), 'masks', maskName);
          fs.copyFileSync(srcMask, path.join(UPLOAD_ROOT, relMask));
          maskPath = relMask.replace(/\\/g, '/');
        }
      }
      snapAnns.push({
        type: ann.type,
        labelId: ann.labelId,
        geometry: parseGeometry(ann.geometry),
        maskPath,
      });
    }

    const item = await prisma.datasetItem.create({
      data: {
        datasetId,
        sourceImageId: img.id,
        sourceProjectId: img.projectId,
        imagePath: relImagePath.replace(/\\/g, '/'),
        filename: newFilename,
        originalName: img.originalName,
        width: img.width,
        height: img.height,
        annotationsJson: JSON.stringify(snapAnns),
      },
    });
    added.push(item);
  }

  return res.status(201).json({
    added: added.length,
    items: added,
    errors,
  });
});

router.delete('/:id/items/:itemId', canWrite, async (req, res) => {
  const datasetId = Number(req.params.id);
  const itemId = Number(req.params.itemId);
  const item = await prisma.datasetItem.findFirst({ where: { id: itemId, datasetId } });
  if (!item) return res.status(404).json({ error: '条目不存在' });

  const anns = parseJson(item.annotationsJson, []);
  try {
    fs.unlinkSync(path.join(UPLOAD_ROOT, item.imagePath));
  } catch {
    /* ignore */
  }
  for (const a of anns) {
    if (a.maskPath) {
      try {
        fs.unlinkSync(path.join(UPLOAD_ROOT, a.maskPath));
      } catch {
        /* ignore */
      }
    }
  }
  await prisma.datasetItem.delete({ where: { id: itemId } });
  return res.json({ ok: true });
});

router.get('/:id/export', async (req, res) => {
  const id = Number(req.params.id);
  const format = String(req.query.format || 'coco').toLowerCase();
  const ds = await prisma.dataset.findUnique({
    where: { id },
    include: {
      labelGroup: { include: { labels: { orderBy: { id: 'asc' } } } },
      items: { orderBy: { id: 'asc' } },
    },
  });
  if (!ds) return res.status(404).json({ error: '数据集不存在' });
  if (!ds.items.length) return res.status(400).json({ error: '数据集为空，无法导出' });

  const labels = ds.labelGroup?.labels || [];
  const images = ds.items.map((it) => ({
    id: it.id,
    filename: it.filename,
    originalName: it.originalName,
    width: it.width,
    height: it.height,
    path: it.imagePath,
    status: 'approved',
    annotations: parseJson(it.annotationsJson, []),
  }));

  return streamExport({
    labels,
    images,
    format,
    title: ds.name,
    res,
    downloadBase: `dataset-${id}`,
  });
});

module.exports = router;
