<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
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
/** 正在拉指标的节点 id */
const metricsLoadingId = ref(null)
/** 正在安装依赖的节点 id */
const depsLoadingId = ref(null)

const TERMINAL_JOB = new Set(['succeeded', 'failed', 'cancelled'])
function canDeleteJob(row) {
  return isSystemAdmin.value && TERMINAL_JOB.has(row?.status)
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
  model: 'yolo11s.pt',
  epochs: 100,
  imgsz: 640,
  batch: 16,
  valRatio: 0.2,
  patience: 50,
  workers: 4,
  seed: 42,
})

/** Ultralytics 官方权重；n/s/m/l 越大越准、越吃显存 */
const MODEL_OPTIONS = [
  { value: 'yolo11n.pt', label: 'YOLO11n · 最快/最轻' },
  { value: 'yolo11s.pt', label: 'YOLO11s · 推荐均衡' },
  { value: 'yolo11m.pt', label: 'YOLO11m · 更高精度' },
  { value: 'yolo11l.pt', label: 'YOLO11l · 大模型' },
  { value: 'yolov8n.pt', label: 'YOLOv8n' },
  { value: 'yolov8s.pt', label: 'YOLOv8s' },
  { value: 'yolov8m.pt', label: 'YOLOv8m' },
  { value: 'yolov8l.pt', label: 'YOLOv8l' },
]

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
  busy: 'warning',
  offline: 'danger',
  unknown: 'danger',
}

async function loadNodes() {
  const { data } = await http.get('/train/nodes')
  nodes.value = data
}

