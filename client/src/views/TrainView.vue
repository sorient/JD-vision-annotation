<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { use } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components'
import VChart from 'vue-echarts'
import http from '../api/http'
import { useAuth } from '../composables/useAuth'
import { openConfirm } from '../composables/confirmDialog'

use([CanvasRenderer, LineChart, GridComponent, TooltipComponent, LegendComponent])

const { canManageProjects, isAdmin, isSystemAdmin } = useAuth()
const canTrain = computed(() => canManageProjects.value || isAdmin.value)

const tab = ref('jobs')
const nodes = ref([])
const jobs = ref([])
const datasets = ref([])
const loading = ref(false)
const showCreateJob = ref(false)
const jobPage = ref(1)
const jobPageSize = ref(10)
const jobTotal = ref(0)
/** 归档筛选：all 全部（默认）/ 0 未归档 / 1 已归档 */
const jobArchivedFilter = ref('all')
/** 状态筛选：all / active / succeeded / failed / cancelled */
const jobStatusFilter = ref('all')
const selectedJobRows = ref([])
const showArchiveDialog = ref(false)
const archiveTarget = ref(null)
const archiveNote = ref('')
const archiveSubmitting = ref(false)
/** 正在拉指标的节点 id */
const metricsLoadingId = ref(null)
/** 正在安装依赖的节点 id */
const depsLoadingId = ref(null)

const TERMINAL_JOB = new Set(['succeeded', 'failed', 'cancelled'])
function canDeleteJob(row) {
  return isSystemAdmin.value && TERMINAL_JOB.has(row?.status)
}
function isJobTerminal(row) {
  return TERMINAL_JOB.has(row?.status)
}
function canArchiveJob(row) {
  return (
    canTrain.value &&
    row?.status === 'succeeded' &&
    !!row?.artifactPath &&
    !row?.archivedAt
  )
}
function canUnarchiveJob(row) {
  return canTrain.value && !!row?.archivedAt
}

/** 统一使用 ElMessage 反馈 */
function showToast(text, type = 'ok') {
  if (type === 'error') ElMessage.error(text)
  else ElMessage.success(text)
}

const showAdd = ref(false)
const form = ref({
  name: '',
  host: '',
  port: 22,
  username: '',
  password: '',
})

const jobForm = ref({
  nodeId: '',
  datasetId: '',
  task: 'detect',
  model: 'yolo11s.pt',
  epochs: 500,
  imgsz: 640,
  batch: 16,
  gpuMode: 'single',
  gpuCount: 2,
  /** official | previous | job */
  weightSource: 'previous',
  baseJobId: '',
  valRatio: 0.2,
  patience: 50,
  workers: 4,
  seed: 42,
})

const weightCandidates = ref([])
const weightLatest = ref(null)
const weightLoading = ref(false)

const TASK_OPTIONS = [
  { value: 'detect', label: '目标检测' },
  { value: 'segment', label: '实例分割' },
  { value: 'classify', label: '图像分类' },
]

const TASK_LABEL = {
  detect: '检测',
  segment: '实例分割',
  classify: '分类',
}

/** Ultralytics 官方权重；按 task 切换 */
const MODEL_OPTIONS_BY_TASK = {
  detect: [
    { value: 'yolo11n.pt', label: 'YOLO11n · 最快/最轻' },
    { value: 'yolo11s.pt', label: 'YOLO11s · 推荐均衡' },
    { value: 'yolo11m.pt', label: 'YOLO11m · 更高精度' },
    { value: 'yolo11l.pt', label: 'YOLO11l · 大模型' },
    { value: 'yolov8n.pt', label: 'YOLOv8n' },
    { value: 'yolov8s.pt', label: 'YOLOv8s' },
    { value: 'yolov8m.pt', label: 'YOLOv8m' },
    { value: 'yolov8l.pt', label: 'YOLOv8l' },
  ],
  segment: [
    { value: 'yolo11n-seg.pt', label: 'YOLO11n-seg · 最快' },
    { value: 'yolo11s-seg.pt', label: 'YOLO11s-seg · 推荐' },
    { value: 'yolo11m-seg.pt', label: 'YOLO11m-seg · 更高精度' },
    { value: 'yolov8n-seg.pt', label: 'YOLOv8n-seg' },
    { value: 'yolov8s-seg.pt', label: 'YOLOv8s-seg' },
  ],
  classify: [
    { value: 'yolo11n-cls.pt', label: 'YOLO11n-cls · 最快' },
    { value: 'yolo11s-cls.pt', label: 'YOLO11s-cls · 推荐' },
    { value: 'yolov8n-cls.pt', label: 'YOLOv8n-cls' },
    { value: 'yolov8s-cls.pt', label: 'YOLOv8s-cls' },
  ],
}

const modelOptions = computed(
  () => MODEL_OPTIONS_BY_TASK[jobForm.value.task] || MODEL_OPTIONS_BY_TASK.detect
)

function onTaskChange(task) {
  const list = MODEL_OPTIONS_BY_TASK[task] || MODEL_OPTIONS_BY_TASK.detect
  jobForm.value.model = list[1]?.value || list[0]?.value
  loadWeightCandidates().catch(() => {})
}

async function loadWeightCandidates() {
  const task = jobForm.value.task || 'detect'
  const model = jobForm.value.model
  if (!model) {
    weightCandidates.value = []
    weightLatest.value = null
    return
  }
  weightLoading.value = true
  try {
    const { data } = await http.get('/train/jobs/weight-candidates', {
      params: { task, model },
    })
    weightCandidates.value = data.items || []
    weightLatest.value = data.latest || null
    if (weightLatest.value) {
      if (jobForm.value.weightSource === 'previous') {
        jobForm.value.baseJobId = String(weightLatest.value.id)
      } else if (
        jobForm.value.weightSource === 'job' &&
        !weightCandidates.value.some((w) => String(w.id) === String(jobForm.value.baseJobId))
      ) {
        jobForm.value.baseJobId = String(weightLatest.value.id)
      }
    } else {
      if (jobForm.value.weightSource === 'previous' || jobForm.value.weightSource === 'job') {
        jobForm.value.weightSource = 'official'
      }
      jobForm.value.baseJobId = ''
    }
  } catch {
    weightCandidates.value = []
    weightLatest.value = null
  } finally {
    weightLoading.value = false
  }
}

function onWeightSourceChange(src) {
  if (src === 'previous' && weightLatest.value) {
    jobForm.value.baseJobId = String(weightLatest.value.id)
  } else if (src === 'official') {
    jobForm.value.baseJobId = ''
  } else if (src === 'job' && !jobForm.value.baseJobId && weightLatest.value) {
    jobForm.value.baseJobId = String(weightLatest.value.id)
  }
}

function onModelChange() {
  loadWeightCandidates().catch(() => {})
}

watch(showCreateJob, (open) => {
  if (open) {
    if (!jobForm.value.weightSource) jobForm.value.weightSource = 'previous'
    loadWeightCandidates().catch(() => {})
  }
})

function jobTask(job) {
  return String(job?.params?.task || 'detect').toLowerCase()
}

const metricsMap = ref({})
let pollTimer = null

const nodeStatusLabel = {
  unknown: '未知',
  online: '在线',
  offline: '离线',
  busy: '训练中',
}

const jobStatusLabel = {
  pending: '排队',
  syncing: '同步数据',
  running: '训练中',
  cancelling: '取消中',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已取消',
}

const JOB_TAG_TYPE = {
  pending: 'info',
  syncing: 'warning',
  running: 'warning',
  cancelling: 'warning',
  succeeded: 'success',
  failed: 'danger',
  cancelled: 'danger',
}
function jobTagType(s) {
  return JOB_TAG_TYPE[s] || 'info'
}

const AVAIL_TAG_TYPE = {
  idle: 'success',
  partial: 'warning',
  full: 'warning',
  busy: 'warning',
  offline: 'danger',
  unknown: 'danger',
}

async function loadNodes() {
  const { data } = await http.get('/train/nodes')
  nodes.value = data
}

async function loadJobs() {
  const params = {
    page: jobPage.value,
    pageSize: jobPageSize.value,
    archived: jobArchivedFilter.value,
  }
  if (jobStatusFilter.value && jobStatusFilter.value !== 'all') {
    params.status = jobStatusFilter.value
  }
  const { data } = await http.get('/train/jobs', { params })
  const items = Array.isArray(data) ? data : data.items || []
  jobs.value = items
  jobTotal.value = Array.isArray(data) ? items.length : Number(data.total) || 0
  if (data.page != null) jobPage.value = data.page
  if (data.pageSize != null) jobPageSize.value = data.pageSize
  selectedJobRows.value = []
  if (!items.length) {
    selectedJobId.value = null
    selectedJobDetail.value = null
    return
  }
  const still = selectedJobId.value != null && items.some((j) => j.id === selectedJobId.value)
  if (!still) {
    selectedJobId.value = items[0].id
  }
  await loadJobDetail(selectedJobId.value).catch(() => {})
}

async function loadJobDetail(id) {
  if (id == null) {
    selectedJobDetail.value = null
    return
  }
  const { data } = await http.get(`/train/jobs/${id}`)
  selectedJobDetail.value = data
}

function onJobPageChange(p) {
  jobPage.value = p
  loadJobs().catch(() => {})
}

function onJobPageSizeChange(size) {
  jobPageSize.value = size
  jobPage.value = 1
  loadJobs().catch(() => {})
}

