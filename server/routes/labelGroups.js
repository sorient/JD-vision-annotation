const express = require('express');
const { prisma } = require('../lib/prisma');
const { authRequired, requireRoles } = require('../middleware/auth');

const router = express.Router();
const canWrite = requireRoles('admin', 'manager');
const canDelete = requireRoles('admin');

router.use(authRequired);

router.get('/', async (_req, res) => {
  const list = await prisma.labelGroup.findMany({
    orderBy: { id: 'asc' },
    include: {
      _count: { select: { labels: true, projects: true } },
    },
  });
  return res.json(list);
});

router.post('/', canWrite, async (req, res) => {
  const { name, description } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: '标签组名称必填' });
  }
  try {
    const group = await prisma.labelGroup.create({
      data: {
        name: String(name).trim(),
        description: description ? String(description).trim() : null,
      },
    });
    return res.status(201).json(group);
  } catch (e) {
    if (e.code === 'P2002') return res.status(409).json({ error: '该标签组已存在' });
    return res.status(400).json({ error: e.message });
  }
});

router.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const group = await prisma.labelGroup.findUnique({
    where: { id },
    include: {
      labels: { orderBy: { id: 'asc' } },
      _count: { select: { projects: true } },
    },
  });
  if (!group) return res.status(404).json({ error: '标签组不存在' });
  return res.json(group);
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
    const group = await prisma.labelGroup.update({ where: { id }, data });
    return res.json(group);
  } catch (e) {
    if (e.code === 'P2002') return res.status(409).json({ error: '该标签组已存在' });
    return res.status(404).json({ error: '标签组不存在' });
  }
});

router.delete('/:id', canDelete, async (req, res) => {
  const id = Number(req.params.id);
  const used = await prisma.project.count({ where: { labelGroupId: id } });
  if (used > 0) {
    return res.status(400).json({ error: `有 ${used} 个项目正在引用，无法删除` });
  }
  try {
    await prisma.labelGroup.delete({ where: { id } });
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: '标签组不存在' });
  }
});

router.get('/:id/labels', async (req, res) => {
  const groupId = Number(req.params.id);
  const labels = await prisma.labelItem.findMany({
    where: { groupId },
    orderBy: { id: 'asc' },
  });
  return res.json(labels);
});

router.post('/:id/labels', canWrite, async (req, res) => {
  const groupId = Number(req.params.id);
  const { name, color } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: '标签名必填' });
  }
  const group = await prisma.labelGroup.findUnique({ where: { id: groupId } });
  if (!group) return res.status(404).json({ error: '标签组不存在' });
  try {
    const label = await prisma.labelItem.create({
      data: {
        groupId,
        name: String(name).trim(),
        color: color || '#3b82f6',
      },
    });
    return res.status(201).json(label);
  } catch (e) {
    if (e.code === 'P2002') return res.status(409).json({ error: '组内标签名已存在' });
    return res.status(400).json({ error: e.message });
  }
});

router.patch('/:id/labels/:labelId', canWrite, async (req, res) => {
  const groupId = Number(req.params.id);
  const labelId = Number(req.params.labelId);
  const { name, color } = req.body || {};
  const existing = await prisma.labelItem.findFirst({ where: { id: labelId, groupId } });
  if (!existing) return res.status(404).json({ error: '标签不存在' });
  const data = {};
  if (name !== undefined) {
    if (!String(name).trim()) return res.status(400).json({ error: '标签名不能为空' });
    data.name = String(name).trim();
  }
  if (color !== undefined) data.color = color;
  if (!Object.keys(data).length) return res.status(400).json({ error: '无更新内容' });
  try {
    const label = await prisma.labelItem.update({ where: { id: labelId }, data });
    return res.json(label);
  } catch (e) {
    if (e.code === 'P2002') return res.status(409).json({ error: '组内标签名已存在' });
    return res.status(400).json({ error: e.message });
  }
});

router.delete('/:id/labels/:labelId', canDelete, async (req, res) => {
  const groupId = Number(req.params.id);
  const labelId = Number(req.params.labelId);
  const existing = await prisma.labelItem.findFirst({ where: { id: labelId, groupId } });
  if (!existing) return res.status(404).json({ error: '标签不存在' });
  const used = await prisma.annotation.count({ where: { labelId } });
  if (used > 0) {
    return res.status(400).json({ error: `有 ${used} 条标注引用该标签，无法删除` });
  }
  await prisma.labelItem.delete({ where: { id: labelId } });
  return res.json({ ok: true });
});

module.exports = router;
