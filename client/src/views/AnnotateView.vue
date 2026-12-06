<script setup>
import { computed, customRef, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import http from '../api/http'
import AnnotationCanvas from '../components/editor/AnnotationCanvas.vue'
import { useAuth } from '../composables/useAuth'
import { openConfirm } from '../composables/confirmDialog'
import { statusLabel } from '../composables/imageStatus'
import { toolLabel } from '../composables/toolLabels'

const STATUS_TAG_TYPE = {
  pending: 'info',
  in_progress: 'warning',
  submitted: '',
  approved: 'success',
  rejected: 'danger',
}
function statusTagType(s) {
  return STATUS_TAG_TYPE[s] ?? 'info'
}

const route = useRoute()
const router = useRouter()
const { user, canAnnotate, canReview } = useAuth()

const projectId = computed(() => route.params.id)
const imageId = computed(() => route.params.imageId)

const project = ref(null)
const payload = ref(null)
const annotations = ref([])
/** null/'select' = 选择模式；bbox|polygon|brush = 标注模式 */
const tool = ref('bbox')
const activeLabelId = ref(null)
const selectedId = ref(null)
const saving = ref(false)
/** 赋值非空文案时自动用 ElMessage 提示（保持原 message/error 赋值逻辑不变） */
function toastRef(type, duration) {
  let value = ''
  return customRef((track, trigger) => ({
    get() {
      track()
      return value
    },
    set(v) {
      value = v
      if (v) ElMessage({ message: v, type, duration, grouping: true })
      trigger()
    },
  }))
}
const message = toastRef('success', 1800)
const error = toastRef('error', 3500)
const queue = ref([])
const autoSaveTimer = ref(null)

const labels = computed(() => project.value?.labels || [])
const tools = computed(() => project.value?.tools || ['bbox'])
const status = computed(() => payload.value?.status)
const imageUrl = computed(() => (payload.value ? `/uploads/${payload.value.path}` : ''))
const readOnly = computed(() => {
  // 已通过 / 只读用户：不可编辑
  if (status.value === 'approved') return true
  if (user.value?.role === 'viewer') return true
  // 系统管理员可改（除已通过）
  if (canReview.value) return false
  // 标注员：已提交后只读
  return status.value === 'submitted' || !canAnnotate.value
})

const isSelectMode = computed(() => !tool.value || tool.value === 'select')
const modeHint = computed(() => {
  if (readOnly.value) return '只读模式'
  if (isSelectMode.value) return '选择模式（右键已退出标注，请点左侧工具继续画）'
  return `标注模式 · ${toolLabel(tool.value)}（右键可退出到选择模式）`
})

function enterSelectMode() {
  if (readOnly.value) return
  tool.value = 'select'
  message.value = '已进入选择模式，点击左侧工具可继续标注'
}

function setTool(t) {
  tool.value = t
}
const classification = computed({
  get() {
    return annotations.value.find((a) => a.type === 'classification')?.labelId || null
  },
  set(labelId) {
    const rest = annotations.value.filter((a) => a.type !== 'classification')
    if (labelId) {
      annotations.value = [
        ...rest,
        { id: 'cls', type: 'classification', labelId, geometry: {} },
      ]
    } else {
      annotations.value = rest
    }
    scheduleSave()
  },
})

async function loadProject() {
  const { data } = await http.get(`/projects/${projectId.value}`)
  project.value = data
  if (!activeLabelId.value && data.labels?.[0]) {
    activeLabelId.value = data.labels[0].id
  }
  if (tools.value.includes('bbox')) tool.value = 'bbox'
  else tool.value = tools.value.find((t) => t !== 'classification') || 'select'
}

async function loadQueue() {
  // 旧 reviewer 走审核队列；管理员/标注员走待标队列
  const mode = user.value?.role === 'reviewer' ? 'review' : 'annotate'
  const { data } = await http.get(`/projects/${projectId.value}/images/queue`, { params: { mode } })
  queue.value = data
}

async function hydrateMasks(list) {
  const out = []
  for (const a of list) {
    const item = { ...a, geometry: a.geometry || {} }
    if (a.type === 'brush' && a.maskPath) {
      item._maskImage = await loadMaskImage(`/uploads/${a.maskPath}`)
    }
    out.push(item)
  }
  return out
}

function loadMaskImage(url) {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = url
  })
}