async function loadJobs() {
  const { data } = await http.get('/train/jobs', {
    params: { page: jobPage.value, pageSize: jobPageSize.value },
  })
  const items = Array.isArray(data) ? data : data.items || []
  jobs.value = items
  jobTotal.value = Array.isArray(data) ? items.length : Number(data.total) || 0
  if (data.page != null) jobPage.value = data.page
  if (data.pageSize != null) jobPageSize.value = data.pageSize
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
    const { data } = await http.post('/train/jobs', {
      nodeId: Number(jobForm.value.nodeId),
      datasetId: Number(jobForm.value.datasetId),
      params: {
        model: jobForm.value.model,
        epochs: Number(jobForm.value.epochs),
        imgsz: Number(jobForm.value.imgsz),
        batch: Number(jobForm.value.batch),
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
  // 浏览器直链流式下载，避免 axios 整文件进内存后一直停在「下载中」
  const a = document.createElement('a')
  a.href = `/api/train/jobs/${j.id}/artifact?token=${encodeURIComponent(token)}`
  a.download = `job-${j.id}-best.pt`
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  ElMessage({
    message: `已开始下载 job-${j.id}-best.pt`,
    type: 'success',
    duration: 2500,
    customClass: 'jd-toast-accent',
  })
}

function progressText(j) {
  const p = j.progress
  if (!p) return '—'
  if (p.epoch != null && p.epochs != null) return `${p.epoch}/${p.epochs}`
  return p.message || '—'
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

/** 节点上正在跑的任务 */
function runningJobOf(n) {
  const id = n.runningJobId
  if (!id) {
    return jobs.value.find(
      (j) =>
        j.nodeId === n.id &&
        ['pending', 'syncing', 'running', 'cancelling'].includes(j.status)
    ) || null
  }
  return jobs.value.find((j) => j.id === id) || null
}

/** 可训练 / 训练中 / 离线 */
function nodeAvail(n) {
  const job = runningJobOf(n)
  if (n.status === 'offline') {
    return { key: 'offline', label: '离线不可用', hint: n.lastError || '无法连接' }
  }
  if (job || n.status === 'busy') {
    return { key: 'busy', label: '训练中', hint: job ? `任务 #${job.id}` : '忙碌' }
  }
  if (n.status === 'online' || n.status === 'unknown') {
    return { key: 'idle', label: '可训练', hint: '空闲，可下发新任务' }
  }
  return { key: 'unknown', label: nodeStatusLabel[n.status] || n.status, hint: '' }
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

const idleNodes = computed(() => nodes.value.filter((n) => nodeAvail(n).key === 'idle'))
const busyNodes = computed(() => nodes.value.filter((n) => nodeAvail(n).key === 'busy'))

/** 任务列表选中行 → 下方显示详情（含完整 logTail） */
const selectedJobId = ref(null)
const selectedJobDetail = ref(null)
const selectedJob = computed(() => {
  if (selectedJobId.value == null) return null
  if (selectedJobDetail.value?.id === selectedJobId.value) return selectedJobDetail.value
  return jobs.value.find((j) => j.id === selectedJobId.value) || null
})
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
    const isProgress =
      /\d+\s*%/.test(line) &&
      (/it\/s/i.test(line) || /[━─╸═\-|]{3,}/.test(line) || /\d+\s*\/\s*\d+/.test(line))
    if (isProgress) {
      const m = line.match(/^(.{0,48}?)(?:\s+\d+\s*%|\s+\d+\s*\/\s*\d+)/)
      const key = (m && m[1] ? m[1] : 'progress').replace(/\s+/g, ' ').trim() || 'progress'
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

const selectedJobLog = computed(() => {
  const j = selectedJob.value
  if (!j) return ''
  const parts = []
  if (j.error) parts.push(`[错误]\n${sanitizeTrainLog(j.error)}`)
  if (j.logTail) parts.push(sanitizeTrainLog(j.logTail))
  return parts.join('\n\n') || '暂无日志（任务排队/刚启动时可能为空，稍后刷新）'
})

const selectedHistory = computed(() => {
  const h = selectedJob.value?.progress?.history
  return Array.isArray(h) ? h : []
})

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
    map50: m.map50 ?? last.map50,
    map50_95: m.map50_95 ?? last.map50_95,
    precision: m.precision ?? last.precision,
    recall: m.recall ?? last.recall,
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
  const box = seriesFromHistory(hist, 'box_loss')
  const cls = seriesFromHistory(hist, 'cls_loss')
  const dfl = seriesFromHistory(hist, 'dfl_loss')
  if (box.length + cls.length + dfl.length < 2) return null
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
    series: [
      {
        name: 'box',
        type: 'line',
        showSymbol: box.length < 24,
        symbolSize: 5,
        smooth: 0.25,
        data: box,
        lineStyle: { width: 2, color: '#5ee0d8' },
        itemStyle: { color: '#5ee0d8' },
      },
      {
        name: 'cls',
        type: 'line',
        showSymbol: cls.length < 24,
        symbolSize: 5,
        smooth: 0.25,
        data: cls,
        lineStyle: { width: 2, color: '#f0a060' },
        itemStyle: { color: '#f0a060' },
      },
      {
        name: 'dfl',
        type: 'line',
        showSymbol: dfl.length < 24,
        symbolSize: 5,
        smooth: 0.25,
        data: dfl,
        lineStyle: { width: 2, color: '#8ab4f8' },
        itemStyle: { color: '#8ab4f8' },
      },
    ],
  }
})

const mapChartOption = computed(() => {
  const hist = selectedHistory.value
  const map50 = seriesFromHistory(hist, 'map50')
  const map95 = seriesFromHistory(hist, 'map50_95')
  if (!map50.length && !map95.length) return null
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
      name: 'mAP',
      nameLocation: 'middle',
      nameGap: 36,
      nameTextStyle: { color: 'rgba(180, 200, 220, 0.7)', fontSize: 11 },
      min: 0,
      max: (extent) => Math.min(1, Math.max(0.1, (extent.max || 0) * 1.15)),
      ...CHART_AXIS,
    },
    series: [
      {
        name: 'mAP50',
        type: 'line',
        showSymbol: map50.length < 24,
        symbolSize: 5,
        smooth: 0.25,
        data: map50,
        lineStyle: { width: 2, color: '#3cb371' },
        itemStyle: { color: '#3cb371' },
        areaStyle: { color: 'rgba(60, 179, 113, 0.08)' },
      },
      {
        name: 'mAP50-95',
        type: 'line',
        showSymbol: map95.length < 24,
        symbolSize: 5,
        smooth: 0.25,
        data: map95,
        lineStyle: { width: 2, color: '#c9a227' },
        itemStyle: { color: '#c9a227' },
      },
    ],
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
              <div class="head-meta">
                <el-tag size="small" type="info">共 {{ jobTotal }}</el-tag>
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
            >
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
              <el-table-column label="参数" min-width="140" show-overflow-tooltip>
                <template #default="{ row }">
                  <span class="desc">
                    {{ row.params?.model }} · ep{{ row.params?.epochs }} ·
                    {{ row.params?.imgsz }} · b{{ row.params?.batch }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="96" align="center">
                <template #default="{ row }">
                  <el-tag size="small" :type="jobTagType(row.status)">
                    {{ jobStatusLabel[row.status] || row.status }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="进度" min-width="130">
                <template #default="{ row }">
                  <div class="progress-cell">
                    <el-progress
                      v-if="row.progress?.epoch != null && row.progress?.epochs"
                      :percentage="jobProgressPct(row)"
                      :stroke-width="6"
                      :show-text="false"
                      :status="
                        row.status === 'succeeded'
                          ? 'success'
                          : row.status === 'failed'
                            ? 'exception'
                            : undefined
                      "
                    />
                    <span class="desc">{{ progressText(row) }}</span>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="开始时间" width="168" show-overflow-tooltip>
                <template #default="{ row }">
                  <span class="desc mono">{{ fmtDateTime(row.startedAt) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="结束时间" width="168" show-overflow-tooltip>
                <template #default="{ row }">
                  <span class="desc mono">{{ fmtDateTime(row.finishedAt) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="168" align="right">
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
                <el-tag size="small" :type="jobTagType(selectedJob.status)">
                  {{ jobStatusLabel[selectedJob.status] || selectedJob.status }}
                </el-tag>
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

            <div v-if="selectedLatestMetrics" class="metric-kpis">
              <div class="kpi">
                <span>Epoch</span>
                <strong>
                  {{ selectedLatestMetrics.epoch ?? '—' }}/{{ selectedLatestMetrics.epochs ?? '—' }}
                </strong>
              </div>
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
                  <strong>验证 mAP</strong>
                </header>
                <VChart
                  v-if="mapChartOption"
                  class="echart"
                  :option="mapChartOption"
                  autoresize
                />
                <p v-else class="chart-empty">验证 mAP 将在各 epoch 验证后出现</p>
              </div>
            </div>

            <header class="section-head log-head">
              <strong>训练日志</strong>
              <span>已清洗进度条刷屏</span>
            </header>
            <pre class="log-pre">{{ selectedJobLog }}</pre>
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
              <el-table-column label="当前训练" min-width="160">
                <template #default="{ row }">
                  <template v-if="runningJobOf(row)">
                    <div class="train-meta clip" :title="jobProgressText(runningJobOf(row))">
                      #{{ runningJobOf(row).id }}
                      · {{ runningJobOf(row).datasetName || '数据集 ' + runningJobOf(row).datasetId }}
                    </div>
                    <el-progress
                      :percentage="jobProgressPct(runningJobOf(row))"
                      :stroke-width="6"
                      :show-text="false"
                    />
                    <div class="desc clip">{{ jobProgressText(runningJobOf(row)) }}</div>
                  </template>
                  <span v-else class="desc">空闲</span>
                </template>
              </el-table-column>
              <el-table-column label="GPU" min-width="110" show-overflow-tooltip>
                <template #default="{ row }">
                  <span class="metrics-text" :title="metricsTitle(row) || gpuSummary(row)">
                    {{ gpuSummary(row) }}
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
      title="新建 YOLO 检测训练"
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
                :disabled="nodeAvail(n).key !== 'idle'"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="网络结构">
            <el-select v-model="jobForm.model" style="width: 100%">
              <el-option
                v-for="m in MODEL_OPTIONS"
                :key="m.value"
                :label="m.label"
                :value="m.value"
              />
            </el-select>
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
            训练设备由脚本自动选择 GPU（cuda:0）；无显卡将直接失败，不会退回 CPU。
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
          验证集默认 0.2；VOC 建议 YOLO11s/m、Epochs≥100、imgsz=640，Batch 按显存调整。
        </p>
      </el-form>
      <template #footer>
        <el-button @click="showCreateJob = false">取消</el-button>
        <el-button
          type="primary"
          :loading="loading"
          :disabled="!jobForm.datasetId || !jobForm.nodeId"
          @click="createJob"
        >
          {{ loading ? '提交中…' : '开始训练' }}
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
.list-hint {
  color: var(--text-muted);
  font-size: 0.72rem;
  letter-spacing: 0.02em;
  text-transform: none;
  font-family: inherit;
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
  flex-direction: column;
  gap: 0.2rem;
  min-width: 0;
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
  padding: 0.75rem 0.85rem;
  max-height: 360px;
  overflow: auto;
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
