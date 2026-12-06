const fs = require('fs');
const os = require('os');
const path = require('path');
const { prisma } = require('./prisma');
const {
  writeYoloDatasetToDir,
  writeYoloSegDatasetToDir,
  writeYoloClsDatasetToDir,
} = require('./exportFormats');
const { ensureDir, trainArtifactDir, UPLOAD_ROOT } = require('./paths');
const {
  uploadLocalDir,
  uploadLocalFile,
  startRemoteTrain,
  readRemoteStatus,
  cancelRemoteTrain,
  downloadBestWeights,
  cleanupRemoteJob,
  syncTrainBundle,
  ensureRemotePythonDeps,
} = require('./sshTrain');
const { jobGpuSlots, nodeGpuCapacity, sumUsedGpuSlots } = require('./gpuSlots');

const ACTIVE = new Set(['pending', 'syncing', 'running', 'cancelling']);
let pollTimer = null;
const pollInFlight = new Set();

function parseJson(raw, fallback) {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw ?? fallback;
  } catch {
    return fallback;
  }
}

async function loadDatasetForYolo(datasetId) {
  const ds = await prisma.dataset.findUnique({
    where: { id: datasetId },
    include: {
      labelGroup: { include: { labels: { orderBy: { id: 'asc' } } } },
      items: { orderBy: { id: 'asc' } },
    },
  });
  if (!ds) throw new Error('数据集不存在');
  if (!ds.items.length) throw new Error('数据集为空');
  const labels = ds.labelGroup?.labels || [];
  const images = ds.items.map((it) => ({
    id: it.id,
    filename: it.filename,
    originalName: it.originalName,
    width: it.width,
    height: it.height,
    path: it.imagePath,
    annotations: parseJson(it.annotationsJson, []),
  }));
  return { ds, labels, images };
}

