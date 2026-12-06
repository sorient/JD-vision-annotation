<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { renderAdjustedImage } from '../../composables/imageViewAdjust'

const props = defineProps({
  imageUrl: { type: String, required: true },
  annotations: { type: Array, default: () => [] },
  labels: { type: Array, default: () => [] },
  tool: { type: String, default: 'bbox' },
  activeLabelId: { type: Number, default: null },
  selectedId: { type: [Number, String], default: null },
  readOnly: { type: Boolean, default: false },
})

const emit = defineEmits(['update:annotations', 'select', 'brush-done', 'remove', 'enter-select-mode'])

const stageRef = ref(null)
const containerRef = ref(null)
const viewportRef = ref(null)
/** 原始图（未调色） */
const sourceImage = ref(null)
/** 舞台显示图（可经 gamma/对比度/亮度） */
const imageObj = ref(null)
const fitScale = ref(1)
const userZoom = ref(1)
const scale = computed(() => fitScale.value * userZoom.value)
const stageSize = ref({ width: 800, height: 500 })
const drawing = ref(null)
const brushPoints = ref([])
const cursorPos = ref(null)
const dragHandle = ref(null) // { annId, kind: 'poly'|'bbox', index?, corner? }
const dragMove = ref(null) // { annId, lastX, lastY }
const dashOffset = ref(0)
const hoverHandle = ref(null)
const hoverInsideSelected = ref(false)
const brightness = ref(0)
const contrast = ref(0)
const gamma = ref(1)
let antsTimer = null
let filterTimer = null
let resizeObs = null
/** 多边形双击结束：记录上一次加点 */
let lastPolyClick = { t: 0, x: 0, y: 0 }

const brushColor = computed(() => labelColor(props.activeLabelId))
const natural = ref({ width: 1, height: 1 })
const HANDLE_HIT = 10 // 屏幕像素命中半径
const DBL_MS = 450
const DBL_DIST_PX = 22 // 舞台像素内视为同一位置双击
const ZOOM_MIN = 0.1
const ZOOM_MAX = 8

const zoomPercent = computed(() => Math.round(userZoom.value * 100))

function labelColor(id) {
  return props.labels.find((l) => l.id === id)?.color || '#3d9cf0'
}

function labelName(id) {
  return props.labels.find((l) => l.id === id)?.name || ''
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v))
}

function applyStageSize() {
  if (!natural.value.width) return
  const s = fitScale.value * userZoom.value
  stageSize.value = {
    width: Math.max(1, Math.round(natural.value.width * s)),
    height: Math.max(1, Math.round(natural.value.height * s)),
  }
}

function rebuildDisplayImage() {
  const src = sourceImage.value
  if (!src) return
  const needAdjust =
    brightness.value !== 0 || contrast.value !== 0 || Math.abs(gamma.value - 1) >= 0.001
  if (!needAdjust) {
    imageObj.value = src
    return
  }
  imageObj.value = renderAdjustedImage(
    src,
    { width: natural.value.width, height: natural.value.height },
    {
      brightness: brightness.value,
      contrast: contrast.value,
      gamma: gamma.value,
    }
  )
}

function scheduleFilterRebuild() {
  clearTimeout(filterTimer)
  filterTimer = setTimeout(() => rebuildDisplayImage(), 60)
}

function resetViewAdjust() {
  brightness.value = 0
  contrast.value = 0
  gamma.value = 1
  rebuildDisplayImage()
}

async function loadImage(url) {
  await new Promise((resolve, reject) => {
    const img = new window.Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      sourceImage.value = img
      natural.value = { width: img.naturalWidth, height: img.naturalHeight }
      brightness.value = 0
      contrast.value = 0
      gamma.value = 1
      userZoom.value = 1
      imageObj.value = img
      fit()
      resolve()
    }
    img.onerror = reject
    img.src = url
  })
}

/** 按当前视口尺寸适配图片（居中由 CSS flex 完成） */
function fit() {
  const el = viewportRef.value || containerRef.value
  if (!el || !sourceImage.value) return
  const pad = 8
  const maxW = Math.max(120, (el.clientWidth || 800) - pad)
  const maxH = Math.max(120, (el.clientHeight || 480) - pad)
  const nw = natural.value.width || 1
  const nh = natural.value.height || 1
  fitScale.value = Math.min(maxW / nw, maxH / nh)
  userZoom.value = 1
  applyStageSize()
}

