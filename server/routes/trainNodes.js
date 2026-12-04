const express = require('express');
const { prisma } = require('../lib/prisma');
const { authRequired, requireRoles } = require('../middleware/auth');
const {
  bootstrapNode,
  syncTrainBundle,
  ensureRemotePythonDeps,
  testNodeConnection,
  fetchNodeMetrics,
} = require('../lib/sshTrain');

const router = express.Router();
const canAdmin = requireRoles('admin', 'manager');

function parseMeta(raw) {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

function serializeNode(n, { runningJobId } = {}) {
  return {
    id: n.id,
    name: n.name,
    host: n.host,
    port: n.port,
    username: n.username,
    remoteDir: n.remoteDir,
    status: n.status,
    lastSeenAt: n.lastSeenAt,
    lastError: n.lastError,
    meta: parseMeta(n.metaJson),
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
    runningJobId: runningJobId ?? null,
  };
}

router.use(authRequired);

router.get('/', async (_req, res) => {
  const nodes = await prisma.trainNode.findMany({ orderBy: { id: 'asc' } });
  const active = await prisma.trainJob.findMany({
    where: { status: { in: ['pending', 'syncing', 'running', 'cancelling'] } },
    select: { id: true, nodeId: true },
  });
  const byNode = Object.fromEntries(active.map((j) => [j.nodeId, j.id]));
  return res.json(nodes.map((n) => serializeNode(n, { runningJobId: byNode[n.id] || null })));
});

router.post('/', canAdmin, async (req, res) => {
  const { name, host, port, username, password, remoteDir } = req.body || {};
  if (!host || !username || !password) {
    return res.status(400).json({ error: '请填写主机、用户名与密码' });
  }
  const p = Number(port) || 22;
  const dir = String(remoteDir || 'AItrain').replace(/^~\/?/, '').replace(/\/+$/, '') || 'AItrain';
  const displayName = String(name || `${username}@${host}`).slice(0, 128);

  try {
    const result = await bootstrapNode({
      host: String(host).trim(),
      port: p,
      username: String(username).trim(),
      password: String(password),
      remoteDir: dir,
    });
    const node = await prisma.trainNode.create({
      data: {
        name: displayName,
        host: String(host).trim(),
        port: p,
        username: String(username).trim(),
        remoteDir: dir,
        status: 'online',
        lastSeenAt: new Date(),
        lastError: null,
        metaJson: JSON.stringify(result.meta || {}),
      },
    });
    return res.status(201).json(serializeNode(node));
  } catch (e) {
    return res.status(400).json({ error: e.message || '添加训练机失败' });
  }
});

router.post('/:id/test', canAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const node = await prisma.trainNode.findUnique({ where: { id } });
  if (!node) return res.status(404).json({ error: '节点不存在' });
  try {
    const result = await testNodeConnection(node);
    const updated = await prisma.trainNode.update({
      where: { id },
      data: {
        status: node.status === 'busy' ? 'busy' : 'online',
        lastSeenAt: new Date(),
        lastError: null,
        metaJson: JSON.stringify(result.meta || {}),
      },
    });
    return res.json({ ok: true, node: serializeNode(updated), raw: result.raw });
  } catch (e) {
    await prisma.trainNode.update({
      where: { id },
      data: { status: 'offline', lastError: e.message || String(e) },
    });
    return res.status(400).json({ error: e.message || '连接失败' });
  }
});

router.post('/:id/sync-code', canAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const node = await prisma.trainNode.findUnique({ where: { id } });
  if (!node) return res.status(404).json({ error: '节点不存在' });
  try {
    const result = await syncTrainBundle(node);
    const updated = await prisma.trainNode.update({
      where: { id },
      data: {
        lastSeenAt: new Date(),
        lastError: null,
        status: node.status === 'busy' ? 'busy' : 'online',
        metaJson: JSON.stringify(result.meta || parseMeta(node.metaJson) || {}),
      },
    });
    return res.json({ ok: true, node: serializeNode(updated) });
  } catch (e) {
    await prisma.trainNode.update({
      where: { id },
      data: { lastError: e.message || String(e) },
    });
    return res.status(400).json({ error: e.message || '同步失败' });
  }
});

/** 在训练机创建/使用 ~/AItrain/.venv 并 pip 安装 ultralytics（首次可能很久） */
router.post('/:id/ensure-deps', canAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const node = await prisma.trainNode.findUnique({ where: { id } });
  if (!node) return res.status(404).json({ error: '节点不存在' });
  const force = Boolean(req.body?.force);
  try {
    const result = await ensureRemotePythonDeps(node, { force });
    const updated = await prisma.trainNode.update({
      where: { id },
      data: {
        lastSeenAt: new Date(),
        lastError: null,
        status: node.status === 'busy' ? 'busy' : 'online',
      },
    });
    return res.json({ ok: true, node: serializeNode(updated), raw: result.raw });
  } catch (e) {
    await prisma.trainNode.update({
      where: { id },
      data: { lastError: e.message || String(e) },
    });
    return res.status(400).json({ error: e.message || '依赖安装失败' });
  }
});

router.get('/:id/metrics', async (req, res) => {
  const id = Number(req.params.id);
  const node = await prisma.trainNode.findUnique({ where: { id } });
  if (!node) return res.status(404).json({ error: '节点不存在' });
  try {
    const metrics = await fetchNodeMetrics(node);
    const active = await prisma.trainJob.findFirst({
      where: { nodeId: id, status: { in: ['pending', 'syncing', 'running', 'cancelling'] } },
      select: { id: true, status: true, datasetId: true },
    });
    await prisma.trainNode.update({
      where: { id },
      data: {
        lastSeenAt: new Date(),
        status: active ? 'busy' : 'online',
        lastError: null,
        metaJson: JSON.stringify({
          ...(parseMeta(node.metaJson) || {}),
          gpus: metrics.gpus,
          disk: metrics.disk,
          loadavg: metrics.loadavg,
        }),
      },
    });
    return res.json({ ...metrics, busy: Boolean(active), runningJob: active });
  } catch (e) {
    await prisma.trainNode.update({
      where: { id },
      data: { status: 'offline', lastError: e.message || String(e) },
    });
    return res.status(400).json({ error: e.message || '获取指标失败' });
  }
});

router.delete('/:id', canAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const active = await prisma.trainJob.count({
    where: { nodeId: id, status: { in: ['pending', 'syncing', 'running', 'cancelling'] } },
  });
  if (active) return res.status(400).json({ error: '节点上仍有进行中的任务，无法删除' });
  try {
    await prisma.trainNode.delete({ where: { id } });
    return res.json({ ok: true });
  } catch {
    return res.status(404).json({ error: '节点不存在' });
  }
});

module.exports = router;
