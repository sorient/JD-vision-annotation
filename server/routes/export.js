const express = require('express');
const { prisma } = require('../lib/prisma');
const { authRequired } = require('../middleware/auth');
const { streamExport } = require('../lib/exportFormats');

const router = express.Router({ mergeParams: true });
// parent mount: /api/projects/:id/export

router.use(authRequired);

router.get('/', async (req, res) => {
  const projectId = Number(req.params.projectId || req.params.id);
  const format = String(req.query.format || 'coco').toLowerCase();
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: {
      labelGroup: { include: { labels: { orderBy: { id: 'asc' } } } },
      images: {
        include: { annotations: true },
        orderBy: { id: 'asc' },
      },
    },
  });
  if (!project) return res.status(404).json({ error: '项目不存在' });
  const labels = project.labelGroup?.labels || [];
  const images = project.images.map((img) => ({
    id: img.id,
    filename: img.filename,
    originalName: img.originalName,
    width: img.width,
    height: img.height,
    path: img.path,
    status: img.status,
    annotations: img.annotations,
  }));

  return streamExport({
    labels,
    images,
    format,
    title: project.name,
    res,
    downloadBase: `project-${projectId}`,
  });
});

module.exports = router;