async function loadImage(id) {
  error.value = ''
  message.value = ''
  selectedId.value = null
  const { data } = await http.get(`/images/${id}`)
  payload.value = data
  project.value = {
    ...data.project,
    labels: data.project ? (await http.get(`/projects/${projectId.value}`)).data.labels : labels.value,
  }
  // refresh labels from project endpoint
  const p = await http.get(`/projects/${projectId.value}`)
  project.value = p.data
  annotations.value = await hydrateMasks(data.annotations || [])
  if (!route.params.imageId || String(route.params.imageId) !== String(id)) {
    router.replace(`/projects/${projectId.value}/annotate/${id}`)
  }
}

async function ensureImage() {
  await loadQueue()
  if (imageId.value) {
    await loadImage(imageId.value)
    return
  }
  if (queue.value[0]) {
    await loadImage(queue.value[0].id)
  } else {
    payload.value = null
  }
}

function serializableAnnotations() {
  return annotations.value.map(({ id, type, labelId, geometry, maskPath }) => ({
    id: typeof id === 'number' ? id : undefined,
    type,
    labelId,
    geometry: geometry || {},
    maskPath: maskPath || null,
  }))
}

async function save() {
  if (!payload.value || readOnly.value) return
  saving.value = true
  error.value = ''
  try {
    const { data } = await http.put(`/images/${payload.value.id}/annotations`, {
      annotations: serializableAnnotations(),
    })
    payload.value = { ...payload.value, ...data.image }
    message.value = '已保存 ' + new Date().toLocaleTimeString()
  } catch (e) {
    error.value = e.response?.data?.error || '保存失败'
  } finally {
    saving.value = false
  }
}

function scheduleSave() {
  if (readOnly.value) return
  clearTimeout(autoSaveTimer.value)
  autoSaveTimer.value = setTimeout(save, 800)
}

async function onBrushDone({ blob, labelId, tempId }) {
  const fd = new FormData()
  fd.append('mask', blob, 'mask.png')
  const { data } = await http.post(`/images/${payload.value.id}/masks`, fd)
  const maskImage = await loadMaskImage(data.url)
  annotations.value = [
    ...annotations.value.filter((a) => a.type !== 'background'),
    {
      id: tempId,
      type: 'brush',
      labelId,
      geometry: {},
      maskPath: data.maskPath,
      _maskImage: maskImage,
    },
  ]
  scheduleSave()
}

function removeSelected(id = selectedId.value) {
  if (!id || readOnly.value) return
  annotations.value = annotations.value.filter((a) => a.id !== id)
  if (selectedId.value === id) selectedId.value = null
  scheduleSave()
}

const instanceAnns = computed(() =>
  annotations.value.filter((a) => a.type !== 'classification' && a.type !== 'background')
)

const isBackgroundImage = computed(() =>
  annotations.value.some((a) => a.type === 'background')
)

function onAnnotationsUpdate(v) {
  const next = Array.isArray(v) ? v : []
  const hasInstance = next.some(
    (a) => a.type !== 'classification' && a.type !== 'background'
  )
  annotations.value = hasInstance
    ? next.filter((a) => a.type !== 'background')
    : next
  scheduleSave()
}

async function markAsBackground() {
  if (readOnly.value) return
  const hasInstances = instanceAnns.value.length > 0
  if (hasInstances) {
    const ok = await openConfirm({
      title: '标记为无目标？',
      message:
        '将清除本图全部实例标注（框/多边形/画笔），并标记为「无目标」背景图，用于压误检训练。图像分类标注会保留。',
      confirmText: '标记无目标',
      danger: true,
    })
    if (!ok) return
  }
  const keep = annotations.value.filter((a) => a.type === 'classification')
  annotations.value = [
    ...keep,
    { id: 'bg', type: 'background', labelId: null, geometry: {} },
  ]
  selectedId.value = null
  enterSelectMode()
  scheduleSave()
  message.value = '已标记为无目标（背景图）'
}

function clearBackgroundMark() {
  if (readOnly.value) return
  annotations.value = annotations.value.filter((a) => a.type !== 'background')
  scheduleSave()
  message.value = '已取消无目标标记'
}

