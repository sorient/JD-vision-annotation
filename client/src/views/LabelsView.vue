<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import http from '../api/http'
import { useAuth } from '../composables/useAuth'
import { openConfirm } from '../composables/confirmDialog'
import LabelColorPicker from '../components/LabelColorPicker.vue'
import { pushRecentColor } from '../composables/colorUtils'

const { canManageProjects, isSystemAdmin } = useAuth()
const canWrite = canManageProjects

const groups = ref([])
const selectedId = ref(null)
const groupQuery = ref('')
const labelQuery = ref('')
const labels = ref([])
const labelPage = ref(1)
const labelPageSize = ref(20)

const filteredGroups = computed(() => {
  const q = groupQuery.value.trim().toLowerCase()
  if (!q) return groups.value
  return groups.value.filter((g) => {
    const name = String(g.name || '').toLowerCase()
    const desc = String(g.description || '').toLowerCase()
    return name.includes(q) || desc.includes(q)
  })
})

/** 与导出一致：组内按 id 升序 → 0 起 class_id */
const classIdByLabelId = computed(() => {
  const sorted = [...labels.value].sort((a, b) => a.id - b.id)
  return Object.fromEntries(sorted.map((l, i) => [l.id, i]))
})

const filteredLabels = computed(() => {
  const q = labelQuery.value.trim().toLowerCase()
  if (!q) return labels.value
  const idMap = classIdByLabelId.value
  return labels.value.filter((l) => {
    const name = String(l.name || '').toLowerCase()
    if (name.includes(q)) return true
    const cid = idMap[l.id]
    if (cid == null) return false
    // 精确或前缀匹配类别号，避免搜 "1" 误伤过多时可仍用 includes 对数字串
    return String(cid).includes(q)
  })
})

const pagedLabels = computed(() => {
  const start = (labelPage.value - 1) * labelPageSize.value
  return filteredLabels.value.slice(start, start + labelPageSize.value)
})

function trainClassId(label) {
  const id = label?.id
  if (id == null) return '—'
  const n = classIdByLabelId.value[id]
  return n == null ? '—' : n
}

const showCreateGroup = ref(false)
const showAddLabel = ref(false)
const showRenameGroup = ref(false)

const newGroupName = ref('')
const newGroupDesc = ref('')
const renameName = ref('')

const newLabelName = ref('')
const newLabelColor = ref('#3b82f6')
const editLabelId = ref(null)
const editLabelName = ref('')
const editLabelColor = ref('#3b82f6')

const selected = computed(() => groups.value.find((g) => g.id === selectedId.value) || null)

async function loadGroups() {
  const { data } = await http.get('/label-groups')
  groups.value = data
  if (!selectedId.value && data[0]) selectedId.value = data[0].id
  if (selectedId.value && !data.find((g) => g.id === selectedId.value)) {
    selectedId.value = data[0]?.id || null
  }
}

async function loadLabels() {
  if (!selectedId.value) {
    labels.value = []
    return
  }
  const { data } = await http.get(`/label-groups/${selectedId.value}/labels`)
  labels.value = data
  renameName.value = selected.value?.name || ''
}

watch(selectedId, () => {
  editLabelId.value = null
  labelQuery.value = ''
  labelPage.value = 1
  loadLabels()
})

watch(filteredLabels, (list) => {
  const maxPage = Math.max(1, Math.ceil(list.length / labelPageSize.value) || 1)
  if (labelPage.value > maxPage) labelPage.value = maxPage
})

watch(labelQuery, () => {
  labelPage.value = 1
  editLabelId.value = null
})

function onLabelPageChange(p) {
  labelPage.value = p
  editLabelId.value = null
}

function onLabelPageSizeChange(s) {
  labelPageSize.value = s
  labelPage.value = 1
  editLabelId.value = null
}

async function createGroup() {
  try {
    const { data } = await http.post('/label-groups', {
      name: newGroupName.value.trim(),
      description: newGroupDesc.value.trim() || undefined,
    })
    newGroupName.value = ''
    newGroupDesc.value = ''
    showCreateGroup.value = false
    ElMessage.success('标签组已创建')
    await loadGroups()
    selectedId.value = data.id
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '创建失败')
  }
}

function openRename() {
  renameName.value = selected.value?.name || ''
  showRenameGroup.value = true
}

async function saveRename() {
  if (!selectedId.value || !renameName.value.trim()) return
  try {
    await http.patch(`/label-groups/${selectedId.value}`, { name: renameName.value.trim() })
    showRenameGroup.value = false
    ElMessage.success('已重命名')
    await loadGroups()
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '重命名失败')
  }
}