function setUserZoom(z) {
  userZoom.value = clamp(z, ZOOM_MIN, ZOOM_MAX)
  applyStageSize()
}

function zoomBy(factor) {
  setUserZoom(userZoom.value * factor)
}

function onViewportWheel(e) {
  if (!sourceImage.value) return
  // Ctrl/Meta+滚轮缩放；触控板双指也可配合 ctrl
  if (!(e.ctrlKey || e.metaKey)) return
  e.preventDefault()
  const factor = e.deltaY > 0 ? 1 / 1.12 : 1.12
  zoomBy(factor)
}

function toImagePoint(evt) {
  const stage = stageRef.value?.getNode?.()
  if (!stage) return null
  const pos = stage.getPointerPosition()
  if (!pos) return null
  return { x: pos.x / scale.value, y: pos.y / scale.value }
}

function toStagePoint() {
  const stage = stageRef.value?.getNode?.()
  return stage?.getPointerPosition?.() || null
}

function localId() {
  return `tmp-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
}

function replaceAnn(id, patch) {
  emit(
    'update:annotations',
    props.annotations.map((a) => (a.id === id ? { ...a, ...patch } : a))
  )
}

function updateGeometry(id, geometry) {
  replaceAnn(id, { geometry })
}

const selectedAnn = computed(() =>
  props.annotations.find((a) => a.id === props.selectedId) || null
)

/** 选中标注的包围盒（舞台坐标） */
const selectionBounds = computed(() => {
  const ann = selectedAnn.value
  if (!ann) return null
  const s = scale.value
  if (ann.type === 'bbox') {
    const { x, y, w, h } = ann.geometry
    return { x: x * s, y: y * s, w: w * s, h: h * s }
  }
  if (ann.type === 'polygon') {
    const pts = ann.geometry.points || []
    if (pts.length < 2) return null
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (let i = 0; i < pts.length; i += 2) {
      minX = Math.min(minX, pts[i])
      maxX = Math.max(maxX, pts[i])
      minY = Math.min(minY, pts[i + 1])
      maxY = Math.max(maxY, pts[i + 1])
    }
    return {
      x: minX * s,
      y: minY * s,
      w: (maxX - minX) * s,
      h: (maxY - minY) * s,
    }
  }
  if (ann.type === 'brush') {
    return { x: 0, y: 0, w: stageSize.value.width, h: stageSize.value.height }
  }
  return null
})

const deleteBtnStyle = computed(() => {
  const b = selectionBounds.value
  if (!b) return { display: 'none' }
  return {
    left: `${b.x + b.w}px`,
    top: `${b.y}px`,
  }
})

/** 选中后可拖拽的控制点（舞台坐标） */
const editHandles = computed(() => {
  const ann = selectedAnn.value
  if (!ann || props.readOnly) return []
  const s = scale.value
  if (ann.type === 'bbox') {
    const { x, y, w, h } = ann.geometry
    const corners = [
      { id: 'tl', x: x * s, y: y * s, corner: 'tl' },
      { id: 'tr', x: (x + w) * s, y: y * s, corner: 'tr' },
      { id: 'br', x: (x + w) * s, y: (y + h) * s, corner: 'br' },
      { id: 'bl', x: x * s, y: (y + h) * s, corner: 'bl' },
    ]
    return corners.map((c) => ({ ...c, kind: 'bbox', annId: ann.id }))
  }
  if (ann.type === 'polygon') {
    const pts = ann.geometry.points || []
    const out = []
    for (let i = 0; i < pts.length; i += 2) {
      out.push({
        id: `p${i / 2}`,
        kind: 'poly',
        annId: ann.id,
        index: i / 2,
        x: pts[i] * s,
        y: pts[i + 1] * s,
      })
    }
    return out
  }
  return []
})

function hitHandle(stagePt) {
  if (!stagePt || !editHandles.value.length) return null
  const r = HANDLE_HIT
  let best = null
  let bestD = r * r
  for (const h of editHandles.value) {
    const dx = h.x - stagePt.x
    const dy = h.y - stagePt.y
    const d = dx * dx + dy * dy
    if (d <= bestD) {
      bestD = d
      best = h
    }
  }
  return best
}

function pointInPoly(px, py, pts) {
  let inside = false
  for (let i = 0, j = pts.length - 2; i < pts.length; i += 2) {
    const xi = pts[i]
    const yi = pts[i + 1]
    const xj = pts[j]
    const yj = pts[j + 1]
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi
    if (intersect) inside = !inside
    j = i
  }
  return inside
}

function pointInSelected(p) {
  const ann = selectedAnn.value
  if (!ann || !p) return false
  if (ann.type === 'bbox') {
    const { x, y, w, h } = ann.geometry
    return p.x >= x && p.x <= x + w && p.y >= y && p.y <= y + h
  }
  if (ann.type === 'polygon') {
    return pointInPoly(p.x, p.y, ann.geometry.points || [])
  }
  return false
}

function translateAnn(ann, dx, dy) {
  const W = natural.value.width
  const H = natural.value.height
  if (ann.type === 'bbox') {
    let { x, y, w, h } = ann.geometry
    x = clamp(x + dx, 0, Math.max(0, W - w))
    y = clamp(y + dy, 0, Math.max(0, H - h))
    updateGeometry(ann.id, { x, y, w, h })
    return
  }
  if (ann.type === 'polygon') {
    const pts = [...(ann.geometry.points || [])]
    if (pts.length < 2) return
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (let i = 0; i < pts.length; i += 2) {
      minX = Math.min(minX, pts[i])
      maxX = Math.max(maxX, pts[i])
      minY = Math.min(minY, pts[i + 1])
      maxY = Math.max(maxY, pts[i + 1])
    }
    let adx = dx
    let ady = dy
    if (minX + adx < 0) adx = -minX
    if (minY + ady < 0) ady = -minY
    if (maxX + adx > W) adx = W - maxX
    if (maxY + ady > H) ady = H - maxY
    for (let i = 0; i < pts.length; i += 2) {
      pts[i] += adx
      pts[i + 1] += ady
    }
    updateGeometry(ann.id, { points: pts })
  }
}

function findAnnAtImagePoint(p) {
  // 后画的优先
  for (let i = props.annotations.length - 1; i >= 0; i--) {
    const a = props.annotations[i]
    if (a.type === 'classification' || a.type === 'background') continue
    if (a.type === 'bbox') {
      const { x, y, w, h } = a.geometry
      if (p.x >= x && p.x <= x + w && p.y >= y && p.y <= y + h) return a
    } else if (a.type === 'polygon') {
      if (pointInPoly(p.x, p.y, a.geometry.points || [])) return a
    } else if (a.type === 'brush' && a._maskImage) {
      try {
        const img = a._maskImage
        const c = document.createElement('canvas')
        c.width = 1
        c.height = 1
        const ctx = c.getContext('2d', { willReadFrequently: true })
        const sx = Math.floor(clamp(p.x, 0, (img.naturalWidth || img.width) - 1))
        const sy = Math.floor(clamp(p.y, 0, (img.naturalHeight || img.height) - 1))
        ctx.drawImage(img, sx, sy, 1, 1, 0, 0, 1, 1)
        if (ctx.getImageData(0, 0, 1, 1).data[3] > 16) return a
      } catch {
        /* ignore */
      }
    }
  }
  return null
}

function isRightButton(evt) {
  const native = evt?.evt
  return native?.button === 2 || native?.which === 3
}

function cancelDrawing() {
  drawing.value = null
  brushPoints.value = []
  cursorPos.value = null
  lastPolyClick = { t: 0, x: 0, y: 0 }
}

function onMouseDown(evt) {
  // 右键：进入选择模式，不标注
  if (isRightButton(evt)) {
    evt.evt?.preventDefault?.()
    evt.cancelBubble = true
    cancelDrawing()
    dragHandle.value = null
    dragMove.value = null
    emit('enter-select-mode')
    return
  }

  if (props.readOnly) return
  const stagePt = toStagePoint()
  const handle = hitHandle(stagePt)
  if (handle) {
    dragHandle.value = handle
    dragMove.value = null
    evt.evt?.preventDefault?.()
    return
  }

  const p = toImagePoint(evt)
  if (!p) return

  // 选中后在框内拖动整体平移（绘制多边形进行中除外）
  if (
    selectedAnn.value &&
    !drawing.value &&
    pointInSelected(p) &&
    (selectedAnn.value.type === 'bbox' || selectedAnn.value.type === 'polygon')
  ) {
    dragMove.value = {
      annId: selectedAnn.value.id,
      lastX: p.x,
      lastY: p.y,
    }
    evt.evt?.preventDefault?.()
    return
  }

  // 选择模式：不新建标注
  if (!props.tool || props.tool === 'select' || props.tool === 'pan') return
  if (!props.activeLabelId) return

  // 正在画多边形时继续加点；否则开新绘制
  if (props.tool === 'bbox') {
    emit('select', null)
    lastPolyClick = { t: 0, x: 0, y: 0 }
    drawing.value = { type: 'bbox', x: p.x, y: p.y, w: 0, h: 0 }
  } else if (props.tool === 'polygon') {
    // 双击结束：已有 ≥2 点时，短时间内在相近位置再点一次即闭合
    if (drawing.value?.type === 'polygon' && drawing.value.points.length >= 4) {
      const now = Date.now()
      const stageDist =
        Math.hypot(p.x - lastPolyClick.x, p.y - lastPolyClick.y) * scale.value
      if (now - lastPolyClick.t <= DBL_MS && stageDist <= DBL_DIST_PX) {
        evt.cancelBubble = true
        evt.evt?.preventDefault?.()
        evt.evt?.stopPropagation?.()
        // 若当前还不足 3 点，先把这一点算进去再闭合
        if (drawing.value.points.length < 6) {
          drawing.value = {
            type: 'polygon',
            points: [...drawing.value.points, p.x, p.y],
          }
        }
        closePolygon()
        return
      }
    }
    if (!drawing.value || drawing.value.type !== 'polygon') {
      emit('select', null)
      drawing.value = { type: 'polygon', points: [p.x, p.y] }
    } else {
      drawing.value = {
        type: 'polygon',
        points: [...drawing.value.points, p.x, p.y],
      }
    }
    lastPolyClick = { t: Date.now(), x: p.x, y: p.y }
  } else if (props.tool === 'brush') {
    emit('select', null)
    lastPolyClick = { t: 0, x: 0, y: 0 }
    brushPoints.value = [p.x, p.y]
    drawing.value = { type: 'brush' }
  }
}

function onMouseMove(evt) {
  const p = toImagePoint(evt)
  if (p) cursorPos.value = p
  const stagePt = toStagePoint()
  hoverHandle.value = hitHandle(stagePt)
  hoverInsideSelected.value =
    !hoverHandle.value && !!p && pointInSelected(p) && !drawing.value

  if (dragMove.value && p && !props.readOnly) {
    const ann = props.annotations.find((a) => a.id === dragMove.value.annId)
    if (ann) {
      const dx = p.x - dragMove.value.lastX
      const dy = p.y - dragMove.value.lastY
      if (dx !== 0 || dy !== 0) {
        translateAnn(ann, dx, dy)
        dragMove.value = { ...dragMove.value, lastX: p.x, lastY: p.y }
      }
    }
    return
  }

  if (dragHandle.value && p && !props.readOnly) {
    const h = dragHandle.value
    const ann = props.annotations.find((a) => a.id === h.annId)
    if (!ann) return
    const ix = clamp(p.x, 0, natural.value.width)
    const iy = clamp(p.y, 0, natural.value.height)
    if (h.kind === 'poly') {
      const pts = [...(ann.geometry.points || [])]
      const i = h.index * 2
      pts[i] = ix
      pts[i + 1] = iy
      updateGeometry(ann.id, { points: pts })
    } else if (h.kind === 'bbox') {
      let { x, y, w, h: bh } = ann.geometry
      const x2 = x + w
      const y2 = y + bh
      let nx = x
      let ny = y
      let nx2 = x2
      let ny2 = y2
      if (h.corner === 'tl') {
        nx = ix
        ny = iy
      } else if (h.corner === 'tr') {
        nx2 = ix
        ny = iy
      } else if (h.corner === 'br') {
        nx2 = ix
        ny2 = iy
      } else if (h.corner === 'bl') {
        nx = ix
        ny2 = iy
      }
      const rx = Math.min(nx, nx2)
      const ry = Math.min(ny, ny2)
      const rw = Math.abs(nx2 - nx)
      const rh = Math.abs(ny2 - ny)
      updateGeometry(ann.id, { x: rx, y: ry, w: Math.max(1, rw), h: Math.max(1, rh) })
    }
    return
  }

  if (!drawing.value || !p) return
  if (drawing.value.type === 'bbox') {
    drawing.value.w = p.x - drawing.value.x
    drawing.value.h = p.y - drawing.value.y
  } else if (drawing.value.type === 'brush') {
    brushPoints.value.push(p.x, p.y)
  }
}

async function onMouseUp() {
  if (dragHandle.value) {
    dragHandle.value = null
    return
  }
  if (dragMove.value) {
    dragMove.value = null
    return
  }
  if (!drawing.value) return
  if (drawing.value.type === 'bbox') {
    let { x, y, w, h } = drawing.value
    if (w < 0) {
      x += w
      w = -w
    }
    if (h < 0) {
      y += h
      h = -h
    }
    if (w > 3 && h > 3) {
      pushAnn({
        id: localId(),
        type: 'bbox',
        labelId: props.activeLabelId,
        geometry: { x, y, w, h },
      })
    }
    drawing.value = null
  } else if (drawing.value.type === 'brush') {
    const pts = [...brushPoints.value]
    drawing.value = null
    brushPoints.value = []
    if (pts.length >= 4) {
      await finishBrush(pts)
    }
  }
}

function onDblClick(evt) {
  evt?.evt?.preventDefault?.()
  // 只读（如已审核）：双击无任何反应
  if (props.readOnly) return
  // 绘制多边形中：双击结束
  if (drawing.value?.type === 'polygon') {
    closePolygon()
    return
  }
  // 任意标注：双击选中
  const p = toImagePoint(evt) || cursorPos.value
  if (!p) return
  const hit = findAnnAtImagePoint(p)
  if (hit) emit('select', hit.id)
  else emit('select', null)
}

function closePolygon() {
  if (!drawing.value || drawing.value.type !== 'polygon') return
  let pts = [...drawing.value.points]
  if (pts.length >= 8) {
    const n = pts.length
    const dx = pts[n - 2] - pts[n - 4]
    const dy = pts[n - 1] - pts[n - 3]
    if (dx * dx + dy * dy < 25) pts = pts.slice(0, -2)
  }
  if (pts.length >= 6) {
    pushAnn({
      id: localId(),
      type: 'polygon',
      labelId: props.activeLabelId,
      geometry: { points: pts },
    })
  }
  drawing.value = null
  cursorPos.value = null
  lastPolyClick = { t: 0, x: 0, y: 0 }
}

function pushAnn(ann) {
  emit('update:annotations', [...props.annotations, ann])
  emit('select', ann.id)
}

async function finishBrush(points) {
  const canvas = document.createElement('canvas')
  canvas.width = natural.value.width
  canvas.height = natural.value.height
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = brushColor.value
  ctx.lineWidth = Math.max(8, natural.value.width / 120)
  ctx.beginPath()
  ctx.moveTo(points[0], points[1])
  for (let i = 2; i < points.length; i += 2) {
    ctx.lineTo(points[i], points[i + 1])
  }
  ctx.stroke()
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'))
  emit('brush-done', { blob, labelId: props.activeLabelId, tempId: localId() })
}

function onDeleteSelected() {
  if (props.readOnly || !props.selectedId) return
  emit('remove', props.selectedId)
}

function onKey(e) {
  if (e.target?.tagName === 'INPUT' || e.target?.tagName === 'TEXTAREA') return
  if (e.key === 'Enter' && drawing.value?.type === 'polygon') {
    e.preventDefault()
    closePolygon()
    return
  }
  if (e.key === 'Escape') {
    drawing.value = null
    brushPoints.value = []
    cursorPos.value = null
    dragHandle.value = null
    dragMove.value = null
    lastPolyClick = { t: 0, x: 0, y: 0 }
    emit('select', null)
  }
}

const shapes = computed(() => props.annotations.filter((a) => a.type !== 'classification'))

const draftRect = computed(() => {
  if (!drawing.value || drawing.value.type !== 'bbox') return null
  let { x, y, w, h } = drawing.value
  if (w < 0) {
    x += w
    w = -w
  }
  if (h < 0) {
    y += h
    h = -h
  }
  return { x: x * scale.value, y: y * scale.value, w: w * scale.value, h: h * scale.value }
})

const draftPoly = computed(() => {
  if (!drawing.value || drawing.value.type !== 'polygon') return null
  return drawing.value.points.map((v) => v * scale.value)
})

const draftPolyPreview = computed(() => {
  if (!draftPoly.value || !cursorPos.value || draftPoly.value.length < 2) return null
  const pts = draftPoly.value
  return [
    pts[pts.length - 2],
    pts[pts.length - 1],
    cursorPos.value.x * scale.value,
    cursorPos.value.y * scale.value,
  ]
})

const draftPolyVertices = computed(() => {
  if (!drawing.value || drawing.value.type !== 'polygon') return []
  const pts = drawing.value.points
  const out = []
  for (let i = 0; i < pts.length; i += 2) {
    out.push({ x: pts[i] * scale.value, y: pts[i + 1] * scale.value, i: i / 2 })
  }
  return out
})

const isDrawingPolygon = computed(() => drawing.value?.type === 'polygon')

const stageCursor = computed(() => {
  if (dragHandle.value || hoverHandle.value) return 'grab'
  if (dragMove.value) return 'grabbing'
  if (hoverInsideSelected.value) return 'move'
  if (!props.tool || props.tool === 'select') return 'default'
  return 'crosshair'
})

watch(
  () => props.imageUrl,
  (url) => {
    if (url) loadImage(url)
  }
)

watch(
  () => props.selectedId,
  (id) => {
    if (antsTimer) {
      cancelAnimationFrame(antsTimer)
      antsTimer = null
    }
    if (!id) return
    const tick = () => {
      dashOffset.value = (dashOffset.value + 0.6) % 16
      antsTimer = requestAnimationFrame(tick)
    }
    antsTimer = requestAnimationFrame(tick)
  }
)

function onContainerDblClick(e) {
  // 原生双击兜底（Konva 有时不触发 dblclick）
  if (!props.readOnly && drawing.value?.type === 'polygon') {
    e.preventDefault()
    closePolygon()
  }
}

watch([brightness, contrast, gamma], () => scheduleFilterRebuild())

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  if (props.imageUrl) await loadImage(props.imageUrl)
  await nextTick()
  containerRef.value?.addEventListener('dblclick', onContainerDblClick)
  viewportRef.value?.addEventListener('wheel', onViewportWheel, { passive: false })
  if (typeof ResizeObserver !== 'undefined' && viewportRef.value) {
    resizeObs = new ResizeObserver(() => {
      if (!sourceImage.value) return
      const prevZoom = userZoom.value
      const el = viewportRef.value
      if (!el) return
      const pad = 8
      const maxW = Math.max(120, el.clientWidth - pad)
      const maxH = Math.max(120, el.clientHeight - pad)
      const nw = natural.value.width || 1
      const nh = natural.value.height || 1
      fitScale.value = Math.min(maxW / nw, maxH / nh)
      userZoom.value = prevZoom
      applyStageSize()
    })
    resizeObs.observe(viewportRef.value)
  } else {
    window.addEventListener('resize', fit)
  }
  fit()
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('resize', fit)
  containerRef.value?.removeEventListener('dblclick', onContainerDblClick)
  viewportRef.value?.removeEventListener('wheel', onViewportWheel)
  resizeObs?.disconnect()
  clearTimeout(filterTimer)
  if (antsTimer) cancelAnimationFrame(antsTimer)
})

defineExpose({ fit, closePolygon, natural, zoomBy, setUserZoom, resetViewAdjust })
</script>

<template>
  <div ref="containerRef" class="canvas-wrap">
    <div class="view-toolbar" role="toolbar" aria-label="视图工具">
      <div class="vt-group">
        <span class="vt-label">缩放</span>
        <el-button size="small" title="缩小" @click="zoomBy(1 / 1.25)">−</el-button>
        <el-button size="small" class="vt-zoom-pct" @click="fit">{{ zoomPercent }}%</el-button>
        <el-button size="small" title="放大" @click="zoomBy(1.25)">+</el-button>
        <el-button size="small" @click="fit">适应窗口</el-button>
      </div>
      <div class="vt-group vt-sliders">
        <label class="vt-slider">
          <span>亮度 {{ brightness }}</span>
          <el-slider v-model="brightness" :min="-80" :max="80" :step="1" size="small" />
        </label>
        <label class="vt-slider">
          <span>对比度 {{ contrast }}</span>
          <el-slider v-model="contrast" :min="-80" :max="80" :step="1" size="small" />
        </label>
        <label class="vt-slider">
          <span>Gamma {{ gamma.toFixed(2) }}</span>
          <el-slider v-model="gamma" :min="0.4" :max="2.2" :step="0.05" size="small" />
        </label>
      </div>
      <div class="vt-group">
        <el-button size="small" @click="resetViewAdjust">复位调色</el-button>
        <span class="vt-hint">Ctrl+滚轮缩放</span>
      </div>
    </div>

    <div ref="viewportRef" class="canvas-viewport">
      <div class="stage-box" :style="{ width: stageSize.width + 'px', height: stageSize.height + 'px' }">
        <v-stage
          ref="stageRef"
          :config="{
            width: stageSize.width,
            height: stageSize.height,
            cursor: stageCursor,
          }"
          @mousedown="onMouseDown"
          @mousemove="onMouseMove"
          @mouseup="onMouseUp"
          @mouseleave="() => { if (drawing?.type !== 'polygon') onMouseUp() }"
          @dblclick="onDblClick"
        >
        <v-layer>
          <v-image
            v-if="imageObj"
            :config="{
              image: imageObj,
              width: stageSize.width,
              height: stageSize.height,
            }"
          />
          <template v-for="ann in shapes" :key="ann.id">
            <v-rect
              v-if="ann.type === 'bbox'"
              :config="{
                x: ann.geometry.x * scale,
                y: ann.geometry.y * scale,
                width: ann.geometry.w * scale,
                height: ann.geometry.h * scale,
                stroke: labelColor(ann.labelId),
                strokeWidth: 2,
                fill: 'transparent',
                listening: false,
              }"
            />
            <v-line
              v-else-if="ann.type === 'polygon'"
              :config="{
                points: (ann.geometry.points || []).map((v) => v * scale),
                closed: true,
                stroke: labelColor(ann.labelId),
                strokeWidth: 2,
                fill: labelColor(ann.labelId) + '33',
                listening: false,
              }"
            />
            <v-image
              v-else-if="ann.type === 'brush' && ann._maskImage"
              :config="{
                image: ann._maskImage,
                width: stageSize.width,
                height: stageSize.height,
                opacity: 0.55,
                listening: false,
              }"
            />
          </template>

          <!-- 选中：蚁行线 -->
          <v-rect
            v-if="selectedAnn?.type === 'bbox' && selectionBounds"
            :config="{
              x: selectionBounds.x,
              y: selectionBounds.y,
              width: selectionBounds.w,
              height: selectionBounds.h,
              stroke: '#fff',
              strokeWidth: 1.5,
              dash: [6, 4],
              dashOffset: dashOffset,
              listening: false,
            }"
          />
          <v-rect
            v-if="selectedAnn?.type === 'bbox' && selectionBounds"
            :config="{
              x: selectionBounds.x,
              y: selectionBounds.y,
              width: selectionBounds.w,
              height: selectionBounds.h,
              stroke: '#111',
              strokeWidth: 1.5,
              dash: [6, 4],
              dashOffset: dashOffset + 5,
              listening: false,
            }"
          />
          <v-line
            v-if="selectedAnn?.type === 'polygon'"
            :config="{
              points: (selectedAnn.geometry.points || []).map((v) => v * scale),
              closed: true,
              stroke: '#fff',
              strokeWidth: 1.5,
              dash: [6, 4],
              dashOffset: dashOffset,
              listening: false,
            }"
          />
          <v-line
            v-if="selectedAnn?.type === 'polygon'"
            :config="{
              points: (selectedAnn.geometry.points || []).map((v) => v * scale),
              closed: true,
              stroke: '#111',
              strokeWidth: 1.5,
              dash: [6, 4],
              dashOffset: dashOffset + 5,
              listening: false,
            }"
          />
          <v-rect
            v-if="selectedAnn?.type === 'brush' && selectionBounds"
            :config="{
              x: selectionBounds.x,
              y: selectionBounds.y,
              width: selectionBounds.w,
              height: selectionBounds.h,
              stroke: '#fff',
              strokeWidth: 1.5,
              dash: [6, 4],
              dashOffset: dashOffset,
              listening: false,
            }"
          />

          <!-- 编辑控制点 -->
          <v-circle
            v-for="h in editHandles"
            :key="h.id"
            :config="{
              x: h.x,
              y: h.y,
              radius: hoverHandle?.id === h.id || dragHandle?.id === h.id ? 6 : 4.5,
              fill: '#fff',
              stroke: labelColor(selectedAnn?.labelId),
              strokeWidth: 2,
              listening: false,
            }"
          />

          <v-rect
            v-if="draftRect"
            :config="{
              x: draftRect.x,
              y: draftRect.y,
              width: draftRect.w,
              height: draftRect.h,
              stroke: brushColor,
              strokeWidth: 2,
              dash: [6, 4],
            }"
          />
          <v-line
            v-if="draftPoly"
            :config="{
              points: draftPoly,
              stroke: brushColor,
              strokeWidth: 2,
              dash: [6, 4],
            }"
          />
          <v-line
            v-if="draftPolyPreview"
            :config="{
              points: draftPolyPreview,
              stroke: brushColor,
              strokeWidth: 1.5,
              dash: [4, 4],
              opacity: 0.7,
            }"
          />
          <v-circle
            v-for="v in draftPolyVertices"
            :key="'pv-' + v.i"
            :config="{
              x: v.x,
              y: v.y,
              radius: v.i === draftPolyVertices.length - 1 ? 5 : 3.5,
              fill: brushColor,
              stroke: '#fff',
              strokeWidth: 1,
            }"
          />
          <v-line
            v-if="brushPoints.length"
            :config="{
              points: brushPoints.map((v) => v * scale),
              stroke: brushColor,
              strokeWidth: 6,
              lineCap: 'round',
              lineJoin: 'round',
            }"
          />
        </v-layer>
      </v-stage>

        <button
          v-if="selectedId && !readOnly && selectionBounds"
          type="button"
          class="ann-delete"
          title="删除"
          :style="deleteBtnStyle"
          @click.stop="onDeleteSelected"
        >
          ×
        </button>
      </div>
    </div>
    <div class="hint muted">
      <template v-if="readOnly">只读（已审核或当前角色不可编辑）</template>
      <template v-else-if="!tool || tool === 'select'">
        选择模式：可双击选中、拖动编辑；右键已退出标注 · 点击左侧工具恢复标注
      </template>
      <template v-else>
        <template v-if="tool === 'polygon'">
          单击加点，双击结束（或 Enter）
          <template v-if="isDrawingPolygon"> · Esc 取消</template>
        </template>
        <template v-else-if="tool === 'brush'">按住拖动画笔</template>
        <template v-else>拖拽绘制矩形框</template>
        · 双击选中 · 框内拖动 · 近点改形 · 右键进入选择模式
        · {{ labelName(activeLabelId) || '请先选择标签' }}
      </template>
    </div>
  </div>
</template>

<style scoped>
.canvas-wrap {
  width: 100%;
  min-width: 0;
  min-height: 0;
  height: calc(100vh - 168px);
  display: flex;
  flex-direction: column;
  background: #0a0e13;
  border-radius: 10px;
  border: 1px solid var(--border);
  overflow: hidden;
}
.view-toolbar {
  flex-shrink: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.65rem 1rem;
  padding: 0.45rem 0.65rem;
  border-bottom: 1px solid var(--border-soft);
  background: color-mix(in srgb, var(--bg-panel) 88%, transparent);
}
.vt-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}
.vt-label {
  font-size: 0.72rem;
  color: var(--text-muted);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  font-family: var(--font-mono);
  margin-right: 0.15rem;
}
.vt-zoom-pct {
  min-width: 3.6rem;
  font-variant-numeric: tabular-nums;
}
.vt-sliders {
  flex: 1;
  min-width: 200px;
  gap: 0.75rem 1rem;
}
.vt-slider {
  display: flex;
  flex-direction: column;
  gap: 0;
  min-width: 120px;
  flex: 1;
  max-width: 200px;
  font-size: 0.7rem;
  color: var(--text-muted);
}
.vt-slider :deep(.el-slider) {
  margin: 0;
  height: 28px;
}
.vt-hint {
  font-size: 0.72rem;
  color: var(--text-muted);
}
.canvas-viewport {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0.5rem;
  background:
    linear-gradient(45deg, #0c1218 25%, transparent 25%) 0 0 / 16px 16px,
    linear-gradient(-45deg, #0c1218 25%, transparent 25%) 0 0 / 16px 16px,
    #080c11;
}
.stage-box {
  position: relative;
  flex-shrink: 0;
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--border) 70%, transparent);
}
.ann-delete {
  position: absolute;
  z-index: 5;
  transform: translate(6px, -50%);
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid #fff;
  background: #c62828;
  color: #fff;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  display: grid;
  place-items: center;
  box-shadow: 0 2px 8px rgb(0 0 0 / 35%);
}
.ann-delete:hover {
  background: #e53935;
}
.hint {
  flex-shrink: 0;
  margin: 0;
  padding: 0.4rem 0.65rem;
  font-size: 0.78rem;
  border-top: 1px solid var(--border-soft);
  background: color-mix(in srgb, var(--bg-panel) 70%, transparent);
}
</style>