async function runJobPipeline(jobId) {
  const job = await prisma.trainJob.findUnique({
    where: { id: jobId },
    include: { node: true },
  });
  if (!job || !job.node) return;
  if (!['pending', 'syncing'].includes(job.status)) return;

  const tmpRoot = path.join(os.tmpdir(), 'jd-train', String(jobId));
  try {
    const params = parseJson(job.paramsJson, {});
    const needSlots = jobGpuSlots(params);
    const capacity = nodeGpuCapacity(job.node);
    const used = await sumUsedGpuSlots(prisma, job.nodeId, { excludeJobId: jobId });
    if (needSlots > capacity || used + needSlots > capacity) {
      await prisma.trainJob.update({
        where: { id: jobId },
        data: {
          status: 'failed',
          error: `GPU 卡槽不足：已用 ${used}/${capacity}，本任务需 ${needSlots} 卡`,
          finishedAt: new Date(),
        },
      });
      await releaseNodeIfIdle(job.nodeId);
      return;
    }

    await prisma.trainJob.update({
      where: { id: jobId },
      data: { status: 'syncing', error: null, startedAt: new Date() },
    });
    await prisma.trainNode.update({
      where: { id: job.nodeId },
      data: { status: 'busy', lastError: null },
    });

    const { labels, images } = await loadDatasetForYolo(job.datasetId);
    ensureDir(tmpRoot);
    const task = String(params.task || 'detect').toLowerCase();

    let exportStats;
    if (task === 'segment') {
      exportStats = await writeYoloSegDatasetToDir({
        labels,
        images,
        outDir: tmpRoot,
        valRatio: params.valRatio,
        seed: params.seed,
      });
      if (!exportStats.imageCount) throw new Error('导出后无可用图片');
      if (!exportStats.segCount) {
        throw new Error('数据集中没有多边形/可用画笔掩码，无法进行 YOLO 实例分割训练');
      }
    } else if (task === 'classify') {
      exportStats = writeYoloClsDatasetToDir({
        labels,
        images,
        outDir: tmpRoot,
        valRatio: params.valRatio,
        seed: params.seed,
      });
      if (!exportStats.clsCount) {
        throw new Error('数据集中没有图像分类标注，无法进行 YOLO 分类训练');
      }
    } else {
      exportStats = writeYoloDatasetToDir({
        labels,
        images,
        outDir: tmpRoot,
        valRatio: params.valRatio,
        seed: params.seed,
      });
      if (!exportStats.imageCount) throw new Error('导出后无可用图片');
      if (!exportStats.boxCount) {
        throw new Error('数据集中没有 bbox 标注，无法进行 YOLO 检测训练');
      }
    }

    const {
      imageCount,
      boxCount,
      segCount,
      clsCount,
      negCount,
      trainCount,
      valCount,
    } = exportStats;

    // 每次开训前同步 train-bundle，避免远端脚本缺参（如 --patience）仍显示「训练中」
    await prisma.trainJob.update({
      where: { id: jobId },
      data: {
        progressJson: JSON.stringify({
          message: 'syncing train scripts',
          task,
          imageCount,
          boxCount,
          segCount,
          clsCount,
          negCount,
        }),
      },
    });
    await syncTrainBundle(job.node);

    await prisma.trainJob.update({
      where: { id: jobId },
      data: {
        progressJson: JSON.stringify({
          message: 'ensuring python deps (ultralytics)',
          task,
          imageCount,
          boxCount,
          segCount,
          clsCount,
          negCount,
        }),
      },
    });
    await ensureRemotePythonDeps(job.node);

    await uploadLocalDir(job.node, tmpRoot, `data/${jobId}`);

    let remoteWeightsRel = null;
    const baseJobId = Number(params.baseJobId) || 0;
    if (baseJobId > 0) {
      const base = await prisma.trainJob.findUnique({ where: { id: baseJobId } });
      if (!base?.artifactPath) {
        throw new Error(`起始权重任务 #${baseJobId} 不存在或尚无权重文件`);
      }
      const absPt = path.join(UPLOAD_ROOT, base.artifactPath);
      if (!fs.existsSync(absPt)) {
        throw new Error(`起始权重文件缺失：任务 #${baseJobId}`);
      }
      remoteWeightsRel = `weights/base-${baseJobId}.pt`;
      await prisma.trainJob.update({
        where: { id: jobId },
        data: {
          progressJson: JSON.stringify({
            message: `uploading base weights from job #${baseJobId}`,
            task,
            baseJobId,
            imageCount,
            boxCount,
            segCount,
            clsCount,
            negCount,
          }),
        },
      });
      await uploadLocalFile(job.node, absPt, remoteWeightsRel);
    }

    await startRemoteTrain(job.node, {
      jobId,
      params: { ...params, task, remoteWeightsRel: remoteWeightsRel || undefined },
    });

    // 启动后短暂探测：参数错误等会立刻退出，勿长期停在 running
    await new Promise((r) => setTimeout(r, 2000));
    const boot = await readRemoteStatus(job.node, jobId);
    const bootLog = boot.logTail || '';
    if (boot.status?.status === 'failed') {
      throw new Error(boot.status.message || bootLog.slice(-800) || '远端训练启动失败');
    }
    if (/unrecognized arguments|usage:\s*train\.py/i.test(bootLog)) {
      throw new Error(bootLog.slice(-800) || '远端 train.py 参数不兼容，请检查脚本同步');
    }
    if (/No module named|ModuleNotFoundError/i.test(bootLog)) {
      throw new Error(
        bootLog.slice(-800) || '远端缺少 Python 依赖，请在训练机页点「依赖」或检查 pip 网络'
      );
    }

    await prisma.trainJob.update({
      where: { id: jobId },
      data: {
        status: 'running',
        logTail: bootLog || null,
        progressJson: JSON.stringify({
          message: 'training started',
          task,
          imageCount,
          boxCount,
          segCount,
          clsCount,
          negCount,
          trainCount,
          valCount,
        }),
      },
    });
  } catch (e) {
    const msg = e.message || String(e);
    await prisma.trainJob.update({
      where: { id: jobId },
      data: {
        status: 'failed',
        error: msg,
        finishedAt: new Date(),
        logTail: msg,
      },
    });
    await releaseNodeIfIdle(job.nodeId);
    try {
      await cleanupRemoteJob(job.node, jobId);
    } catch {
      /* ignore */
    }
  } finally {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

async function releaseNodeIfIdle(nodeId) {
  const running = await prisma.trainJob.count({
    where: { nodeId, status: { in: ['pending', 'syncing', 'running', 'cancelling'] } },
  });
  if (running === 0) {
    await prisma.trainNode.update({
      where: { id: nodeId },
      data: { status: 'online', lastSeenAt: new Date() },
    });
  }
}

async function finalizeSuccess(job, status) {
  const artDir = ensureDir(trainArtifactDir(job.id));
  const localPt = path.join(artDir, 'best.pt');
  await downloadBestWeights(job.node, job.id, localPt);
  const rel = path.relative(UPLOAD_ROOT, localPt).replace(/\\/g, '/');
  await prisma.trainJob.update({
    where: { id: job.id },
    data: {
      status: 'succeeded',
      artifactPath: rel,
      progressJson: JSON.stringify(status || {}),
      finishedAt: new Date(),
      error: null,
    },
  });
  try {
    await cleanupRemoteJob(job.node, job.id);
  } catch (e) {
    console.warn('[train] cleanup failed', job.id, e.message);
  }
  await releaseNodeIfIdle(job.nodeId);
}

async function finalizeFailed(job, message, logTail) {
  await prisma.trainJob.update({
    where: { id: job.id },
    data: {
      status: job.status === 'cancelling' ? 'cancelled' : 'failed',
      error: message || '训练失败',
      logTail: logTail || undefined,
      finishedAt: new Date(),
    },
  });
  try {
    await cleanupRemoteJob(job.node, job.id);
  } catch {
    /* ignore */
  }
  await releaseNodeIfIdle(job.nodeId);
}

async function pollOneJob(jobId) {
  if (pollInFlight.has(jobId)) return;
  pollInFlight.add(jobId);
  try {
    const job = await prisma.trainJob.findUnique({
      where: { id: jobId },
      include: { node: true },
    });
    if (!job?.node) return;
    if (!['running', 'cancelling'].includes(job.status)) return;

    if (job.status === 'cancelling') {
      try {
        await cancelRemoteTrain(job.node, job.id);
      } catch {
        /* ignore */
      }
      await finalizeFailed(job, '已取消', job.logTail);
      return;
    }

    const { status, logTail } = await readRemoteStatus(job.node, job.id);
    const patch = {
      lastSeenAt: undefined,
      logTail: logTail || job.logTail,
      progressJson: status ? JSON.stringify(status) : job.progressJson,
    };
    await prisma.trainJob.update({
      where: { id: job.id },
      data: {
        logTail: patch.logTail,
        progressJson: patch.progressJson,
      },
    });
    await prisma.trainNode.update({
      where: { id: job.nodeId },
      data: { lastSeenAt: new Date(), status: 'busy' },
    });

    const st = status?.status;
    if (st === 'succeeded') {
      await finalizeSuccess(job, status);
    } else if (st === 'failed') {
      await finalizeFailed(job, status?.message || '远端训练失败', logTail);
    }
  } catch (e) {
    console.warn('[train] poll error', jobId, e.message);
  } finally {
    pollInFlight.delete(jobId);
  }
}

async function pollActiveJobs() {
  const jobs = await prisma.trainJob.findMany({
    where: { status: { in: ['running', 'cancelling'] } },
    select: { id: true },
  });
  for (const j of jobs) {
    await pollOneJob(j.id);
  }
}

function startTrainPoller() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    pollActiveJobs().catch((e) => console.warn('[train] poller', e.message));
  }, 8000);
  // resume pending pipelines after restart
  setTimeout(() => {
    resumeInterruptedJobs().catch((e) => console.warn('[train] resume', e.message));
  }, 3000);
}