async function requestClearAll() {
  if (readOnly.value) return
  if (
    !instanceAnns.value.length &&
    !isBackgroundImage.value &&
    !annotations.value.some((a) => a.type === 'classification')
  ) {
    return
  }
  const ok = await openConfirm({
    title: '清空全部标注？',
    message: '将删除本图全部实例、无目标标记与图像分类，且会自动保存。此操作不可从本页撤销。',
    confirmText: '确认清空',
    danger: true,
  })
  if (!ok) return
  annotations.value = []
  selectedId.value = null
  scheduleSave()
  message.value = '已清空全部标注'
}

async function submit() {
  await save()
  await http.post(`/images/${payload.value.id}/submit`)
  message.value = '已提交审核'
  await nextImage()
}

async function withdraw() {
  error.value = ''
  try {
    await http.post(`/images/${payload.value.id}/withdraw`)
    message.value = '已撤回，可继续编辑'
    await loadImage(payload.value.id)
    await loadQueue()
    await loadAllImages()
  } catch (e) {
    error.value = e.response?.data?.error || '撤回失败'
  }
}

async function approve() {
  await http.post(`/images/${payload.value.id}/approve`)
  message.value = '已通过'
  await nextImage()
}

async function reject() {
  const reason = await openConfirm({
    title: '打回标注',
    message: '请填写驳回原因，便于标注员修改。',
    confirmText: '确认打回',
    danger: true,
    prompt: true,
    promptPlaceholder: '驳回原因',
    promptDefault: '需要修改',
  })
  if (reason == null) return
  await http.post(`/images/${payload.value.id}/reject`, {
    reason: reason.trim() || '需要修改',
  })
  message.value = '已驳回'
  await nextImage()
}

const canWithdraw = computed(() => {
  if (status.value !== 'submitted' || !canAnnotate.value) return false
  if (canReview.value) return true
  return (
    !payload.value?.assignedToId || payload.value.assignedToId === user.value?.id
  )
})

/** 已通过不再显示「通过」；仅已提交可审 */
const canApprove = computed(
  () => canReview.value && !!payload.value && status.value === 'submitted'
)

const imagesAll = ref([])

/** 上一张/下一张统一按项目全量列表（按 id）切换，不区分标注/审核队列 */
const navIndex = computed(() =>
  payload.value?.id
    ? imagesAll.value.findIndex((i) => i.id === payload.value.id)
    : -1
)
const canPrev = computed(() => navIndex.value > 0)
const canNext = computed(
  () => navIndex.value >= 0 && navIndex.value < imagesAll.value.length - 1
)

async function nextImage() {
  await loadAllImages()
  await loadQueue()
  const idx = imagesAll.value.findIndex((i) => i.id === payload.value?.id)
  const next = idx >= 0 ? imagesAll.value[idx + 1] : null
  if (next) await loadImage(next.id)
  else {
    payload.value = null
    message.value = '已无更多图片'
  }
}

async function prevImage() {
  await loadAllImages()
  const idx = imagesAll.value.findIndex((i) => i.id === payload.value?.id)
  if (idx > 0) await loadImage(imagesAll.value[idx - 1].id)
}

async function loadAllImages() {
  const { data } = await http.get(`/projects/${projectId.value}/images`, {
    params: { idsOnly: 1 },
  })
  const ids = data?.ids || (Array.isArray(data) ? data.map((x) => x.id) : [])
  imagesAll.value = ids.map((id) => ({ id }))
}

function onKey(e) {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable)
    return
  if (e.ctrlKey || e.metaKey || e.altKey) {
    if ((e.key === 's' || e.key === 'S') && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      save()
    }
    return
  }
  if (e.key === 'Delete' || e.key === 'Backspace') removeSelected()
  if (e.key === '1') setTool('bbox')
  if (e.key === '2') setTool('polygon')
  if (e.key === '3') setTool('brush')
  if (e.key === 'Escape') enterSelectMode()

  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
  if ((k === 'a' || k === 'ArrowLeft') && canPrev.value) {
    e.preventDefault()
    prevImage()
  }
  if ((k === 'd' || k === 'ArrowRight') && canNext.value) {
    e.preventDefault()
    nextImage()
  }
  if (k === 'w' && payload.value && !readOnly.value && canAnnotate.value) {
    e.preventDefault()
    submit()
  }
  if (k === 'q' && payload.value && canWithdraw.value) {
    e.preventDefault()
    withdraw()
  }
  if (k === 'e' && canApprove.value) {
    e.preventDefault()
    approve()
  }
  if (k === 'r' && canReview.value && payload.value) {
    e.preventDefault()
    reject()
  }
}

