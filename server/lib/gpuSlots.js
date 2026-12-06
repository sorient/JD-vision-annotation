/**
 * 训练机 GPU 卡槽：按 params.gpuCount 占槽，节点容量 ≈ meta.gpus.length。
 */

function parseJson(raw, fallback) {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw ?? fallback;
  } catch {
    return fallback;
  }
}

/** 从创建参数解析 gpuMode / gpuCount（写入 paramsJson） */
function normalizeGpuParams(params) {
  const mode = String(params?.gpuMode || 'single').toLowerCase() === 'multi' ? 'multi' : 'single';
  let gpuCount = 1;
  if (mode === 'multi') {
    gpuCount = Math.min(8, Math.max(2, Number(params?.gpuCount) || 2));
  } else {
    gpuCount = 1;
  }
  return { gpuMode: mode, gpuCount };
}

/** 任务占用卡数（缺省 1） */
function jobGpuSlots(paramsOrJson) {
  const p = typeof paramsOrJson === 'string' ? parseJson(paramsOrJson, {}) : paramsOrJson || {};
  const n = Number(p.gpuCount);
  if (Number.isFinite(n) && n >= 1) return Math.min(8, Math.floor(n));
  return 1;
}

/** 节点 GPU 容量：优先 meta.gpus.length；未知则 1 */
function nodeGpuCapacity(nodeOrMeta) {
  const meta =
    nodeOrMeta?.metaJson != null
      ? parseJson(nodeOrMeta.metaJson, {})
      : nodeOrMeta?.meta || nodeOrMeta || {};
  const gpus = meta?.gpus;
  if (Array.isArray(gpus) && gpus.length > 0) return gpus.length;
  return 1;
}

async function sumUsedGpuSlots(prisma, nodeId, { excludeJobId } = {}) {
  const where = {
    nodeId,
    status: { in: ['pending', 'syncing', 'running', 'cancelling'] },
  };
  if (excludeJobId) where.id = { not: excludeJobId };
  const jobs = await prisma.trainJob.findMany({
    where,
    select: { paramsJson: true },
  });
  return jobs.reduce((sum, j) => sum + jobGpuSlots(j.paramsJson), 0);
}

module.exports = {
  parseJson,
  normalizeGpuParams,
  jobGpuSlots,
  nodeGpuCapacity,
  sumUsedGpuSlots,
};
