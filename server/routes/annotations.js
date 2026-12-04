const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { randomUUID } = require('crypto');
const { prisma } = require('../lib/prisma');
const { authRequired, requireRoles } = require('../middleware/auth');
const { ensureDir, projectMaskDir, UPLOAD_ROOT } = require('../lib/paths');

const router = express.Router();

const maskUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

function parseGeometry(raw) {
  if (raw == null) return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function serializeAnnotation(a) {
  return {
    ...a,
    geometry: parseGeometry(a.geometry),
  };
}

router.use(authRequired);

router.get('/images/:imageId', async (req, res) => {
  const imageId = Number(req.params.imageId);
  const image = await prisma.image.findUnique({
    where: { id: imageId },
    include: {
      project: {
        include: {
          labelGroup: { include: { labels: { orderBy: { id: 'asc' } } } },
        },
      },
      annotations: { include: { label: true }, orderBy: { id: 'asc' } },
      assignedTo: { select: { id: true, username: true } },
      reviewedBy: { select: { id: true, username: true } },
    },
  });
  if (!image) return res.status(404).json({ error: '图片不存在' });
  const labels = image.project.labelGroup?.labels || [];
  return res.json({
    ...image,
    project: {
      ...image.project,
      tools: JSON.parse(image.project.tools || '[]'),
      labels,
    },
    annotations: image.annotations.map(serializeAnnotation),
  });
});

router.put('/images/:imageId/annotations', requireRoles('admin', 'annotator'), async (req, res) => {
  const imageId = Number(req.params.imageId);
  const image = await prisma.image.findUnique({ where: { id: imageId } });
  if (!image) return res.status(404).json({ error: '图片不存在' });
  if (image.status === 'approved') {
    return res.status(400).json({ error: '已通过审核，不可编辑（需管理员 reopen 后才能改）' });
  }
  if (image.status === 'submitted' && req.user.role !== 'admin') {
    return res.status(400).json({ error: '当前状态不可编辑，请等待审核或被打回' });
  }

  const items = Array.isArray(req.body?.annotations) ? req.body.annotations : [];
  const result = await prisma.$transaction(async (tx) => {
    await tx.annotation.deleteMany({ where: { imageId } });
    const created = [];
    for (const item of items) {
      if (!item.type) continue;
      const geometry = item.geometry != null ? JSON.stringify(item.geometry) : '{}';
      const row = await tx.annotation.create({
        data: {
          imageId,
          type: item.type,
          labelId: item.labelId || null,
          userId: req.user.id,
          geometry,
          maskPath: item.maskPath || null,
        },
        include: { label: true },
      });
      created.push(row);
    }
    const nextStatus =
      image.status === 'pending' || image.status === 'rejected' ? 'in_progress' : image.status;
    const updated = await tx.image.update({
      where: { id: imageId },
      data: {
        status: nextStatus,
        assignedToId: image.assignedToId || req.user.id,
      },
    });
    return { annotations: created, image: updated };
  });

  return res.json({
    image: result.image,
    annotations: result.annotations.map(serializeAnnotation),
  });
});

router.post(
  '/images/:imageId/masks',
  requireRoles('admin', 'annotator'),
  maskUpload.single('mask'),
  async (req, res) => {
    const imageId = Number(req.params.imageId);
    const image = await prisma.image.findUnique({ where: { id: imageId } });
    if (!image) return res.status(404).json({ error: '图片不存在' });
    if (image.status === 'approved') {
      return res.status(400).json({ error: '已通过审核，不可编辑' });
    }
    if (!req.file) return res.status(400).json({ error: '缺少 mask 文件' });

    const dir = ensureDir(projectMaskDir(image.projectId));
    const filename = `${imageId}-${randomUUID().slice(0, 8)}.png`;
    const abs = path.join(dir, filename);
    fs.writeFileSync(abs, req.file.buffer);
    const maskPath = path.posix.join('projects', String(image.projectId), 'masks', filename);
    return res.status(201).json({ maskPath, url: `/uploads/${maskPath}` });
  }
);

router.post('/images/:imageId/submit', requireRoles('admin', 'annotator'), async (req, res) => {
  const imageId = Number(req.params.imageId);
  const image = await prisma.image.findUnique({ where: { id: imageId } });
  if (!image) return res.status(404).json({ error: '图片不存在' });
  if (!['in_progress', 'rejected', 'pending'].includes(image.status)) {
    return res.status(400).json({ error: '当前状态不可提交' });
  }
  const updated = await prisma.image.update({
    where: { id: imageId },
    data: {
      status: 'submitted',
      assignedToId: image.assignedToId || req.user.id,
      rejectReason: null,
    },
  });
  return res.json(updated);
});

router.post('/images/:imageId/approve', requireRoles('admin', 'manager', 'reviewer'), async (req, res) => {
  // 审核：系统管理员（旧 manager/reviewer 兼容）
  const imageId = Number(req.params.imageId);
  const updated = await prisma.image.update({
    where: { id: imageId },
    data: {
      status: 'approved',
      reviewedById: req.user.id,
      rejectReason: null,
    },
  });
  return res.json(updated);
});

router.post('/images/:imageId/reject', requireRoles('admin', 'manager', 'reviewer'), async (req, res) => {
  const imageId = Number(req.params.imageId);
  const reason = req.body?.reason || '需要修改';
  const updated = await prisma.image.update({
    where: { id: imageId },
    data: {
      status: 'rejected',
      reviewedById: req.user.id,
      rejectReason: reason,
    },
  });
  return res.json(updated);
});

/** 撤回已提交：回到可编辑（审核前） */
router.post(
  '/images/:imageId/withdraw',
  requireRoles('admin', 'manager', 'annotator'),
  async (req, res) => {
    const imageId = Number(req.params.imageId);
    const image = await prisma.image.findUnique({ where: { id: imageId } });
    if (!image) return res.status(404).json({ error: '图片不存在' });
    if (image.status !== 'submitted') {
      return res.status(400).json({ error: '仅已提交(submitted)状态可撤回' });
    }
    if (
      req.user.role === 'annotator' &&
      image.assignedToId &&
      image.assignedToId !== req.user.id
    ) {
      return res.status(403).json({ error: '只能撤回自己负责的标注' });
    }
    const updated = await prisma.image.update({
      where: { id: imageId },
      data: { status: 'in_progress', rejectReason: null },
    });
    return res.json(updated);
  }
);

/** 管理员强制重开（含已通过） */
router.post('/images/:imageId/reopen', requireRoles('admin'), async (req, res) => {
  const imageId = Number(req.params.imageId);
  const updated = await prisma.image.update({
    where: { id: imageId },
    data: { status: 'in_progress', rejectReason: null },
  });
  return res.json(updated);
});

module.exports = router;