watch(annotations, () => {}, { deep: true })

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  await loadProject()
  await loadAllImages()
  await ensureImage()
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKey)
  clearTimeout(autoSaveTimer.value)
})
</script>

<template>
  <div class="page annotate" @contextmenu.prevent="enterSelectMode">
    <div class="page-hero">
      <div class="page-actions">
        <el-button @click="router.push(`/projects/${projectId}`)">返回项目</el-button>
        <h1 style="margin: 0; font-size: 1.2rem">
          标注
          <span v-if="payload" class="muted">#{{ payload.id }} · {{ payload.originalName }}</span>
        </h1>
        <el-tag v-if="status" :type="statusTagType(status)">{{ statusLabel(status) }}</el-tag>
      </div>
      <div class="page-actions">
        <el-button title="快捷键 A" :disabled="!canPrev" @click="prevImage">上一张 (A)</el-button>
        <el-button title="快捷键 D" :disabled="!canNext" @click="nextImage">下一张 (D)</el-button>
        <template v-if="payload">
          <el-button
            v-if="!readOnly && canAnnotate"
            type="success"
            title="快捷键 W"
            @click="submit"
          >
            提交审核 (W)
          </el-button>
          <el-button v-if="canWithdraw" title="快捷键 Q" @click="withdraw">撤回 (Q)</el-button>
          <el-button v-if="canApprove" type="success" title="快捷键 E" @click="approve">
            通过 (E)
          </el-button>
          <el-button v-if="canReview" type="danger" title="快捷键 R" @click="reject">
            打回 (R)
          </el-button>
        </template>
      </div>
    </div>

    <el-alert
      v-if="payload?.rejectReason"
      class="reject-banner"
      type="error"
      show-icon
      :closable="false"
      :title="`驳回原因：${payload.rejectReason}`"
    />

    <div v-if="payload" class="workspace">
      <aside class="side">
        <section class="side-section">
          <h3>工具</h3>
          <p class="mode-hint" :class="{ readonly: readOnly, select: isSelectMode }">
            {{ modeHint }}
          </p>
          <div class="tool-palette" role="toolbar" aria-label="标注工具">
            <button
              type="button"
              class="tool-tile"
              :class="{ active: isSelectMode }"
              :disabled="readOnly"
              title="选择 / Esc / 右键"
              @click="enterSelectMode"
            >
              <svg class="tool-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  d="M5 3l6.5 16.5 2-6 6-2L5 3z"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linejoin="round"
                />
              </svg>
              <span class="tool-tile-text">
                <strong>选择</strong>
                <em>Esc / 右键</em>
              </span>
            </button>
            <button
              v-for="t in tools.filter((x) => x !== 'classification')"
              :key="t"
              type="button"
              class="tool-tile"
              :class="{ active: tool === t }"
              :disabled="readOnly"
              :title="toolLabel(t)"
              @click="setTool(t)"
            >
              <svg v-if="t === 'bbox'" class="tool-icon" viewBox="0 0 24 24" aria-hidden="true">
                <rect
                  x="4"
                  y="6"
                  width="16"
                  height="12"
                  rx="1.5"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                />
              </svg>
              <svg
                v-else-if="t === 'polygon'"
                class="tool-icon"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <polygon
                  points="12,3 21,9 18,20 6,20 3,9"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linejoin="round"
                />
              </svg>
              <svg
                v-else-if="t === 'brush'"
                class="tool-icon"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path
                  d="M4 20c2.5-1 4-3.2 4-5.2C8 12.5 6.5 11 4.8 11 3.1 11 2 12.3 2 14c0 3 2 5 2 6z"
                  fill="currentColor"
                  opacity="0.9"
                />
                <path
                  d="M14.5 3.5l6 6-9.2 9.2c-.5.5-1.2.8-1.9.9l-3.1.4.4-3.1c.1-.7.4-1.4.9-1.9L14.5 3.5z"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linejoin="round"
                />
              </svg>
              <span class="tool-tile-text">
                <strong>{{ toolLabel(t) }}</strong>
                <em v-if="t === 'bbox'">快捷键 1</em>
                <em v-else-if="t === 'polygon'">快捷键 2</em>
                <em v-else-if="t === 'brush'">快捷键 3</em>
              </span>
            </button>
          </div>
        </section>

        <section class="side-section">
          <h3>标签</h3>
          <div class="label-list">
            <button
              v-for="l in labels"
              :key="l.id"
              type="button"
              class="label-btn"
              :class="{ active: activeLabelId === l.id }"
              :style="{ '--c': l.color }"
              @click="activeLabelId = l.id"
            >
              <span class="swatch" :style="{ background: l.color }" />
              {{ l.name }}
            </button>
          </div>
        </section>

        <section v-if="tools.includes('classification')" class="side-section">
          <h3>图像分类</h3>
          <div class="cls-grid">
            <button
              v-for="l in labels"
              :key="'cls-' + l.id"
              type="button"
              class="cls-btn"
              :class="{ active: classification === l.id }"
              :style="{ '--c': l.color }"
              :disabled="readOnly"
              @click="classification = classification === l.id ? null : l.id"
            >
              <span class="swatch" :style="{ background: l.color }" />
              {{ l.name }}
            </button>
          </div>
          <p v-if="!labels.length" class="muted side-note">暂无标签</p>
          <p class="muted side-note">点击即整图分类；再点一次可取消</p>
        </section>

        <section class="side-section">
          <h3>实例</h3>
          <ul class="ann-list">
            <li
              v-for="a in instanceAnns"
              :key="a.id"
              :class="{ active: selectedId === a.id }"
              @click="selectedId = a.id"
            >
              {{ toolLabel(a.type) }} · {{ labels.find((l) => l.id === a.labelId)?.name || '-' }}
            </li>
            <li v-if="!instanceAnns.length" class="muted empty-ann">暂无实例标注</li>
          </ul>
          <p v-if="isBackgroundImage" class="bg-mark-hint">
            已标记为<strong>无目标</strong>（训练时作背景负样本）
          </p>
          <div v-if="!readOnly" class="ann-actions">
            <el-button type="danger" :disabled="!selectedId" @click="removeSelected()">
              删除选中
            </el-button>
            <el-button
              v-if="!isBackgroundImage"
              :disabled="readOnly"
              @click="markAsBackground"
            >
              标记无目标
            </el-button>
            <el-button v-else @click="clearBackgroundMark">取消无目标</el-button>
            <el-button :disabled="!annotations.length" @click="requestClearAll">清空全部</el-button>
          </div>
        </section>

        <p class="muted side-hotkeys">
          快捷键：A/D 切图 · W 提交 · Q 撤回 · E 通过 · R 打回 · 1/2/3 工具 · Esc/右键 选择 · Del
          删除 · Ctrl+滚轮缩放（标注自动保存）
        </p>
      </aside>

      <AnnotationCanvas
        :image-url="imageUrl"
        :annotations="annotations"
        :labels="labels"
        :tool="tool"
        :active-label-id="activeLabelId"
        :selected-id="selectedId"
        :read-only="readOnly"
        @update:annotations="onAnnotationsUpdate"
        @select="(id) => (selectedId = id)"
        @remove="removeSelected"
        @enter-select-mode="enterSelectMode"
        @brush-done="onBrushDone"
      />
    </div>
    <el-empty v-else description="当前队列没有可处理的图片。" />
  </div>