async function resumeInterruptedJobs() {
  const pending = await prisma.trainJob.findMany({
    where: { status: { in: ['pending', 'syncing'] } },
    select: { id: true },
  });
  for (const j of pending) {
    // syncing interrupted → mark failed to avoid stuck; pending can restart
    const job = await prisma.trainJob.findUnique({ where: { id: j.id } });
    if (!job) continue;
    if (job.status === 'syncing') {
      await prisma.trainJob.update({
        where: { id: j.id },
        data: {
          status: 'failed',
          error: '服务重启时同步中断，请重新发起训练',
          finishedAt: new Date(),
        },
      });
      await releaseNodeIfIdle(job.nodeId);
    } else if (job.status === 'pending') {
      setImmediate(() => runJobPipeline(j.id));
    }
  }
  await pollActiveJobs();
}

async function enqueueJob(jobId) {
  setImmediate(() => runJobPipeline(jobId));
}

async function requestCancel(jobId) {
  const job = await prisma.trainJob.findUnique({ where: { id: jobId }, include: { node: true } });
  if (!job) throw new Error('任务不存在');
  if (!ACTIVE.has(job.status) && job.status !== 'running') {
    if (!['pending', 'syncing', 'running'].includes(job.status)) {
      throw new Error('当前状态不可取消');
    }
  }
  if (job.status === 'pending') {
    await prisma.trainJob.update({
      where: { id: jobId },
      data: { status: 'cancelled', finishedAt: new Date(), error: '已取消' },
    });
    await releaseNodeIfIdle(job.nodeId);
    return;
  }
  if (job.status === 'syncing') {
    await prisma.trainJob.update({
      where: { id: jobId },
      data: { status: 'cancelling' },
    });
    // best-effort: pipeline may still finish sync; cancel flag checked after? simplify fail
    return;
  }
  await prisma.trainJob.update({
    where: { id: jobId },
    data: { status: 'cancelling' },
  });
  setImmediate(() => pollOneJob(jobId));
}

module.exports = {
  enqueueJob,
  requestCancel,
  startTrainPoller,
  pollActiveJobs,
  ACTIVE,
};
