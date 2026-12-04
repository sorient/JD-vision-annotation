const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const sharp = require('sharp');
const { randomUUID } = require('crypto');
const { prisma } = require('../lib/prisma');
const { authRequired, requireRoles } = require('../middleware/auth');
const { ensureDir, projectImageDir } = require('../lib/paths');

const router = express.Router({ mergeParams: true });

function makeUpload(projectId) {
  const dir = ensureDir(projectImageDir(projectId));
  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, dir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
      cb(null, `${Date.now()}-${randomUUID().slice(0, 8)}${ext}`);
    },
  });
  return multer({
    storage,
    fileFilter: (_req, file, cb) => {
      if (!/\.(jpe?g|png|bmp|webp|gif)$/i.test(file.originalname)) {
        return cb(new Error('仅支持图片文件'));
      }
      return cb(null, true);
    },
    limits: { fileSize: 50 * 1024 * 1024 },
  });
}

router.use(authRequired);

router.get('/queue', async (req, res) => {
  const projectId = Number(req.params.projectId || req.params.id);
  const mode = req.query.mode || 'annotate';
  let where;
  if (mode === 'review') {
    where = { projectId, status: 'submitted' };
  } else {
    where = {
      projectId,
      status: { in: ['pending', 'in_progress', 'rejected'] },
      OR: [{ assignedToId: null }, { assignedToId: req.user.id }],
    };
  }
  const images = await prisma.image.findMany({
    where,
    orderBy: { id: 'asc' },
    take: 100,
    include: { _count: { select: { annotations: true } } },
  });
  return res.json(images);
});

router.get('/', async (req, res) => {
  const projectId = Number(req.params.projectId || req.params.id);
  const { status, assignedToId } = req.query;
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize) || 50));
  const where = { projectId };
  if (status) where.status = String(status);
  if (assignedToId) where.assignedToId = Number(assignedToId);

  // 标注页切图：仅返回 id 列表
  if (req.query.idsOnly === '1' || req.query.idsOnly === 'true') {
    const rows = await prisma.image.findMany({
      where,
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    return res.json({ ids: rows.map((r) => r.id), total: rows.length });
  }

  const include = {
    assignedTo: { select: { id: true, username: true } },
    reviewedBy: { select: { id: true, username: true } },
    _count: { select: { annotations: true } },
  };

  const [total, items] = await Promise.all([
    prisma.image.count({ where }),
    prisma.image.findMany({
      where,
      orderBy: { id: 'asc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include,
    }),
  ]);

  return res.json({ items, total, page, pageSize });
});

router.post('/', requireRoles('admin', 'annotator'), (req, res) => {
  const projectId = Number(req.params.projectId || req.params.id);
  const upload = makeUpload(projectId);
  upload.array('files', 200)(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.files?.length) return res.status(400).json({ error: '未选择文件' });
    const created = [];
    for (const file of req.files) {
      let width = 0;
      let height = 0;
      try {
        const meta = await sharp(file.path).metadata();
        width = meta.width || 0;
        height = meta.height || 0;
      } catch {
        /* keep 0 */
      }
      const rel = path.posix.join('projects', String(projectId), 'images', file.filename);
      const image = await prisma.image.create({
        data: {
          projectId,
          filename: file.filename,
          originalName: file.originalname,
          path: rel,
          width,
          height,
          assignedToId: req.user.role === 'annotator' ? req.user.id : null,
        },
      });
      created.push(image);
    }
    return res.status(201).json(created);
  });
});

module.exports = router;
