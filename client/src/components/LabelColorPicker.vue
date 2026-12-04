<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  LABEL_PRESET_COLORS,
  hexToHsv,
  hexToRgb,
  hsvToHex,
  loadRecentColors,
  normalizeHex,
  pushRecentColor,
  rgbToHex,
  supportsEyeDropper,
} from '../composables/colorUtils'

const props = defineProps({
  modelValue: { type: String, default: '#3b82f6' },
  /** 紧凑模式：行内编辑用略矮的方阵 */
  compact: { type: Boolean, default: false },
})

const emit = defineEmits(['update:modelValue', 'commit'])

const hex = ref(normalizeHex(props.modelValue))
const hsv = ref(hexToHsv(hex.value))
const hexDraft = ref(hex.value.slice(1))
const recent = ref(loadRecentColors())
const eyeOk = supportsEyeDropper()
const eyeBusy = ref(false)
const eyeHint = ref('')

const rgb = computed(() => hexToRgb(hex.value))

const svStyle = computed(() => ({
  background: `
    linear-gradient(to top, #000, transparent),
    linear-gradient(to right, #fff, hsl(${hsv.value.h}, 100%, 50%))
  `,
}))

const hueStyle = computed(() => ({
  background:
    'linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)',
}))

const pointerStyle = computed(() => ({
  left: `${hsv.value.s * 100}%`,
  top: `${(1 - hsv.value.v) * 100}%`,
}))

const hueKnobStyle = computed(() => ({
  left: `${(hsv.value.h / 360) * 100}%`,
}))

watch(
  () => props.modelValue,
  (v) => {
    const n = normalizeHex(v, hex.value)
    if (n === hex.value) return
    hex.value = n
    hsv.value = hexToHsv(n)
    hexDraft.value = n.slice(1)
  }
)

function applyHex(next, { record = false } = {}) {
  const n = normalizeHex(next, hex.value)
  hex.value = n
  hsv.value = hexToHsv(n)
  hexDraft.value = n.slice(1)
  emit('update:modelValue', n)
  if (record) {
    recent.value = pushRecentColor(n)
    emit('commit', n)
  }
}

function applyHsv( partial, { record = false } = {}) {
  hsv.value = { ...hsv.value, ...partial }
  const n = hsvToHex(hsv.value.h, hsv.value.s, hsv.value.v)
  hex.value = n
  hexDraft.value = n.slice(1)
  emit('update:modelValue', n)
  if (record) {
    recent.value = pushRecentColor(n)
    emit('commit', n)
  }
}

function pickPreset(c) {
  applyHex(c, { record: true })
}

function onHexBlur() {
  applyHex(`#${hexDraft.value}`, { record: true })
}

function onHexEnter(e) {
  e.target?.blur?.()
}

function setChannel(ch, raw) {
  const cur = { ...rgb.value, [ch]: Number(raw) }
  applyHex(rgbToHex(cur.r, cur.g, cur.b), { record: true })
}

/* —— SV 拖动 —— */
const svRef = ref(null)
let draggingSv = false

function svFromEvent(e) {
  const el = svRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
  const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))
  applyHsv({ s: x, v: 1 - y })
}

function onSvDown(e) {
  draggingSv = true
  svFromEvent(e)
  window.addEventListener('pointermove', onSvMove)
  window.addEventListener('pointerup', onSvUp)
}

function onSvMove(e) {
  if (!draggingSv) return
  svFromEvent(e)
}

function onSvUp() {
  if (!draggingSv) return
  draggingSv = false
  window.removeEventListener('pointermove', onSvMove)
  window.removeEventListener('pointerup', onSvUp)
  recent.value = pushRecentColor(hex.value)
  emit('commit', hex.value)
}

/* —— 色相拖动 —— */
const hueRef = ref(null)
let draggingHue = false

function hueFromEvent(e) {
  const el = hueRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
  applyHsv({ h: x * 360 })
}

function onHueDown(e) {
  draggingHue = true
  hueFromEvent(e)
  window.addEventListener('pointermove', onHueMove)
  window.addEventListener('pointerup', onHueUp)
}

function onHueMove(e) {
  if (!draggingHue) return
  hueFromEvent(e)
}

function onHueUp() {
  if (!draggingHue) return
  draggingHue = false
  window.removeEventListener('pointermove', onHueMove)
  window.removeEventListener('pointerup', onHueUp)
  recent.value = pushRecentColor(hex.value)
  emit('commit', hex.value)
}

async function pickFromScreen() {
  if (!eyeOk || eyeBusy.value) return
  eyeBusy.value = true
  eyeHint.value = ''
  try {
    const dropper = new window.EyeDropper()
    const { sRGBHex } = await dropper.open()
    applyHex(sRGBHex, { record: true })
  } catch (err) {
    if (err?.name !== 'AbortError') {
      eyeHint.value = '取色取消或不可用'
    }
  } finally {
    eyeBusy.value = false
  }
}

onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onSvMove)
  window.removeEventListener('pointerup', onSvUp)
  window.removeEventListener('pointermove', onHueMove)
  window.removeEventListener('pointerup', onHueUp)
})
</script>