function onJobFilterChange() {
  jobPage.value = 1
  selectedJobRows.value = []
  loadJobs().catch(() => {})
}

function onJobSelectionChange(rows) {
  selectedJobRows.value = rows || []
}

async function loadDatasets() {
  const { data } = await http.get('/datasets')
  datasets.value = data
}

async function refreshAll() {
  try {
    await Promise.all([loadNodes(), loadJobs(), loadDatasets()])
  } catch (e) {
    showToast(e.response?.data?.error || '加载失败', 'error')
  }
}

function openAddNode() {
  tab.value = 'nodes'
  showAdd.value = true
}

async function addNode() {
  loading.value = true
  try {
    await http.post('/train/nodes', {
      name: form.value.name.trim() || undefined,
      host: form.value.host.trim(),
      port: Number(form.value.port) || 22,
      username: form.value.username.trim(),
      password: form.value.password,
    })
    showToast('训练机已添加，脚本已同步到 ~/AItrain')
    showAdd.value = false
    form.value = { name: '', host: '', port: 22, username: '', password: '' }
    await loadNodes()
  } catch (e) {
    showToast(e.response?.data?.error || '添加失败', 'error')
  } finally {
    loading.value = false
  }
}

async function testNode(n) {
  try {
    await http.post(`/train/nodes/${n.id}/test`)
    showToast(`${n.name} 连通正常`)
    await loadNodes()
  } catch (e) {
    showToast(e.response?.data?.error || '测试失败', 'error')
    await loadNodes()
  }
}

async function syncCode(n) {
  try {
    await http.post(`/train/nodes/${n.id}/sync-code`)
    showToast(`已同步训练脚本到 ${n.name}`)
    await loadNodes()
  } catch (e) {
    showToast(e.response?.data?.error || '同步失败', 'error')
    await loadNodes().catch(() => {})
  }
}

async function ensureDeps(n) {
  depsLoadingId.value = n.id
  try {
    showToast(`${n.name}：开始安装/检查 ultralytics（首次可能较久）`)
    const { data } = await http.post(
      `/train/nodes/${n.id}/ensure-deps`,
      {},
      { timeout: 50 * 60 * 1000 }
    )
    const tip = String(data?.raw || '')
      .split('\n')
      .filter(Boolean)
      .slice(-2)
      .join(' · ')
    showToast(tip ? `${n.name} 依赖就绪：${tip}` : `${n.name} 依赖已就绪`)
    await loadNodes()
  } catch (e) {
    showToast(e.response?.data?.error || e.message || '依赖安装失败', 'error')
    await loadNodes().catch(() => {})
  } finally {
    depsLoadingId.value = null
  }
}

async function refreshMetrics(n) {
  metricsLoadingId.value = n.id
  try {
    const { data } = await http.get(`/train/nodes/${n.id}/metrics`, { timeout: 35000 })
    metricsMap.value = { ...metricsMap.value, [n.id]: data }
    await loadNodes()
    showToast(`${n.name}：${formatMetricsBrief(data)}`)
  } catch (e) {
    showToast(e.response?.data?.error || e.message || '获取指标失败', 'error')
    await loadNodes().catch(() => {})
  } finally {
    metricsLoadingId.value = null
  }
}

