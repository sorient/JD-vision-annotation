const express = require('express');
const { prisma } = require('../lib/prisma');
const { authRequired, requireRoles } = require('../middleware/auth');
const { ensureDir, projectImageDir, projectMaskDir } = require('../lib/paths');

const router = express.Router();
const ALLOWED_TOOLS = ['classification', 'bbox', 'polygon', 'brush'];

function parseTools(raw) {
  try {
    const tools = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(tools) ? tools.filter((t) => ALLOWED_TOOLS.includes(t)) : [];
  } catch {
    return [];
  }
}

function serializeProject(p) {
  if (!p) return p;
  const labels = p.labelGroup?.labels || p.labels || [];
  const { labelGroup, ...rest } = p;
  return {
    ...rest,
    tools: parseTools(p.tools),
    labels,
    labelGroup: labelGroup
      ? {
          id: labelGroup.id,
          name: labelGroup.name,
          description: labelGroup.description,
        }
      : null,
    labelCount: labels.length,
  };
}

const labelGroupInclude = {
  labelGroup: {
    include: { labels: { orderBy: { id: 'asc' } } },
  },
};

router.use(authRequired);

router.get('/', async (_req, res) => {
  const list = await prisma.project.findMany({
    orderBy: { id: 'desc' },
    include: {
      ...labelGroupInclude,
      _count: { select: { images: true } },
    },
  });
  return res.json(
    list.map((p) => {
      const s = serializeProject(p);
      return {
        ...s,
        _count: {
          images: p._count?.images ?? 0,
          labels: s.labels.length,
        },
      };
    })
  );
});

router.post('/', requireRoles('admin', 'manager'), async (req, res) => {
  const { name, description, tools, labelGroupId } = req.body || {};
  if (!name) return res.status(400).json({ error: '项目名称必填' });
  const gid = Number(labelGroupId);
  if (!Number.isFinite(gid)) {
    return res.status(400).json({ error: '请选择标签组' });
  }
  const group = await prisma.labelGroup.findUnique({ where: { id: gid } });
  if (!group) return res.status(400).json({ error: '标签组不存在' });

  const toolList = parseTools(tools?.length ? tools : ALLOWED_TOOLS);
  const project = await prisma.project.create({
    data: {
      name,
      description: description || null,
      tools: JSON.stringify(toolList.length ? toolList : ALLOWED_TOOLS),
      labelGroupId: gid,
    },
    include: labelGroupInclude,
  });
  ensureDir(projectImageDir(project.id));
  ensureDir(projectMaskDir(project.id));
  return res.status(201).json(serializeProject(project));
});

router.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const project = await prisma.project.findUnique({
    where: { id },
    include: {
      ...labelGroupInclude,
      _count: { select: { images: true } },
    },
  });
  if (!project) return res.status(404).json({ error: '项目不存在' });
  return res.json(serializeProject(project));
});

router.patch('/:id', requireRoles('admin', 'manager'), async (req, res) => {
  const id = Number(req.params.id);
  const { name, description, tools, labelGroupId } = req.body || {};
  const data = {};
  if (name !== undefined) data.name = name;
  if (description !== undefined) data.description = description;
  if (tools !== undefined) data.tools = JSON.stringify(parseTools(tools));
  if (labelGroupId !== undefined) {
    const gid = Number(labelGroupId);
    if (!Number.isFinite(gid)) return res.status(400).json({ error: '标签组无效' });
    const group = await prisma.labelGroup.findUnique({ where: { id: gid } });
    if (!group) return res.status(400).json({ error: '标签组不存在' });
    data.labelGroupId = gid;
  }
  try {
    const project = await prisma.project.update({
      where: { id },
      data,
      include: labelGroupInclude,
    });
    return res.json(serializeProject(project));
  } catch {
    return res.status(404).json({ error: '项目不存在' });
  }
});

router.delete('/:id', requireRoles('admin'), async (req, res) => {
  const id = Number(req.params.id);
  try {
    await prisma.project.delete({ where: { id } });
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: '项目不存在' });
  }
});

router.get('/:id/labels', async (req, res) => {
  const id = Number(req.params.id);
  const project = await prisma.project.findUnique({
    where: { id },
    include: { labelGroup: { include: { labels: { orderBy: { id: 'asc' } } } } },
  });
  if (!project) return res.status(404).json({ error: '项目不存在' });
  return res.json(project.labelGroup?.labels || []);
});

router.get('/:id/stats', async (req, res) => {
  const projectId = Number(req.params.id);
  const images = await prisma.image.findMany({
    where: { projectId },
    select: { status: true, assignedToId: true, assignedTo: { select: { id: true, username: true } } },
  });
  const byStatus = {
    pending: 0,
    in_progress: 0,
    submitted: 0,
    approved: 0,
    rejected: 0,
  };
  const byUser = {};
  for (const img of images) {
    byStatus[img.status] = (byStatus[img.status] || 0) + 1;
    if (img.assignedTo) {
      const key = img.assignedTo.username;
      byUser[key] = byUser[key] || { username: key, userId: img.assignedTo.id, total: 0, approved: 0, submitted: 0 };
      byUser[key].total += 1;
      if (img.status === 'approved') byUser[key].approved += 1;
      if (img.status === 'submitted') byUser[key].submitted += 1;
    }
  }
  const total = images.length;
  const approved = byStatus.approved;
  return res.json({
    total,
    approved,
    completionRate: total ? Number(((approved / total) * 100).toFixed(1)) : 0,
    byStatus,
    byUser: Object.values(byUser),
  });
});

module.exports = router;