<template>
  <div class="lcp" :class="{ compact }">
    <div class="lcp-preview-row">
      <span class="lcp-preview" :style="{ background: hex }" :title="hex" />
      <div class="lcp-hex-wrap">
        <span class="lcp-hash">#</span>
        <el-input
          v-model="hexDraft"
          size="small"
          maxlength="6"
          placeholder="RRGGBB"
          @blur="onHexBlur"
          @keyup.enter="onHexEnter"
        />
      </div>
      <el-button
        v-if="eyeOk"
        size="small"
        :loading="eyeBusy"
        title="从屏幕取色"
        @click="pickFromScreen"
      >
        吸管
      </el-button>
    </div>
    <p v-if="eyeHint" class="lcp-hint">{{ eyeHint }}</p>

    <div
      ref="svRef"
      class="lcp-sv"
      :style="svStyle"
      @pointerdown.prevent="onSvDown"
    >
      <i class="lcp-sv-knob" :style="pointerStyle" />
    </div>

    <div
      ref="hueRef"
      class="lcp-hue"
      :style="hueStyle"
      @pointerdown.prevent="onHueDown"
    >
      <i class="lcp-hue-knob" :style="hueKnobStyle" />
    </div>

    <div class="lcp-rgb">
      <label>
        R
        <el-input-number
          :model-value="rgb.r"
          :min="0"
          :max="255"
          :step="1"
          size="small"
          controls-position="right"
          @update:model-value="(v) => setChannel('r', v)"
        />
      </label>
      <label>
        G
        <el-input-number
          :model-value="rgb.g"
          :min="0"
          :max="255"
          :step="1"
          size="small"
          controls-position="right"
          @update:model-value="(v) => setChannel('g', v)"
        />
      </label>
      <label>
        B
        <el-input-number
          :model-value="rgb.b"
          :min="0"
          :max="255"
          :step="1"
          size="small"
          controls-position="right"
          @update:model-value="(v) => setChannel('b', v)"
        />
      </label>
    </div>

    <div class="lcp-section">
      <div class="lcp-sec-title">预设</div>
      <div class="lcp-swatches">
        <button
          v-for="c in LABEL_PRESET_COLORS"
          :key="c"
          type="button"
          class="lcp-swatch"
          :class="{ active: normalizeHex(c) === hex, light: c === '#ffffff' }"
          :style="{ background: c }"
          :title="c"
          @click="pickPreset(c)"
        />
      </div>
    </div>

    <div v-if="recent.length" class="lcp-section">
      <div class="lcp-sec-title">最近</div>
      <div class="lcp-swatches">
        <button
          v-for="c in recent"
          :key="'r-' + c"
          type="button"
          class="lcp-swatch"
          :class="{ active: c === hex, light: c === '#ffffff' }"
          :style="{ background: c }"
          :title="c"
          @click="pickPreset(c)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.lcp {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  width: 100%;
}
.lcp-preview-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.lcp-preview {
  width: 2rem;
  height: 2rem;
  border-radius: 6px;
  border: 1px solid var(--border);
  flex-shrink: 0;
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.25);
}
.lcp-hex-wrap {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  flex: 1;
  min-width: 0;
}
.lcp-hash {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 0.85rem;
}
.lcp-hint {
  margin: -0.35rem 0 0;
  font-size: 0.72rem;
  color: var(--warn, #d4a017);
}
.lcp-sv {
  position: relative;
  width: 100%;
  height: 140px;
  border-radius: 8px;
  border: 1px solid var(--border);
  cursor: crosshair;
  touch-action: none;
  overflow: hidden;
}
.lcp.compact .lcp-sv {
  height: 100px;
}
.lcp-sv-knob {
  position: absolute;
  width: 12px;
  height: 12px;
  margin: -6px 0 0 -6px;
  border-radius: 50%;
  border: 2px solid #fff;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
  pointer-events: none;
}
.lcp-hue {
  position: relative;
  height: 14px;
  border-radius: 999px;
  border: 1px solid var(--border);
  cursor: pointer;
  touch-action: none;
}
.lcp-hue-knob {
  position: absolute;
  top: 50%;
  width: 12px;
  height: 18px;
  margin: -9px 0 0 -6px;
  border-radius: 3px;
  background: #fff;
  border: 1px solid rgba(0, 0, 0, 0.35);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
  pointer-events: none;
}
.lcp-rgb {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.4rem;
}
.lcp-rgb label {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  font-size: 0.68rem;
  color: var(--text-muted);
  font-family: var(--font-mono);
  letter-spacing: 0.04em;
}
.lcp-rgb :deep(.el-input-number) {
  width: 100%;
}
.lcp-section {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.lcp-sec-title {
  font-size: 0.72rem;
  color: var(--text-muted);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  font-family: var(--font-mono);
}
.lcp-swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.lcp-swatch {
  width: 1.35rem;
  height: 1.35rem;
  padding: 0;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
  cursor: pointer;
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.2);
}
.lcp-swatch.light {
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.35);
}
.lcp-swatch.active {
  outline: 2px solid var(--accent-strong, #5ee0d8);
  outline-offset: 1px;
}
.lcp-swatch:hover {
  filter: brightness(1.08);
}
</style>