async function removeNode(n) {
  const ok = await openConfirm({
    title: '删除训练机？',
    message: `将从本系统移除「${n.name}」，不会卸载远端 ~/AItrain。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  try {
    await http.delete(`/train/nodes/${n.id}`)
    showToast('已删除')
    await loadNodes()
  } catch (e) {
    showToast(e.response?.data?.error || '删除失败', 'error')
  }
}

async function createJob() {
  loading.value = true
  try {
    const gpuMode = jobForm.value.gpuMode === 'multi' ? 'multi' : 'single'
    const weightSource = jobForm.value.weightSource || 'previous'
    const { data } = await http.post('/train/jobs', {
      nodeId: Number(jobForm.value.nodeId),
      datasetId: Number(jobForm.value.datasetId),
      params: {
        task: jobForm.value.task || 'detect',
        model: jobForm.value.model,
        epochs: Number(jobForm.value.epochs),
        imgsz: Number(jobForm.value.imgsz),
        batch: Number(jobForm.value.batch),
        gpuMode,
        gpuCount: gpuMode === 'multi' ? Number(jobForm.value.gpuCount) || 2 : 1,
        weightSource,
        baseJobId:
          weightSource === 'official'
            ? undefined
            : Number(jobForm.value.baseJobId) || undefined,
        valRatio: Number(jobForm.value.valRatio),
        patience: Number(jobForm.value.patience),
        workers: Number(jobForm.value.workers),
        seed: Number(jobForm.value.seed),
      },
    })
    showToast('训练任务已创建')
    showCreateJob.value = false
    tab.value = 'jobs'
    jobPage.value = 1
    await loadJobs()
    await loadNodes()
    if (data?.id) {
      selectedJobId.value = data.id
      selectedJobDetail.value = data
    }
  } catch (e) {
    showToast(e.response?.data?.error || '创建失败', 'error')
  } finally {
    loading.value = false
  }
}

async function removeJob(j) {
  if (!canDeleteJob(j)) return
  const ok = await openConfirm({
    title: '删除训练任务？',
    message: `将删除任务 #${j.id} 的记录与本地权重文件，不可恢复。远端 runs 不清理。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  try {
    await http.delete(`/train/jobs/${j.id}`)
    showToast(`已删除任务 #${j.id}`)
    if (selectedJobId.value === j.id) {
      selectedJobId.value = null
      selectedJobDetail.value = null
    }
    if (jobs.value.length <= 1 && jobPage.value > 1) {
      jobPage.value -= 1
    }
    await loadJobs()
  } catch (e) {
    showToast(e.response?.data?.error || '删除失败', 'error')
  }
}

function openArchiveDialog(j) {
  if (!canArchiveJob(j)) return
  archiveTarget.value = j
  archiveNote.value = ''
  showArchiveDialog.value = true
}

async function submitArchive() {
  const j = archiveTarget.value
  if (!j) return
  archiveSubmitting.value = true
  try {
    await http.post(`/train/jobs/${j.id}/archive`, {
      note: archiveNote.value.trim() || undefined,
    })
    showToast(`任务 #${j.id} 已归档`)
    showArchiveDialog.value = false
    archiveTarget.value = null
    await loadJobs()
  } catch (e) {
    showToast(e.response?.data?.error || '归档失败', 'error')
  } finally {
    archiveSubmitting.value = false
  }
}

async function unarchiveJob(j) {
  if (!canUnarchiveJob(j)) return
  const ok = await openConfirm({
    title: '取消归档？',
    message: `取消后任务 #${j.id} 将回到未归档列表；备注会清除。`,
    confirmText: '取消归档',
  })
  if (!ok) return
  try {
    await http.post(`/train/jobs/${j.id}/unarchive`)
    showToast(`任务 #${j.id} 已取消归档`)
    await loadJobs()
  } catch (e) {
    showToast(e.response?.data?.error || '取消归档失败', 'error')
  }
}

async function batchDeleteJobs() {
  const rows = selectedJobRows.value.filter((r) => isJobTerminal(r))
  if (!rows.length) {
    ElMessage.warning('请勾选已结束的任务')
    return
  }
  const ok = await openConfirm({
    title: '删除所选任务？',
    message: `将删除 ${rows.length} 条已结束任务及其本地权重，不可恢复（含已归档）。远端 runs 不清理。`,
    confirmText: '删除所选',
    danger: true,
  })
  if (!ok) return
  try {
    const { data } = await http.post('/train/jobs/batch-delete', {
      ids: rows.map((r) => r.id),
    })
    showToast(`已删除 ${data.deleted || rows.length} 条任务`)
    if (rows.some((r) => r.id === selectedJobId.value)) {
      selectedJobId.value = null
      selectedJobDetail.value = null
    }
    await loadJobs()
  } catch (e) {
    showToast(e.response?.data?.error || '批量删除失败', 'error')
  }
}

async function clearUnarchivedJobs() {
  const ok = await openConfirm({
    title: '一键清空未归档？',
    message:
      '将删除全部「已结束且未归档」的任务及其本地权重；已归档任务保留。进行中的任务不受影响。不可恢复。',
    confirmText: '清空未归档',
    danger: true,
  })
  if (!ok) return
  try {
    const { data } = await http.post('/train/jobs/clear-unarchived')
    const n = Number(data.deleted) || 0
    if (!n) showToast('没有可清空的任务')
    else showToast(`已清空 ${n} 条未归档任务`)
    if (selectedJobId.value != null) {
      selectedJobId.value = null
      selectedJobDetail.value = null
    }
    await loadJobs()
  } catch (e) {
    showToast(e.response?.data?.error || '清空失败', 'error')
  }
}

async function cancelJob(j) {
  const ok = await openConfirm({
    title: '取消训练？',
    message: `确定取消任务 #${j.id}？`,
    confirmText: '取消任务',
    danger: true,
  })
  if (!ok) return
  try {
    await http.post(`/train/jobs/${j.id}/cancel`)
    showToast(`已取消任务 #${j.id}`)
    await loadJobs()
    await loadNodes()
  } catch (e) {
    showToast(e.response?.data?.error || '取消失败', 'error')
  }
}

function artifactDownloadName(j) {
  const task = jobTask(j) || 'detect'
  const modelRaw = String(j?.params?.model || 'model').replace(/\.pt$/i, '')
  const model = modelRaw.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'model'
  return `job-${j.id}-${task}-${model}-best.pt`
}

function downloadArtifact(j) {
  if (!j?.id) return
  if (j.status !== 'succeeded' || !j.artifactPath) {
    ElMessage.warning('该任务暂无权重（需训练成功且已回收 best.pt）')
    return
  }
  const token = localStorage.getItem('token')
  if (!token) {
    ElMessage.error('未登录，无法下载')
    return
  }
  const filename = artifactDownloadName(j)
  // 浏览器直链流式下载，避免 axios 整文件进内存后一直停在「下载中」
  const a = document.createElement('a')
  a.href = `/api/train/jobs/${j.id}/artifact?token=${encodeURIComponent(token)}`
  a.download = filename
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  ElMessage({
    message: `已开始下载 ${filename}`,
    type: 'success',
    duration: 2500,
    customClass: 'jd-toast-accent',
  })
}

/** 列表进度：单行短文案（长 message 放 title） */
function progressText(j) {
  const p = j.progress
  if (!p) {
    if (j.status === 'pending') return '排队'
    if (j.status === 'syncing') return '同步'
    return '—'
  }
  if (p.epoch != null && p.epochs != null) return `${p.epoch}/${p.epochs}`
  const msg = String(p.message || '').toLowerCase()
  if (j.status === 'pending') return '排队'
  if (j.status === 'syncing' || /sync/.test(msg)) return '同步'
  if (/ensur|deps|pip|ultralytics/.test(msg)) return '依赖'
  if (/start/.test(msg)) return '启动'
  if (/train/.test(msg)) return '训练中'
  if (j.status === 'running') return '训练中'
  if (j.status === 'cancelling') return '取消中'
  return '—'
}

function progressTitle(j) {
  const p = j.progress
  if (!p) return ''
  const bits = []
  if (p.epoch != null && p.epochs != null) bits.push(`${p.epoch}/${p.epochs} epoch`)
  if (p.device) bits.push(String(p.device))
  if (p.message) bits.push(String(p.message))
  return bits.join(' · ')
}

function shortGpuName(name) {
  return String(name || 'GPU')
    .replace(/^NVIDIA\s+/i, '')
    .replace(/^GeForce\s+/i, '')
}

/** 解析 df -h 一行 → { used, size, pct } */
function parseDisk(diskLine) {
  if (!diskLine || typeof diskLine !== 'string') return null
  const parts = diskLine.trim().split(/\s+/)
  // Filesystem Size Used Avail Use% Mount
  if (parts.length < 5) return null
  const pct = parts[4]
  if (!/%/.test(pct)) return null
  return { size: parts[1], used: parts[2], avail: parts[3], pct, mount: parts[5] || '' }
}

function formatLoad(loadavg) {
  if (!loadavg) return null
  const n = Number(String(loadavg).trim().split(/\s+/)[0])
  if (Number.isNaN(n)) return null
  let tip = '正常'
  if (n >= 20) tip = '很高'
  else if (n >= 8) tip = '偏高'
  else if (n >= 4) tip = '中等'
  return { value: n.toFixed(1), tip }
}

function formatMetricsBrief(data) {
  const gpus = data?.gpus || []
  let gpuPart = '无 GPU 信息'
  if (gpus.length) {
    const name = shortGpuName(gpus[0].name)
    const same = gpus.every((g) => (g.name || '') === (gpus[0].name || ''))
    gpuPart = same ? `${gpus.length} 张 ${name}` : `${gpus.length} 张 GPU`
    const utils = gpus
      .map((g) => parseInt(String(g.util || '').replace(/[^\d]/g, ''), 10))
      .filter((x) => !Number.isNaN(x))
    if (utils.length) {
      const avg = Math.round(utils.reduce((a, b) => a + b, 0) / utils.length)
      gpuPart += `，平均占用 ${avg}%`
    }
  }
  const disk = parseDisk(data?.disk)
  const diskPart = disk ? `磁盘已用 ${disk.used}/${disk.size}（${disk.pct}）` : ''
  const load = formatLoad(data?.loadavg)
  const loadPart = load ? `负载 ${load.value}（${load.tip}）` : ''
  return [gpuPart, diskPart, loadPart].filter(Boolean).join(' · ')
}

/** 列表单元格：短文案 + title 详版 */
function gpuSummary(n) {
  const m = metricsMap.value[n.id] || n.meta || {}
  const gpus = m.gpus || []
  if (!gpus.length) return '—'
  const name = shortGpuName(gpus[0].name)
  const same = gpus.every((g) => (g.name || '') === (gpus[0].name || ''))
  const gpuPart = same ? `${gpus.length}× ${name}` : `${gpus.length} GPU`
  const disk = parseDisk(m.disk)
  const load = formatLoad(m.loadavg)
  const bits = [gpuPart]
  if (disk) bits.push(`磁盘 ${disk.pct}`)
  if (load) bits.push(`负载 ${load.value}`)
  return bits.join(' · ')
}

function metricsTitle(n) {
  const m = metricsMap.value[n.id] || n.meta
  if (!m) return ''
  return formatMetricsBrief(m)
}

function nodeGpuCap(n) {
  if (n.gpuCapacity != null) return Number(n.gpuCapacity) || 1
  const m = metricsMap.value[n.id] || n.meta || {}
  const gpus = m.gpus || []
  return gpus.length || 1
}

function nodeUsedSlots(n) {
  if (n.usedGpuSlots != null) return Number(n.usedGpuSlots) || 0
  return runningJobsOf(n).reduce((s, j) => s + (Number(j.params?.gpuCount) || 1), 0)
}

function nodeFreeSlots(n) {
  if (n.freeGpuSlots != null) return Math.max(0, Number(n.freeGpuSlots) || 0)
  return Math.max(0, nodeGpuCap(n) - nodeUsedSlots(n))
}

/** 节点上正在跑的任务列表 */
function runningJobsOf(n) {
  const ids = Array.isArray(n.runningJobIds) ? n.runningJobIds : null
  if (ids?.length) {
    return ids.map((id) => jobs.value.find((j) => j.id === id)).filter(Boolean)
  }
  const one = n.runningJobId
    ? jobs.value.find((j) => j.id === n.runningJobId)
    : null
  if (one) return [one]
  return jobs.value.filter(
    (j) =>
      j.nodeId === n.id &&
      ['pending', 'syncing', 'running', 'cancelling'].includes(j.status)
  )
}

/** 兼容旧调用：取第一个活跃任务 */
function runningJobOf(n) {
  return runningJobsOf(n)[0] || null
}

function jobNeedSlots() {
  if (jobForm.value.gpuMode === 'multi') {
    return Math.max(2, Number(jobForm.value.gpuCount) || 2)
  }
  return 1
}

/** 可训练 / 部分占用 / 卡满 / 离线 */
function nodeAvail(n) {
  if (n.status === 'offline') {
    return { key: 'offline', label: '离线不可用', hint: n.lastError || '无法连接' }
  }
  const cap = nodeGpuCap(n)
  const used = nodeUsedSlots(n)
  const free = Math.max(0, cap - used)
  const active = runningJobsOf(n)
  if (free <= 0 && (used > 0 || active.length || n.status === 'busy')) {
    const ids = active.map((j) => `#${j.id}`).join(' ')
    return {
      key: 'full',
      label: `卡已满 ${used}/${cap}`,
      hint: ids ? `占用：${ids}` : 'GPU 卡槽已满',
    }
  }
  if (used > 0 || active.length) {
    const ids = active.map((j) => `#${j.id}`).join(' ')
    return {
      key: 'partial',
      label: `余 ${free}/${cap} 卡`,
      hint: ids ? `进行中 ${ids}` : `已用 ${used} 卡`,
    }
  }
  if (n.status === 'online' || n.status === 'unknown' || n.status === 'busy') {
    return { key: 'idle', label: `可训练 · ${cap} 卡`, hint: '空闲，可下发新任务' }
  }
  return { key: 'unknown', label: nodeStatusLabel[n.status] || n.status, hint: '' }
}

function nodeAcceptsJob(n) {
  const a = nodeAvail(n)
  if (a.key === 'offline' || a.key === 'unknown') return false
  return nodeFreeSlots(n) >= jobNeedSlots()
}

function jobProgressPct(job) {
  if (!job) return 0
  const p = job.progress || {}
  if (p.epoch != null && p.epochs) {
    return Math.min(100, Math.round((Number(p.epoch) / Number(p.epochs)) * 100))
  }
  if (job.status === 'syncing' || job.status === 'pending') return 5
  if (job.status === 'cancelling') return 0
  return 0
}

function jobProgressText(job) {
  if (!job) return ''
  const p = job.progress || {}
  const phase = jobStatusLabel[job.status] || job.status
  if (p.epoch != null && p.epochs) {
    return `${phase} · ${p.epoch}/${p.epochs} epoch（${jobProgressPct(job)}%）`
  }
  if (p.message) return `${phase} · ${p.message}`
  return phase
}

const idleNodes = computed(() =>
  nodes.value.filter((n) => {
    const k = nodeAvail(n).key
    return k === 'idle' || k === 'partial'
  })
)
const busyNodes = computed(() =>
  nodes.value.filter((n) => {
    const k = nodeAvail(n).key
    return k === 'full' || k === 'busy'
  })
)

const selectedJobNode = computed(() => {
  const id = Number(jobForm.value.nodeId)
  if (!id) return null
  return nodes.value.find((n) => n.id === id) || null
})

const maxGpuForForm = computed(() => {
  const n = selectedJobNode.value
  return n ? Math.max(2, nodeGpuCap(n)) : 8
})

/** 任务列表选中行 → 下方显示详情（含完整 logTail） */
const selectedJobId = ref(null)
const selectedJobDetail = ref(null)
const selectedJob = computed(() => {
  if (selectedJobId.value == null) return null
  if (selectedJobDetail.value?.id === selectedJobId.value) return selectedJobDetail.value
  return jobs.value.find((j) => j.id === selectedJobId.value) || null
})
function isProgressLogLine(line) {
  return (
    /\d+\s*%/.test(line) &&
    (/it\/s/i.test(line) || /[━─╸═\-|]{3,}/.test(line) || /\d+\s*\/\s*\d+/.test(line))
  )
}

function progressLogKey(line) {
  const m = String(line).match(/^(.{0,48}?)(?:\s+\d+\s*%|\s+\d+\s*\/\s*\d+)/)
  return (m && m[1] ? m[1] : 'progress').replace(/\s+/g, ' ').trim() || 'progress'
}

/** 清洗 tqdm/ANSI/\r，把进度条墙收成可读行（与 server/lib/trainLog.js 同逻辑） */
function sanitizeTrainLog(raw) {
  if (raw == null) return ''
  let s = String(raw)
  s = s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
  s = s.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
  s = s.replace(/\u001b./g, '')
  s = s.replace(/[\b]/g, '')
  const lines = s.split(/\r?\n/).map((line) => {
    const parts = line.split('\r')
    return parts[parts.length - 1].replace(/\s+$/g, '')
  })
  const out = []
  let lastProgressKey = null
  for (const line of lines) {
    if (isProgressLogLine(line)) {
      const key = progressLogKey(line)
      if (lastProgressKey === key && out.length) {
        out[out.length - 1] = line
        continue
      }
      lastProgressKey = key
      out.push(line)
      continue
    }
    lastProgressKey = null
    if (!line.trim()) {
      if (out.length && out[out.length - 1] !== '') out.push('')
      continue
    }
    out.push(line)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** 日志窗口固定行数：跨轮询环形缓冲，新行顶掉最老行 */
const LOG_VIEW_MAX_LINES = 40
const logPreEl = ref(null)
const logRingJobId = ref(null)
const logRingLines = ref([])

function collapseProgressLines(lines) {
  const out = []
  for (const line of lines) {
    if (
      out.length &&
      isProgressLogLine(out[out.length - 1]) &&
      isProgressLogLine(line) &&
      progressLogKey(out[out.length - 1]) === progressLogKey(line)
    ) {
      out[out.length - 1] = line
      continue
    }
    out.push(line)
  }
  return out
}

/** 把新一轮 logTail 合进环形缓冲（按行重叠拼接，避免每次整段替换） */
function mergeLogRing(prev, incoming, maxLines) {
  const next = incoming.filter((l, i, arr) => !(l === '' && (i === 0 || arr[i - 1] === '')))
  if (!next.length) return prev.slice(-maxLines)
  if (!prev.length) return collapseProgressLines(next).slice(-maxLines)

  let overlap = 0
  const maxK = Math.min(prev.length, next.length)
  for (let k = maxK; k >= 1; k--) {
    let ok = true
    for (let i = 0; i < k; i++) {
      if (prev[prev.length - k + i] !== next[i]) {
        ok = false
        break
      }
    }
    if (ok) {
      overlap = k
      break
    }
  }

  let merged
  if (overlap > 0) {
    merged = prev.concat(next.slice(overlap))
  } else {
    const last = prev[prev.length - 1]
    const first = next[0]
    if (
      last &&
      first &&
      isProgressLogLine(last) &&
      isProgressLogLine(first) &&
      progressLogKey(last) === progressLogKey(first)
    ) {
      merged = prev.slice(0, -1).concat(next)
    } else {
      merged = prev.concat(next)
    }
  }
  return collapseProgressLines(merged).slice(-maxLines)
}

function ingestSelectedJobLog(job) {
  if (!job) {
    logRingJobId.value = null
    logRingLines.value = []
    return
  }
  if (logRingJobId.value !== job.id) {
    logRingJobId.value = job.id
    logRingLines.value = []
  }
  const chunks = []
  if (job.error) chunks.push(sanitizeTrainLog(job.error))
  if (job.logTail) chunks.push(sanitizeTrainLog(job.logTail))
  const incoming = chunks
    .filter(Boolean)
    .join('\n')
    .split('\n')
  if (!incoming.length || (incoming.length === 1 && !incoming[0])) return
  logRingLines.value = mergeLogRing(logRingLines.value, incoming, LOG_VIEW_MAX_LINES)
}

const selectedJobLog = computed(() => {
  if (!selectedJob.value) return ''
  if (!logRingLines.value.length) {
    return '暂无日志（任务排队/刚启动时可能为空，稍后刷新）'
  }
  return logRingLines.value.join('\n')
})

watch(
  () => {
    const j = selectedJob.value
    if (!j) return null
    return {
      id: j.id,
      error: j.error || '',
      logTail: j.logTail || '',
    }
  },
  (cur) => {
    if (!cur) {
      ingestSelectedJobLog(null)
      return
    }
    ingestSelectedJobLog({
      id: cur.id,
      error: cur.error,
      logTail: cur.logTail,
    })
  },
  { immediate: true }
)

watch(selectedJobLog, async () => {
  await nextTick()
  const el = logPreEl.value
  if (el) el.scrollTop = el.scrollHeight
})

const selectedHistory = computed(() => {
  const h = selectedJob.value?.progress?.history
  return Array.isArray(h) ? h : []
})

const selectedJobTask = computed(() => jobTask(selectedJob.value))

const selectedLatestMetrics = computed(() => {
  const j = selectedJob.value
  if (!j) return null
  const m = j.progress?.metrics || {}
  const last = selectedHistory.value[selectedHistory.value.length - 1] || {}
  return {
    epoch: j.progress?.epoch ?? last.epoch,
    epochs: j.progress?.epochs,
    box_loss: m.box_loss ?? last.box_loss,
    cls_loss: m.cls_loss ?? last.cls_loss,
    dfl_loss: m.dfl_loss ?? last.dfl_loss,
    seg_loss: m.seg_loss ?? last.seg_loss,
    loss: m.loss ?? last.loss,
    map50: m.map50 ?? last.map50,
    map50_95: m.map50_95 ?? last.map50_95,
    mask_map50: m.mask_map50 ?? last.mask_map50,
    mask_map50_95: m.mask_map50_95 ?? last.mask_map50_95,
    precision: m.precision ?? last.precision,
    recall: m.recall ?? last.recall,
    accuracy: m.accuracy ?? last.accuracy ?? m.top1 ?? last.top1,
    top1: m.top1 ?? last.top1,
    top5: m.top5 ?? last.top5,
    lr: m.lr ?? last.lr,
    message: j.progress?.message,
  }
})

function fmtMetric(v, digits = 4) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  return Number(v).toFixed(digits)
}

function fmtDateTime(v) {
  if (!v) return '—'
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return '—'
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 列表用：月-日 时:分 */
function fmtDateTimeShort(v) {
  if (!v) return '—'
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return '—'
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const CHART_AXIS = {
  axisLine: { lineStyle: { color: 'rgba(180, 200, 220, 0.35)' } },
  axisTick: { show: false },
  axisLabel: { color: 'rgba(180, 200, 220, 0.75)', fontSize: 11 },
  splitLine: { lineStyle: { color: 'rgba(180, 200, 220, 0.12)' } },
}

function seriesFromHistory(history, key) {
  return history
    .map((row, i) => {
      const yv = row[key]
      if (yv == null || Number.isNaN(Number(yv))) return null
      return [Number(row.epoch ?? i + 1), Number(yv)]
    })
    .filter(Boolean)
}

const lossChartOption = computed(() => {
  const hist = selectedHistory.value
  const task = selectedJobTask.value
  const seriesDefs = []
  if (task === 'classify') {
    const loss = seriesFromHistory(hist, 'loss')
    const cls = seriesFromHistory(hist, 'cls_loss')
    if (loss.length) seriesDefs.push({ name: 'loss', data: loss, color: '#5ee0d8' })
    if (cls.length) seriesDefs.push({ name: 'cls', data: cls, color: '#f0a060' })
  } else if (task === 'segment') {
    const box = seriesFromHistory(hist, 'box_loss')
    const seg = seriesFromHistory(hist, 'seg_loss')
    const cls = seriesFromHistory(hist, 'cls_loss')
    const dfl = seriesFromHistory(hist, 'dfl_loss')
    if (box.length) seriesDefs.push({ name: 'box', data: box, color: '#5ee0d8' })
    if (seg.length) seriesDefs.push({ name: 'seg', data: seg, color: '#a78bfa' })
    if (cls.length) seriesDefs.push({ name: 'cls', data: cls, color: '#f0a060' })
    if (dfl.length) seriesDefs.push({ name: 'dfl', data: dfl, color: '#8ab4f8' })
  } else {
    const box = seriesFromHistory(hist, 'box_loss')
    const cls = seriesFromHistory(hist, 'cls_loss')
    const dfl = seriesFromHistory(hist, 'dfl_loss')
    if (box.length) seriesDefs.push({ name: 'box', data: box, color: '#5ee0d8' })
    if (cls.length) seriesDefs.push({ name: 'cls', data: cls, color: '#f0a060' })
    if (dfl.length) seriesDefs.push({ name: 'dfl', data: dfl, color: '#8ab4f8' })
  }
  const totalPts = seriesDefs.reduce((n, s) => n + s.data.length, 0)
  if (totalPts < 2) return null
  return {
    backgroundColor: 'transparent',
    animationDuration: 400,
    grid: { left: 48, right: 16, top: 36, bottom: 36 },
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(12, 18, 28, 0.92)',
      borderColor: 'rgba(180, 200, 220, 0.25)',
      textStyle: { color: '#e8eef6', fontSize: 12 },
    },
    legend: {
      top: 0,
      right: 0,
      textStyle: { color: 'rgba(180, 200, 220, 0.85)', fontSize: 11 },
      itemWidth: 14,
      itemHeight: 8,
    },
    xAxis: {
      type: 'value',
      name: 'Epoch',
      nameLocation: 'middle',
      nameGap: 24,
      nameTextStyle: { color: 'rgba(180, 200, 220, 0.7)', fontSize: 11 },
      min: 'dataMin',
      minInterval: 1,
      ...CHART_AXIS,
    },
    yAxis: {
      type: 'value',
      name: 'Loss',
      nameLocation: 'middle',
      nameGap: 36,
      nameTextStyle: { color: 'rgba(180, 200, 220, 0.7)', fontSize: 11 },
      scale: true,
      ...CHART_AXIS,
    },
    series: seriesDefs.map((s) => ({
      name: s.name,
      type: 'line',
      showSymbol: s.data.length < 24,
      symbolSize: 5,
      smooth: 0.25,
      data: s.data,
      lineStyle: { width: 2, color: s.color },
      itemStyle: { color: s.color },
    })),
  }
})

const mapChartOption = computed(() => {
  const hist = selectedHistory.value
  const task = selectedJobTask.value
  let seriesDefs = []
  let yName = 'mAP'
  if (task === 'classify') {
    yName = 'Accuracy'
    const acc = seriesFromHistory(hist, 'accuracy')
    const top1 = seriesFromHistory(hist, 'top1')
    const top5 = seriesFromHistory(hist, 'top5')
    if (acc.length) seriesDefs.push({ name: 'accuracy', data: acc, color: '#5ee0d8' })
    else if (top1.length) seriesDefs.push({ name: 'top1', data: top1, color: '#5ee0d8' })
    if (top5.length) seriesDefs.push({ name: 'top5', data: top5, color: '#f0a060' })
  } else if (task === 'segment') {
    const map50 = seriesFromHistory(hist, 'map50')
    const map95 = seriesFromHistory(hist, 'map50_95')
    const mask50 = seriesFromHistory(hist, 'mask_map50')
    const mask95 = seriesFromHistory(hist, 'mask_map50_95')
    if (map50.length) seriesDefs.push({ name: 'box mAP50', data: map50, color: '#5ee0d8' })
    if (map95.length) seriesDefs.push({ name: 'box mAP50-95', data: map95, color: '#f0a060' })
    if (mask50.length) seriesDefs.push({ name: 'mask mAP50', data: mask50, color: '#a78bfa' })
    if (mask95.length) seriesDefs.push({ name: 'mask mAP50-95', data: mask95, color: '#8ab4f8' })
  } else {
    const map50 = seriesFromHistory(hist, 'map50')
    const map95 = seriesFromHistory(hist, 'map50_95')
    if (map50.length) seriesDefs.push({ name: 'mAP50', data: map50, color: '#5ee0d8' })
    if (map95.length) seriesDefs.push({ name: 'mAP50-95', data: map95, color: '#f0a060' })
  }
  if (!seriesDefs.length) return null
  return {
    backgroundColor: 'transparent',
    animationDuration: 400,
    grid: { left: 48, right: 16, top: 36, bottom: 36 },
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(12, 18, 28, 0.92)',
      borderColor: 'rgba(180, 200, 220, 0.25)',
      textStyle: { color: '#e8eef6', fontSize: 12 },
      valueFormatter: (v) => (v == null ? '—' : Number(v).toFixed(4)),
    },
    legend: {
      top: 0,
      right: 0,
      textStyle: { color: 'rgba(180, 200, 220, 0.85)', fontSize: 11 },
      itemWidth: 14,
      itemHeight: 8,
    },
    xAxis: {
      type: 'value',
      name: 'Epoch',
      nameLocation: 'middle',
      nameGap: 24,
      nameTextStyle: { color: 'rgba(180, 200, 220, 0.7)', fontSize: 11 },
      min: 'dataMin',
      minInterval: 1,
      ...CHART_AXIS,
    },
    yAxis: {
      type: 'value',
      name: yName,
      nameLocation: 'middle',
      nameGap: 36,
      nameTextStyle: { color: 'rgba(180, 200, 220, 0.7)', fontSize: 11 },
      min: 0,
      max: (extent) => Math.min(1, Math.max(0.1, (extent.max || 0) * 1.15)),
      ...CHART_AXIS,
    },
    series: seriesDefs.map((s, i) => ({
      name: s.name,
      type: 'line',
      showSymbol: s.data.length < 24,
      symbolSize: 5,
      smooth: 0.25,
      data: s.data,
      lineStyle: { width: 2, color: s.color },
      itemStyle: { color: s.color },
      ...(i === 0 ? { areaStyle: { color: 'rgba(60, 179, 113, 0.08)' } } : {}),
    })),
  }
})

function onJobCurrentChange(row) {
  selectedJobId.value = row?.id ?? null
  if (row?.id != null) {
    loadJobDetail(row.id).catch(() => {
      selectedJobDetail.value = row
    })
  } else {
    selectedJobDetail.value = null
  }
}

onMounted(async () => {
  await refreshAll()
  pollTimer = setInterval(() => {
    loadJobs().catch(() => {})
    loadNodes().catch(() => {})
  }, 10000)
})

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer)
})
</script>