</template>

<style scoped>
.annotate {
  max-width: none;
  position: relative;
}
.muted {
  color: var(--el-text-color-secondary);
}
.reject-banner {
  margin: 0 0 0.75rem;
}
.workspace {
  display: grid;
  grid-template-columns: 268px minmax(0, 1fr);
  gap: 1rem 1.25rem;
  align-items: stretch;
  width: 100%;
  min-height: calc(100vh - 148px);
}
.side {
  position: sticky;
  top: 72px;
  min-width: 0;
  align-self: start;
  display: flex;
  flex-direction: column;
  gap: 1.15rem;
  padding: 0.85rem 1rem 1rem 0;
  border-right: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
  max-height: calc(100vh - 96px);
  overflow: auto;
}
.side-section {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}
.side h3 {
  margin: 0;
  font-size: 0.78rem;
  font-weight: 650;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.mode-hint {
  margin: 0;
  padding: 0.55rem 0.7rem;
  border-radius: var(--radius);
  border: 1px solid color-mix(in srgb, var(--accent) 35%, var(--border));
  background: var(--accent-soft);
  color: var(--accent-strong);
  font-size: 0.76rem;
  line-height: 1.45;
}
.mode-hint.select {
  border-color: color-mix(in srgb, var(--warn) 45%, var(--border));
  background: rgba(212, 160, 23, 0.12);
  color: #e8c04a;
}
.mode-hint.readonly {
  border-color: color-mix(in srgb, var(--border) 70%, transparent);
  background: var(--hover-wash);
  color: var(--text-muted);
}
.tool-palette {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding: 0.55rem;
  border-radius: 8px;
  background: var(--hover-wash);
  border: 1px solid color-mix(in srgb, var(--border) 40%, transparent);
}
.tool-tile {
  appearance: none;
  width: 100%;
  margin: 0;
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr);
  align-items: center;
  gap: 0.7rem;
  padding: 0.7rem 0.75rem;
  border-radius: 7px;
  border: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
  background: color-mix(in srgb, var(--bg-panel) 70%, transparent);
  color: var(--text);
  cursor: pointer;
  text-align: left;
  transition:
    border-color 0.15s ease,
    background 0.15s ease,
    color 0.15s ease;
}
.tool-tile:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  color: var(--text-h);
}
.tool-tile.active {
  border-color: color-mix(in srgb, var(--accent) 65%, var(--border));
  background: var(--accent-soft);
  color: var(--accent-strong);
  box-shadow: inset 2px 0 0 var(--accent);
}
.tool-tile:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.tool-icon {
  width: 22px;
  height: 22px;
  margin: 0 auto;
  flex-shrink: 0;
  color: inherit;
}
.tool-tile-text {
  display: flex;
  flex-direction: column;
  gap: 0.12rem;
  min-width: 0;
}
.tool-tile-text strong {
  font-size: 0.9rem;
  font-weight: 600;
  color: inherit;
}
.tool-tile-text em {
  font-style: normal;
  font-size: 0.7rem;
  color: var(--text-muted);
}
.tool-tile.active .tool-tile-text em {
  color: color-mix(in srgb, var(--accent-strong) 70%, var(--text-muted));
}
.label-list,
.cls-grid {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.label-btn,
.cls-btn {
  appearance: none;
  width: 100%;
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 0.55rem;
  justify-content: flex-start;
  padding: 0.55rem 0.7rem;
  border-radius: 7px;
  border: 1px solid color-mix(in srgb, var(--c) 45%, var(--border));
  background: color-mix(in srgb, var(--bg-panel) 65%, transparent);
  color: var(--text);
  cursor: pointer;
  font: inherit;
  font-size: 0.86rem;
  text-align: left;
}
.label-btn:hover,
.cls-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--c) 12%, transparent);
}
.label-btn.active,
.cls-btn.active {
  outline: 2px solid var(--c);
  outline-offset: 0;
  background: color-mix(in srgb, var(--c) 18%, transparent);
  font-weight: 600;
  color: var(--text-h);
}
.cls-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.swatch {
  width: 12px;
  height: 12px;
  border-radius: 3px;
  flex-shrink: 0;
}
.side-note {
  margin: 0;
  font-size: 0.75rem;
  line-height: 1.4;
}
.ann-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 220px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}
.ann-list li {
  padding: 0.45rem 0.55rem;
  border-radius: 6px;
  cursor: pointer;
  font-size: 0.86rem;
}
.ann-list li.active,
.ann-list li:hover {
  background: var(--hover-wash);
}
.ann-list li.active {
  color: var(--accent-strong);
  box-shadow: inset 2px 0 0 var(--accent);
}
.bg-mark-hint {
  margin: 0 0 0.55rem;
  padding: 0.45rem 0.55rem;
  border-radius: 6px;
  font-size: 0.8rem;
  line-height: 1.4;
  color: var(--text);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent) 35%, var(--border));
}
.bg-mark-hint strong {
  font-weight: 600;
  color: var(--accent-strong, var(--accent));
}
.ann-list li.empty-ann {
  cursor: default;
  opacity: 0.7;
}
.ann-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.ann-actions :deep(.el-button) {
  margin: 0;
}
.side-hotkeys {
  margin: 0;
  font-size: 0.74rem;
  line-height: 1.5;
  padding-top: 0.15rem;
  border-top: 1px solid color-mix(in srgb, var(--border) 40%, transparent);
}
@media (max-width: 900px) {
  .workspace {
    grid-template-columns: 1fr;
  }
  .side {
    position: static;
    max-height: none;
    padding-right: 0;
    border-right: none;
    border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
    padding-bottom: 1rem;
  }
}
</style>