async function removeGroup() {
  if (!selectedId.value) return
  const ok = await openConfirm({
    title: '删除标签组？',
    message: `将删除「${selected.value?.name}」及其全部标签。若仍被项目引用会失败。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  try {
    await http.delete(`/label-groups/${selectedId.value}`)
    selectedId.value = null
    ElMessage.success('已删除')
    await loadGroups()
    await loadLabels()
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '删除失败')
  }
}

async function addLabel() {
  if (!selectedId.value) return
  try {
    const color = newLabelColor.value
    await http.post(`/label-groups/${selectedId.value}/labels`, {
      name: newLabelName.value.trim(),
      color,
    })
    pushRecentColor(color)
    newLabelName.value = ''
    newLabelColor.value = '#3b82f6'
    showAddLabel.value = false
    ElMessage.success('标签已添加')
    await loadGroups()
    await loadLabels()
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '添加失败')
  }
}

function startEditLabel(l) {
  editLabelId.value = l.id
  editLabelName.value = l.name
  editLabelColor.value = l.color
}

async function saveLabel() {
  if (!selectedId.value || editLabelId.value == null) return
  try {
    const color = editLabelColor.value
    await http.patch(`/label-groups/${selectedId.value}/labels/${editLabelId.value}`, {
      name: editLabelName.value.trim(),
      color,
    })
    pushRecentColor(color)
    editLabelId.value = null
    ElMessage.success('标签已更新')
    await loadLabels()
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '保存失败')
  }
}

async function removeLabel(l) {
  const ok = await openConfirm({
    title: '删除标签？',
    message: `确定删除标签「${l.name}」？若已被标注引用会失败。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  try {
    await http.delete(`/label-groups/${selectedId.value}/labels/${l.id}`)
    ElMessage.success('已删除标签')
    await loadGroups()
    await loadLabels()
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '删除失败')
  }
}

onMounted(async () => {
  await loadGroups()
  await loadLabels()
})
</script>

<template>
  <div class="page labels-page">
    <header class="page-hero">
      <div>
        <p class="page-eyebrow">标签 · Labels</p>
        <h1>标签管理</h1>
        <p class="page-sub">
          两层结构：<strong>标签组</strong>（被项目引用）→ 组内<strong>标签</strong>（名称 + 颜色，用于标注）。
        </p>
      </div>
      <div class="page-actions">
        <el-button v-if="canWrite" type="primary" @click="showCreateGroup = true">新建标签组</el-button>
      </div>
    </header>

    <div class="hierarchy-strip" aria-hidden="true">
      <span class="hs-step">1 标签组</span>
      <span class="hs-arrow">→</span>
      <span class="hs-step">2 组内标签</span>
      <span class="hs-arrow">→</span>
      <span class="hs-step muted">项目引用标签组</span>
    </div>

    <div class="labels-layout">
      <aside class="section side-pane">
        <header class="section-head">
          <strong>标签组</strong>
          <el-tag size="small" type="info">
            {{
              groupQuery.trim()
                ? `${filteredGroups.length}/${groups.length}`
                : groups.length
            }}
          </el-tag>
        </header>
        <p class="pane-hint">选择一组后，右侧编辑其中的标签。</p>
        <el-input
          v-model="groupQuery"
          clearable
          size="small"
          placeholder="搜索标签组名称/描述"
          class="group-search"
        />
        <button
          v-for="g in filteredGroups"
          :key="g.id"
          type="button"
          class="group-card"
          :class="{ active: g.id === selectedId }"
          @click="selectedId = g.id"
        >
          <strong class="gc-name">{{ g.name }}</strong>
          <span class="gc-meta">
            {{ g._count?.labels ?? 0 }} 个标签 · {{ g._count?.projects ?? 0 }} 个项目
          </span>
        </button>
        <el-empty
          v-if="!groups.length"
          description="暂无标签组，请先新建"
          :image-size="56"
        />
        <el-empty
          v-else-if="!filteredGroups.length"
          description="无匹配的标签组"
          :image-size="48"
        />
      </aside>

      <section v-if="selected" class="section main-pane">
        <header class="group-banner">
          <div class="gb-text">
            <p class="gb-kicker">当前标签组</p>
            <h2>{{ selected.name }}</h2>
            <p class="gb-meta">
              {{ labels.length }} 个标签 · 被 {{ selected._count?.projects ?? 0 }} 个项目引用
              <template v-if="selected.description"> · {{ selected.description }}</template>
            </p>
          </div>
          <div class="gb-actions">
            <el-button v-if="canWrite" @click="openRename">重命名</el-button>
            <el-button v-if="canWrite" type="primary" @click="showAddLabel = true">添加标签</el-button>
            <el-button v-if="isSystemAdmin" type="danger" plain @click="removeGroup">
              删除组
            </el-button>
          </div>
        </header>

        <header class="section-head tight">
          <strong>组内标签</strong>
          <span>Label items</span>
        </header>
        <el-input
          v-model="labelQuery"
          clearable
          size="small"
          placeholder="搜索名称或训练类别号"
          class="label-search"
        />

        <el-table
          :data="pagedLabels"
          stripe
          table-layout="auto"
          :empty-text="
            labels.length && labelQuery.trim()
              ? '无匹配的标签'
              : '本组暂无标签，点右上角添加'
          "
        >
          <el-table-column label="颜色" width="88">
            <template #default="{ row }">
              <el-popover
                v-if="editLabelId === row.id"
                placement="bottom-start"
                :width="320"
                trigger="click"
              >
                <template #reference>
                  <button
                    type="button"
                    class="swatch swatch-btn"
                    :style="{ background: editLabelColor }"
                    title="点击调整颜色"
                  />
                </template>
                <LabelColorPicker v-model="editLabelColor" compact />
              </el-popover>
              <span v-else class="swatch" :style="{ background: row.color }" />
            </template>
          </el-table-column>
          <el-table-column
            label="训练类别号"
            width="108"
            align="center"
          >
            <template #header>
              <el-tooltip
                content="与 YOLO 导出一致：组内按标签 id 升序的 0 起下标（class_id），对应推理输出类别数字"
                placement="top"
              >
                <span>训练类别号</span>
              </el-tooltip>
            </template>
            <template #default="{ row }">
              <span class="class-id mono">{{ trainClassId(row) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="名称" min-width="160">
            <template #default="{ row }">
              <el-input v-if="editLabelId === row.id" v-model="editLabelName" size="small" />
              <span v-else>{{ row.name }}</span>
            </template>
          </el-table-column>
          <el-table-column
            v-if="canWrite || isSystemAdmin"
            label="操作"
            :width="isSystemAdmin ? 132 : 72"
            align="right"
          >
            <template #default="{ row }">
              <div class="row-actions">
                <template v-if="editLabelId === row.id">
                  <el-button type="primary" link @click="saveLabel">保存</el-button>
                  <el-button link @click="editLabelId = null">取消</el-button>
                </template>
                <template v-else>
                  <el-button v-if="canWrite" type="primary" link @click="startEditLabel(row)">
                    编辑
                  </el-button>
                  <el-button v-if="isSystemAdmin" type="danger" link @click="removeLabel(row)">
                    删除
                  </el-button>
                </template>
              </div>
            </template>
          </el-table-column>
        </el-table>
        <div v-if="filteredLabels.length" class="pager-bar">
          <el-pagination
            background
            layout="total, sizes, prev, pager, next"
            :total="filteredLabels.length"
            :current-page="labelPage"
            :page-size="labelPageSize"
            :page-sizes="[20, 50, 100]"
            @current-change="onLabelPageChange"
            @size-change="onLabelPageSizeChange"
          />
        </div>
      </section>

      <el-empty v-else class="main-pane empty-main" description="请选择或新建一个标签组" />
    </div>

    <el-dialog
      v-model="showCreateGroup"
      title="新建标签组"
      width="440px"
      destroy-on-close
      align-center
    >
      <el-form label-position="top" @submit.prevent>
        <el-form-item label="名称" required>
          <el-input v-model="newGroupName" placeholder="例如：VOC2007 / 缺陷检测" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="newGroupDesc" type="textarea" :rows="2" placeholder="可选" />
        </el-form-item>
        <p class="form-hint">
          标签组是项目引用的单位；建好组后再在组内添加具体标签（如 person、car）。
        </p>
      </el-form>
      <template #footer>
        <el-button @click="showCreateGroup = false">取消</el-button>
        <el-button type="primary" :disabled="!newGroupName.trim()" @click="createGroup">
          创建
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="showRenameGroup"
      title="重命名标签组"
      width="440px"
      destroy-on-close
      align-center
    >
      <el-form label-position="top" @submit.prevent>
        <el-form-item label="名称" required>
          <el-input v-model="renameName" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showRenameGroup = false">取消</el-button>
        <el-button type="primary" :disabled="!renameName.trim()" @click="saveRename">
          保存
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="showAddLabel"
      title="添加标签"
      width="480px"
      destroy-on-close
      align-center
    >
      <el-form label-position="top" @submit.prevent>
        <el-form-item label="名称" required>
          <el-input v-model="newLabelName" placeholder="例如：person" />
        </el-form-item>
        <el-form-item label="颜色">
          <LabelColorPicker v-model="newLabelColor" />
        </el-form-item>
        <p class="form-hint">
          添加到当前组「{{ selected?.name }}」。可用预设、最近、色板拖选、HEX/RGB 或屏幕吸管设色。
        </p>
      </el-form>
      <template #footer>
        <el-button @click="showAddLabel = false">取消</el-button>
        <el-button type="primary" :disabled="!newLabelName.trim()" @click="addLabel">
          添加
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.hierarchy-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem 0.65rem;
  margin: -0.35rem 0 1.15rem;
  padding: 0.55rem 0.75rem;
  border-radius: 8px;
  background: var(--hover-wash);
  border: 1px solid color-mix(in srgb, var(--border) 40%, transparent);
  font-size: 0.78rem;
  color: var(--text-h);
}
.hs-step.muted,
.hs-arrow {
  color: var(--text-muted);
}
.labels-layout {
  display: grid;
  grid-template-columns: minmax(220px, 260px) minmax(0, 1fr);
  gap: 1.25rem;
  align-items: start;
  min-width: 0;
}
.section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.75rem;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 45%, transparent);
}
.section-head.tight {
  margin-top: 0.35rem;
}
.section-head strong {
  color: var(--text-h);
  font-size: 0.92rem;
}
.section-head > span {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 0.68rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.pane-hint {
  margin: -0.25rem 0 0.75rem;
  color: var(--text-muted);
  font-size: 0.75rem;
  line-height: 1.4;
}
.group-search {
  margin-bottom: 0.65rem;
}
.label-search {
  margin: 0 0 0.75rem;
  max-width: 280px;
}
.class-id {
  font-variant-numeric: tabular-nums;
  color: var(--text-h);
}
.mono {
  font-family: var(--font-mono);
}
.side-pane {
  min-width: 0;
  padding-right: 0.25rem;
}
.main-pane {
  min-width: 0;
}
.empty-main {
  align-self: center;
}
.group-card {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  width: 100%;
  text-align: left;
  margin: 0 0 0.4rem;
  padding: 0.65rem 0.7rem;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--border) 45%, transparent);
  background: transparent;
  cursor: pointer;
  color: inherit;
  transition: border-color 0.15s, background 0.15s;
}
.group-card:hover {
  background: var(--hover-wash);
}
.group-card.active {
  border-color: color-mix(in srgb, var(--accent, #5ee0d8) 55%, var(--border));
  background: color-mix(in srgb, var(--accent, #5ee0d8) 12%, transparent);
}
.gc-name {
  font-size: 0.9rem;
  color: var(--text-h);
}
.gc-meta {
  font-size: 0.72rem;
  color: var(--text-muted);
}
.group-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem 1rem;
  margin-bottom: 1rem;
  padding: 0.85rem 0.95rem;
  border-radius: 10px;
  background: var(--hover-wash);
  border: 1px solid color-mix(in srgb, var(--border) 40%, transparent);
}
.gb-kicker {
  margin: 0 0 0.2rem;
  font-size: 0.68rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-muted);
  font-family: var(--font-mono);
}
.group-banner h2 {
  margin: 0;
  font-size: 1.2rem;
  color: var(--text-h);
  font-weight: 650;
}
.gb-meta {
  margin: 0.3rem 0 0;
  font-size: 0.78rem;
  color: var(--text-muted);
  line-height: 1.4;
}
.gb-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.swatch {
  display: inline-block;
  width: 1.1rem;
  height: 1.1rem;
  border-radius: 4px;
  border: 1px solid var(--border);
  vertical-align: middle;
}
.swatch-btn {
  padding: 0;
  cursor: pointer;
  width: 1.35rem;
  height: 1.35rem;
  background: transparent;
}
.form-hint {
  margin: 0 0 0.85rem;
  color: var(--text-muted);
  font-size: 0.78rem;
  line-height: 1.45;
}
.page-sub strong {
  color: var(--text-h);
  font-weight: 600;
}
.pager-bar {
  display: flex;
  justify-content: flex-end;
  margin-top: 0.85rem;
  padding-top: 0.55rem;
  border-top: 1px solid color-mix(in srgb, var(--border) 35%, transparent);
}
@media (max-width: 900px) {
  .labels-layout {
    grid-template-columns: 1fr;
  }
}
</style>