<template>
  <div class="page train-page">
    <header class="page-hero">
      <div>
        <p class="page-eyebrow">训练 · Train</p>
        <h1>训练</h1>
        <p class="page-sub">
          管理训练机（SSH），将数据集下发到远端 ~/AItrain 进行 YOLO 检测训练，完成后收回权重并清理远端数据。
        </p>
      </div>
      <div class="page-actions">
        <el-button @click="refreshAll">刷新</el-button>
        <el-button v-if="canTrain" @click="openAddNode">添加训练机</el-button>
        <el-button v-if="canTrain" type="primary" @click="showCreateJob = true">新建训练</el-button>
      </div>
    </header>

    <el-tabs v-model="tab" class="train-tabs">
      <el-tab-pane label="训练任务" name="jobs">
        <div class="stack jobs-layout">
          <section class="section jobs-list-section">
            <header class="section-head">
              <strong>任务列表</strong>
              <div class="head-meta jobs-toolbar">
                <el-select
                  v-model="jobArchivedFilter"
                  size="small"
                  style="width: 110px"
                  @change="onJobFilterChange"
                >
                  <el-option label="未归档" value="0" />
                  <el-option label="已归档" value="1" />
                  <el-option label="全部" value="all" />
                </el-select>
                <el-select
                  v-model="jobStatusFilter"
                  size="small"
                  style="width: 110px"
                  @change="onJobFilterChange"
                >
                  <el-option label="全部状态" value="all" />
                  <el-option label="进行中" value="active" />
                  <el-option label="成功" value="succeeded" />
                  <el-option label="失败" value="failed" />
                  <el-option label="已取消" value="cancelled" />
                </el-select>
                <el-tag size="small" type="info">共 {{ jobTotal }}</el-tag>
                <template v-if="isSystemAdmin">
                  <el-button
                    size="small"
                    type="danger"
                    plain
                    :disabled="!selectedJobRows.length"
                    @click="batchDeleteJobs"
                  >
                    删除所选
                  </el-button>
                  <el-button size="small" type="danger" @click="clearUnarchivedJobs">
                    一键清空
                  </el-button>
                </template>
                <span class="list-hint">点选一行查看监控与日志</span>
              </div>
            </header>
            <el-table
              :data="jobs"
              stripe
              table-layout="auto"
              row-key="id"
              highlight-current-row
              empty-text="暂无训练任务"
              class="jobs-table"
              :current-row-key="selectedJobId"
              @current-change="onJobCurrentChange"
              @selection-change="onJobSelectionChange"
            >
              <el-table-column
                v-if="isSystemAdmin"
                type="selection"
                width="42"
                :selectable="isJobTerminal"
              />
              <el-table-column label="ID" width="64">
                <template #default="{ row }">
                  <span class="mono">#{{ row.id }}</span>
                </template>
              </el-table-column>
              <el-table-column label="数据集" min-width="120" show-overflow-tooltip>
                <template #default="{ row }">{{ row.datasetName || row.datasetId }}</template>
              </el-table-column>
              <el-table-column label="训练机" min-width="100" show-overflow-tooltip>
                <template #default="{ row }">{{ row.node?.name || row.nodeId }}</template>
              </el-table-column>
              <el-table-column label="参数" min-width="200" show-overflow-tooltip>
                <template #default="{ row }">
                  <span class="desc">
                    {{ TASK_LABEL[jobTask(row)] || '检测' }} · {{ row.params?.model }} · ep{{
                      row.params?.epochs
                    }}
                    · {{ row.params?.imgsz }} · b{{ row.params?.batch }}
                    ·
                    {{
                      Number(row.params?.gpuCount) > 1
                        ? `${row.params.gpuCount}卡`
                        : '单卡'
                    }}
                    ·
                    {{
                      row.params?.baseJobId
                        ? `续训#${row.params.baseJobId}`
                        : '官方起点'
                    }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="168" align="center">
                <template #default="{ row }">
                  <div class="status-cell">
                    <el-tag size="small" :type="jobTagType(row.status)">
                      {{ jobStatusLabel[row.status] || row.status }}
                    </el-tag>
                    <el-tag
                      v-if="row.archivedAt"
                      size="small"
                      type="warning"
                      effect="plain"
                      :title="row.archiveNote || '已归档'"
                    >
                      归档
                    </el-tag>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="备注" min-width="100" show-overflow-tooltip>
                <template #default="{ row }">
                  <span class="desc">{{ row.archiveNote || '—' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="进度" width="108">
                <template #default="{ row }">
                  <div class="progress-cell" :title="progressTitle(row) || progressText(row)">
                    <el-progress
                      v-if="row.progress?.epoch != null && row.progress?.epochs"
                      class="progress-bar-inline"
                      :percentage="jobProgressPct(row)"
                      :stroke-width="5"
                      :show-text="false"
                      :status="
                        row.status === 'succeeded'
                          ? 'success'
                          : row.status === 'failed'
                            ? 'exception'
                            : undefined
                      "
                    />
                    <span class="progress-line">{{ progressText(row) }}</span>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="开始时间" width="110">
                <template #default="{ row }">
                  <el-tooltip
                    placement="top"
                    :disabled="!row.startedAt && !row.finishedAt"
                    :show-after="200"
                  >
                    <template #content>
                      <div class="time-tip">
                        <div>开始：{{ fmtDateTime(row.startedAt) }}</div>
                        <div>结束：{{ fmtDateTime(row.finishedAt) }}</div>
                      </div>
                    </template>
                    <span class="desc mono time-short">{{ fmtDateTimeShort(row.startedAt) }}</span>
                  </el-tooltip>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="220" align="right">
                <template #default="{ row }">
                  <div class="row-actions">
                    <el-button
                      v-if="['pending', 'syncing', 'running'].includes(row.status) && canTrain"
                      link
                      @click.stop="cancelJob(row)"
                    >
                      取消
                    </el-button>
                    <el-button
                      v-if="canArchiveJob(row)"
                      link
                      @click.stop="openArchiveDialog(row)"
                    >
                      归档
                    </el-button>
                    <el-button
                      v-if="canUnarchiveJob(row)"
                      link
                      @click.stop="unarchiveJob(row)"
                    >
                      取消归档
                    </el-button>
                    <el-button
                      v-if="row.status === 'succeeded' && row.artifactPath"
                      type="primary"
                      link
                      @click.stop="downloadArtifact(row)"
                    >
                      权重
                    </el-button>
                    <el-button
                      v-if="canDeleteJob(row)"
                      type="danger"
                      link
                      @click.stop="removeJob(row)"
                    >
                      删除
                    </el-button>
                  </div>
                </template>
              </el-table-column>
            </el-table>
            <div class="pager-bar">
              <el-pagination
                background
                layout="total, sizes, prev, pager, next"
                :total="jobTotal"
                :current-page="jobPage"
                :page-size="jobPageSize"
                :page-sizes="[10, 20, 50]"
                @current-change="onJobPageChange"
                @size-change="onJobPageSizeChange"
              />
            </div>
          </section>

          <section v-if="selectedJob" class="section job-detail-panel">
            <header class="section-head">
              <strong>任务 #{{ selectedJob.id }} · 监控</strong>
              <div class="head-meta">
                <el-tag size="small" type="info">
                  {{ TASK_LABEL[selectedJobTask] || '检测' }}
                </el-tag>
                <el-tag size="small" :type="jobTagType(selectedJob.status)">
                  {{ jobStatusLabel[selectedJob.status] || selectedJob.status }}
                </el-tag>
                <el-button
                  v-if="canArchiveJob(selectedJob)"
                  size="small"
                  @click="openArchiveDialog(selectedJob)"
                >
                  归档
                </el-button>
                <el-button
                  v-if="canUnarchiveJob(selectedJob)"
                  size="small"
                  @click="unarchiveJob(selectedJob)"
                >
                  取消归档
                </el-button>
                <el-button
                  v-if="selectedJob.status === 'succeeded' && selectedJob.artifactPath"
                  type="primary"
                  size="small"
                  @click="downloadArtifact(selectedJob)"
                >
                  下载权重 best.pt
                </el-button>
                <el-button
                  v-if="canDeleteJob(selectedJob)"
                  type="danger"
                  link
                  size="small"
                  @click="removeJob(selectedJob)"
                >
                  删除
                </el-button>
              </div>
            </header>
            <p v-if="selectedJob.archiveNote" class="form-hint" style="margin-top: 0">
              归档备注：{{ selectedJob.archiveNote }}
            </p>

            <div v-if="selectedLatestMetrics" class="metric-kpis">
              <div class="kpi">
                <span>Epoch</span>
                <strong>
                  {{ selectedLatestMetrics.epoch ?? '—' }}/{{ selectedLatestMetrics.epochs ?? '—' }}
                </strong>
              </div>
              <template v-if="selectedJobTask === 'classify'">
                <div class="kpi">
                  <span>loss</span>
                  <strong>{{ fmtMetric(selectedLatestMetrics.loss ?? selectedLatestMetrics.cls_loss) }}</strong>
                </div>
                <div class="kpi accent">
                  <span>accuracy</span>
                  <strong>{{ fmtMetric(selectedLatestMetrics.accuracy) }}</strong>
                </div>
                <div class="kpi accent">
                  <span>top5</span>
                  <strong>{{ fmtMetric(selectedLatestMetrics.top5) }}</strong>
                </div>
              </template>
              <template v-else-if="selectedJobTask === 'segment'">
                <div class="kpi">
                  <span>box_loss</span>
                  <strong>{{ fmtMetric(selectedLatestMetrics.box_loss) }}</strong>
                </div>
                <div class="kpi">
                  <span>seg_loss</span>
                  <strong>{{ fmtMetric(selectedLatestMetrics.seg_loss) }}</strong>
                </div>
                <div class="kpi">
                  <span>cls_loss</span>
                  <strong>{{ fmtMetric(selectedLatestMetrics.cls_loss) }}</strong>
                </div>
                <div class="kpi accent">
                  <span>box mAP50</span>
                  <strong>{{ fmtMetric(selectedLatestMetrics.map50) }}</strong>
                </div>
                <div class="kpi accent">
                  <span>mask mAP50</span>
                  <strong>{{ fmtMetric(selectedLatestMetrics.mask_map50) }}</strong>
                </div>
              </template>
              <template v-else>
                <div class="kpi">
                  <span>box_loss</span>
                  <strong>{{ fmtMetric(selectedLatestMetrics.box_loss) }}</strong>
                </div>
                <div class="kpi">
                  <span>cls_loss</span>
                  <strong>{{ fmtMetric(selectedLatestMetrics.cls_loss) }}</strong>
                </div>
                <div class="kpi">
                  <span>dfl_loss</span>
                  <strong>{{ fmtMetric(selectedLatestMetrics.dfl_loss) }}</strong>
                </div>
                <div class="kpi accent">
                  <span>mAP50</span>
                  <strong>{{ fmtMetric(selectedLatestMetrics.map50) }}</strong>
                </div>
                <div class="kpi accent">
                  <span>mAP50-95</span>
                  <strong>{{ fmtMetric(selectedLatestMetrics.map50_95) }}</strong>
                </div>
                <div class="kpi">
                  <span>P / R</span>
                  <strong>
                    {{ fmtMetric(selectedLatestMetrics.precision, 3) }} /
                    {{ fmtMetric(selectedLatestMetrics.recall, 3) }}
                  </strong>
                </div>
              </template>
              <div class="kpi">
                <span>lr</span>
                <strong>{{ fmtMetric(selectedLatestMetrics.lr, 6) }}</strong>
              </div>
            </div>
            <p v-if="selectedLatestMetrics?.message" class="form-hint" style="margin-top: 0.35rem">
              {{ selectedLatestMetrics.message }}
            </p>

            <div class="charts-grid">
              <div class="chart-card">
                <header>
                  <strong>训练 Loss</strong>
                </header>
                <VChart
                  v-if="lossChartOption"
                  class="echart"
                  :option="lossChartOption"
                  autoresize
                />
                <p v-else class="chart-empty">至少完成 2 个 epoch 后显示曲线</p>
              </div>
              <div class="chart-card">
                <header>
                  <strong>{{ selectedJobTask === 'classify' ? '验证准确率' : '验证指标' }}</strong>
                </header>
                <VChart
                  v-if="mapChartOption"
                  class="echart"
                  :option="mapChartOption"
                  autoresize
                />
                <p v-else class="chart-empty">
                  {{
                    selectedJobTask === 'classify'
                      ? '准确率将在各 epoch 验证后出现'
                      : '验证指标将在各 epoch 验证后出现'
                  }}
                </p>
              </div>
            </div>

            <header class="section-head log-head">
              <strong>训练日志</strong>
              <span>固定高度 · 最近 {{ LOG_VIEW_MAX_LINES }} 行</span>
            </header>
            <pre ref="logPreEl" class="log-pre">{{ selectedJobLog }}</pre>
          </section>
        </div>
      </el-tab-pane>

      <el-tab-pane label="训练机" name="nodes">
        <div class="stack">
          <section class="section">
            <header class="section-head">
              <strong>训练机列表</strong>
              <div class="head-meta">
                <el-tag type="success" size="small">可训练 {{ idleNodes.length }}</el-tag>
                <el-tag type="warning" size="small">训练中 {{ busyNodes.length }}</el-tag>
                <el-tag type="info" size="small">共 {{ nodes.length }}</el-tag>
              </div>
            </header>

            <el-table
              :data="nodes"
              stripe
              table-layout="auto"
              row-key="id"
              empty-text="暂无训练机，请使用右上角「添加训练机」"
            >
              <el-table-column label="训练机" min-width="120" show-overflow-tooltip>
                <template #default="{ row }">
                  <div class="name">{{ row.name }}</div>
                  <div class="desc mono">{{ row.host }}:{{ row.port }}</div>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="100">
                <template #default="{ row }">
                  <el-tooltip :content="nodeAvail(row).hint || nodeAvail(row).label" placement="top">
                    <el-tag size="small" :type="AVAIL_TAG_TYPE[nodeAvail(row).key]">
                      {{ nodeAvail(row).label }}
                    </el-tag>
                  </el-tooltip>
                  <div
                    v-if="row.lastError && nodeAvail(row).key === 'offline'"
                    class="desc err clip"
                    :title="row.lastError"
                  >
                    {{ row.lastError }}
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="当前训练" min-width="180">
                <template #default="{ row }">
                  <template v-if="runningJobsOf(row).length">
                    <div
                      v-for="rj in runningJobsOf(row)"
                      :key="rj.id"
                      class="node-job-block"
                    >
                      <div class="train-meta clip" :title="jobProgressText(rj)">
                        #{{ rj.id }}
                        · {{ rj.datasetName || '数据集 ' + rj.datasetId }}
                        <span v-if="Number(rj.params?.gpuCount) > 1">
                          · {{ rj.params.gpuCount }}卡
                        </span>
                      </div>
                      <el-progress
                        :percentage="jobProgressPct(rj)"
                        :stroke-width="6"
                        :show-text="false"
                      />
                      <div class="desc clip">{{ jobProgressText(rj) }}</div>
                    </div>
                  </template>
                  <span v-else class="desc">空闲</span>
                </template>
              </el-table-column>
              <el-table-column label="GPU / 卡槽" min-width="130" show-overflow-tooltip>
                <template #default="{ row }">
                  <span
                    class="metrics-text"
                    :title="
                      `${nodeUsedSlots(row)}/${nodeGpuCap(row)} 卡占用 · ` +
                      (metricsTitle(row) || gpuSummary(row) || '')
                    "
                  >
                    {{ nodeUsedSlots(row) }}/{{ nodeGpuCap(row) }} · {{ gpuSummary(row) }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="300" align="right">
                <template #default="{ row }">
                  <div class="row-actions node-actions">
                    <el-button
                      link
                      :loading="metricsLoadingId === row.id"
                      @click="refreshMetrics(row)"
                    >
                      {{ metricsLoadingId === row.id ? '…' : '指标' }}
                    </el-button>
                    <el-button v-if="canTrain" link @click="testNode(row)">测试</el-button>
                    <el-button v-if="canTrain" link @click="syncCode(row)">同步</el-button>
                    <el-button
                      v-if="canTrain"
                      link
                      :loading="depsLoadingId === row.id"
                      @click="ensureDeps(row)"
                    >
                      {{ depsLoadingId === row.id ? '装依赖…' : '依赖' }}
                    </el-button>
                    <el-button v-if="canTrain" type="danger" link @click="removeNode(row)">
                      删除
                    </el-button>
                  </div>
                </template>
              </el-table-column>
            </el-table>
          </section>
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-dialog
      v-model="showAdd"
      title="添加训练机"
      width="520px"
      destroy-on-close
      align-center
    >
      <el-form :model="form" label-position="top" @submit.prevent>
        <div class="dialog-form-grid">
          <el-form-item label="名称（可选）">
            <el-input v-model="form.name" placeholder="例如 GPU-B" />
          </el-form-item>
          <div class="dialog-row-2">
            <el-form-item label="IP / 主机" required>
              <el-input v-model="form.host" placeholder="192.168.1.10" />
            </el-form-item>
            <el-form-item label="SSH 端口">
              <el-input-number
                v-model="form.port"
                :min="1"
                :max="65535"
                controls-position="right"
                style="width: 100%"
              />
            </el-form-item>
          </div>
          <el-form-item label="用户名" required>
            <el-input v-model="form.username" autocomplete="username" />
          </el-form-item>
          <el-form-item label="密码（仅首次开通，不会保存）" required>
            <el-input
              v-model="form.password"
              type="password"
              show-password
              autocomplete="new-password"
            />
          </el-form-item>
        </div>
        <p class="form-hint">
          开通后写入本系统部署公钥，并同步训练脚本到该账号下的 ~/AItrain。请确保可 SSH
          登录且已准备好 GPU / Python 环境。
        </p>
      </el-form>
      <template #footer>
        <el-button @click="showAdd = false">取消</el-button>
        <el-button
          type="primary"
          :loading="loading"
          :disabled="!form.host.trim() || !form.username.trim() || !form.password"
          @click="addNode"
        >
          {{ loading ? '开通中…' : '添加并开通' }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="showCreateJob"
      title="新建 YOLO 训练"
      width="560px"
      destroy-on-close
      align-center
      class="create-job-dialog"
    >
      <el-form :model="jobForm" label-position="top" @submit.prevent>
        <div class="dialog-form-grid">
          <el-form-item label="数据集" required>
            <el-select v-model="jobForm.datasetId" placeholder="选择数据集" style="width: 100%">
              <el-option
                v-for="d in datasets"
                :key="d.id"
                :label="`${d.name}（${d._count?.items ?? 0}）`"
                :value="String(d.id)"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="训练机" required>
            <el-select v-model="jobForm.nodeId" placeholder="选择训练机" style="width: 100%">
              <el-option
                v-for="n in nodes"
                :key="n.id"
                :label="`${n.name} · ${nodeAvail(n).label}`"
                :value="String(n.id)"
                :disabled="!nodeAcceptsJob(n)"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="任务类型" required>
            <el-radio-group v-model="jobForm.task" @change="onTaskChange">
              <el-radio-button
                v-for="t in TASK_OPTIONS"
                :key="t.value"
                :value="t.value"
                :label="t.value"
              >
                {{ t.label }}
              </el-radio-button>
            </el-radio-group>
            <p v-if="jobForm.task === 'segment'" class="form-hint" style="margin: 0.35rem 0 0">
              实例分割（YOLO-seg），需多边形/画笔轮廓标注；非像素语义分割。
            </p>
            <p v-else-if="jobForm.task === 'classify'" class="form-hint" style="margin: 0.35rem 0 0">
              图像分类需整图分类标注；按类别分子目录导出。
            </p>
            <p v-else class="form-hint" style="margin: 0.35rem 0 0">
              目标检测需 bbox；无目标背景图可压误检（空 labels）。
            </p>
          </el-form-item>
          <el-form-item label="网络结构">
            <el-select
              v-model="jobForm.model"
              style="width: 100%"
              @change="onModelChange"
            >
              <el-option
                v-for="m in modelOptions"
                :key="m.value"
                :label="m.label"
                :value="m.value"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="起始权重">
            <el-radio-group
              v-model="jobForm.weightSource"
              :disabled="weightLoading"
              @change="onWeightSourceChange"
            >
              <el-radio-button value="previous" label="previous" :disabled="!weightLatest">
                同结构上次
              </el-radio-button>
              <el-radio-button value="job" label="job" :disabled="!weightCandidates.length">
                指定任务
              </el-radio-button>
              <el-radio-button value="official" label="official">官方预训练</el-radio-button>
            </el-radio-group>
            <p class="form-hint" style="margin: 0.35rem 0 0">
              <template v-if="weightLoading">加载可用权重…</template>
              <template v-else-if="jobForm.weightSource === 'official'">
                从 Ultralytics 官方 {{ jobForm.model }} 重新微调（可能需下载）。
              </template>
              <template v-else-if="weightLatest">
                默认同结构最近一次成功权重；类别数变化时由 YOLO 自动适配层。
              </template>
              <template v-else>
                尚无同结构成功权重，请先用官方预训练训一轮，或改网络结构。
              </template>
            </p>
          </el-form-item>
          <el-form-item
            v-if="jobForm.weightSource === 'previous' && weightLatest"
            label="将使用"
          >
            <el-input :model-value="weightLatest.label" disabled />
          </el-form-item>
          <el-form-item
            v-if="jobForm.weightSource === 'job'"
            label="历史权重任务"
            required
          >
            <el-select
              v-model="jobForm.baseJobId"
              placeholder="选择成功任务的权重"
              filterable
              style="width: 100%"
            >
              <el-option
                v-for="w in weightCandidates"
                :key="w.id"
                :label="w.label"
                :value="String(w.id)"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="GPU 模式">
            <el-radio-group v-model="jobForm.gpuMode">
              <el-radio-button value="single" label="single">单卡</el-radio-button>
              <el-radio-button value="multi" label="multi">多卡 DDP</el-radio-button>
            </el-radio-group>
            <p class="form-hint" style="margin: 0.35rem 0 0">
              默认单卡：自动选当前空闲显存最大的一张。多卡按空闲显存选 N 张，走 Ultralytics DDP。
            </p>
          </el-form-item>
          <el-form-item v-if="jobForm.gpuMode === 'multi'" label="GPU 数量">
            <el-input-number
              v-model="jobForm.gpuCount"
              :min="2"
              :max="maxGpuForForm"
              controls-position="right"
              style="width: 100%"
            />
            <p class="form-hint" style="margin: 0.35rem 0 0">
              受训练机卡数与剩余卡槽限制；选机后上限={{ maxGpuForForm }}。
            </p>
          </el-form-item>
          <div class="dialog-row-2">
            <el-form-item label="Epochs">
              <el-input-number
                v-model="jobForm.epochs"
                :min="1"
                :max="1000"
                controls-position="right"
                style="width: 100%"
              />
            </el-form-item>
            <el-form-item label="Batch">
              <el-input-number
                v-model="jobForm.batch"
                :min="1"
                :max="128"
                controls-position="right"
                style="width: 100%"
              />
            </el-form-item>
          </div>
          <el-form-item label="图像尺寸">
            <el-input-number
              v-model="jobForm.imgsz"
              :min="32"
              :max="1280"
              :step="32"
              controls-position="right"
              style="width: 100%"
            />
          </el-form-item>
          <p class="form-hint" style="margin-top: -0.35rem">
            卡号由脚本按空闲显存自动分配，禁止 CPU。无 CUDA / 卡槽不足会直接失败。
          </p>
          <div class="dialog-row-2">
            <el-form-item label="验证集比例">
              <el-input-number
                v-model="jobForm.valRatio"
                :min="0"
                :max="0.5"
                :step="0.05"
                :precision="2"
                controls-position="right"
                style="width: 100%"
              />
            </el-form-item>
            <el-form-item label="早停 patience">
              <el-input-number
                v-model="jobForm.patience"
                :min="0"
                :max="200"
                controls-position="right"
                style="width: 100%"
              />
            </el-form-item>
          </div>
          <div class="dialog-row-2">
            <el-form-item label="Workers">
              <el-input-number
                v-model="jobForm.workers"
                :min="0"
                :max="16"
                controls-position="right"
                style="width: 100%"
              />
            </el-form-item>
            <el-form-item label="划分种子">
              <el-input-number
                v-model="jobForm.seed"
                :min="0"
                :max="999999"
                controls-position="right"
                style="width: 100%"
              />
            </el-form-item>
          </div>
        </div>
        <p class="form-hint">
          验证集默认 0.2；检测/分割建议 YOLO11s、Epochs≥100、imgsz=640，Batch 按显存调整。
        </p>
      </el-form>
      <template #footer>
        <el-button @click="showCreateJob = false">取消</el-button>
        <el-button
          type="primary"
          :loading="loading"
          :disabled="
            !jobForm.datasetId ||
            !jobForm.nodeId ||
            (jobForm.weightSource === 'job' && !jobForm.baseJobId)
          "
          @click="createJob"
        >
          {{ loading ? '提交中…' : '开始训练' }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="showArchiveDialog"
      title="归档训练任务"
      width="440px"
      destroy-on-close
      @closed="archiveTarget = null"
    >
      <p class="form-hint" style="margin-top: 0">
        将任务
        <span class="mono">#{{ archiveTarget?.id }}</span>
        标记为已归档；列表默认显示全部，可用筛选只看「已归档 / 未归档」。一键清空不会删除已归档任务。
      </p>
      <el-form label-position="top">
        <el-form-item label="备注（可选）">
          <el-input
            v-model="archiveNote"
            type="textarea"
            :rows="3"
            maxlength="2000"
            show-word-limit
            placeholder="例如：产线试用、mAP 达标…"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showArchiveDialog = false">取消</el-button>
        <el-button type="primary" :loading="archiveSubmitting" @click="submitArchive">
          确认归档
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.train-page {
  max-width: 1480px;
}
.stack {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
  min-width: 0;
}
.jobs-layout {
  gap: 1rem;
}
.time-short {
  cursor: default;
}
.time-tip {
  line-height: 1.5;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}
.list-hint {
  color: var(--text-muted);
  font-size: 0.72rem;
  letter-spacing: 0.02em;
  text-transform: none;
  font-family: inherit;
}
.jobs-toolbar {
  flex-wrap: wrap;
  gap: 0.45rem;
  align-items: center;
}
.status-cell {
  display: inline-flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
}
.pager-bar {
  display: flex;
  justify-content: flex-end;
  margin-top: 0.85rem;
  padding-top: 0.55rem;
  border-top: 1px solid color-mix(in srgb, var(--border) 35%, transparent);
}
.jobs-table :deep(.el-table__row) {
  cursor: pointer;
}
.jobs-table :deep(.el-table__body tr.current-row > td.el-table__cell) {
  background: color-mix(in srgb, var(--accent) 18%, transparent) !important;
}
.jobs-table :deep(.el-table__body tr.current-row > td.el-table__cell:first-child) {
  box-shadow: inset 3px 0 0 var(--accent-strong);
}
.jobs-table :deep(.el-table__body tr.current-row:hover > td.el-table__cell) {
  background: color-mix(in srgb, var(--accent) 24%, transparent) !important;
}
.dialog-form-grid {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}
.dialog-row-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 0.75rem;
}
.job-detail-panel {
  border-top: 2px solid color-mix(in srgb, var(--accent, #5ee0d8) 35%, transparent);
  padding-top: 0.25rem;
}
.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.65rem 1rem;
  margin-bottom: 0.85rem;
  padding-bottom: 0.55rem;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 45%, transparent);
}
.section-head strong {
  color: var(--text-h);
  font-size: 0.95rem;
  letter-spacing: 0.03em;
}
.section-head > span {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 0.7rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.head-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
}
.form-hint {
  margin: 0 0 0.85rem;
  color: var(--text-muted);
  font-size: 0.78rem;
  line-height: 1.5;
  max-width: 52rem;
}
.name {
  font-weight: 600;
  color: var(--text-h);
}
.desc {
  font-size: 0.76rem;
  color: var(--text-muted);
}
.desc.err {
  color: var(--danger);
  margin-top: 0.15rem;
}
.node-job-block + .node-job-block {
  margin-top: 0.55rem;
  padding-top: 0.45rem;
  border-top: 1px solid var(--el-border-color-lighter);
}
.train-meta {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-h);
  margin-bottom: 0.25rem;
}
.clip {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.mono {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}
.metrics-text {
  font-size: 0.82rem;
  color: var(--text);
}
.progress-cell {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 0.35rem;
  min-width: 0;
  max-height: 1.35em;
  overflow: hidden;
}
.progress-bar-inline {
  flex: 1 1 36px;
  min-width: 28px;
  max-width: 48px;
  margin: 0 !important;
}
.progress-bar-inline :deep(.el-progress-bar) {
  padding-right: 0;
  margin-right: 0;
}
.progress-line {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 0.78rem;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.25;
}
.node-actions {
  flex-wrap: nowrap;
  white-space: nowrap;
}
.job-detail-panel .section-head span {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 0.72rem;
  letter-spacing: 0.04em;
  text-transform: none;
}
.metric-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.55rem 0.75rem;
}
.kpi {
  min-width: 0;
  padding: 0.55rem 0.65rem;
  border-radius: 7px;
  background: var(--hover-wash);
  border: 1px solid color-mix(in srgb, var(--border) 35%, transparent);
}
.kpi span {
  display: block;
  color: var(--text-muted);
  font-size: 0.7rem;
  margin-bottom: 0.2rem;
  letter-spacing: 0.04em;
}
.kpi strong {
  display: block;
  color: var(--text-h);
  font-size: 0.95rem;
  font-variant-numeric: tabular-nums;
  font-family: var(--font-mono);
}
.kpi.accent strong {
  color: var(--accent-strong);
}
.charts-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.85rem;
  margin-top: 0.85rem;
}
.chart-card {
  min-width: 0;
  padding: 0.65rem 0.75rem 0.75rem;
  border-radius: 8px;
  background: var(--hover-wash);
  border: 1px solid color-mix(in srgb, var(--border) 40%, transparent);
}
.chart-card header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.25rem;
}
.chart-card header strong {
  color: var(--text-h);
  font-size: 0.86rem;
}
.echart {
  width: 100%;
  height: 240px;
}
.chart-empty {
  margin: 0;
  min-height: 200px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  font-size: 0.8rem;
}
.log-head {
  margin-top: 1rem;
}
.log-pre {
  margin: 0;
  box-sizing: border-box;
  height: 22.5rem; /* 固定高度，不随内容伸缩 */
  min-height: 22.5rem;
  max-height: 22.5rem;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 0.75rem 0.85rem;
  background: color-mix(in srgb, #0b1220 88%, var(--hover-wash));
  color: #d7e0ea;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--border) 40%, transparent);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: normal;
  font-size: 0.78rem;
  font-family: var(--font-mono);
  line-height: 1.5;
  tab-size: 2;
}
@media (max-width: 1100px) {
  .metric-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .charts-grid {
    grid-template-columns: 1fr;
  }
}
</style>
