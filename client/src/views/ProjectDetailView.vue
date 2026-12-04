<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import http from '../api/http'
import { useAuth } from '../composables/useAuth'
import { IMAGE_STATUS_OPTIONS, statusLabel } from '../composables/imageStatus'

const route = useRoute()
const router = useRouter()
const projectId = computed(() => route.params.id)
const { canManageProjects } = useAuth()

const project = ref(null)
const images = ref([])
const imageTotal = ref(0)
const page = ref(1)
const pageSize = ref(50)
const stats = ref(null)
const datasets = ref([])
const statusFilter = ref('')
const fileInput = ref(null)
const selectedIds = ref([])
const targetDatasetId = ref('')
const forceAdd = ref(false)
const showAddScope = ref(false)
const addScopeLoading = ref(false)
/** list | grid */
const viewMode = ref(localStorage.getItem('projectImageView') || 'list')
const labelsOpen = ref(false)
const staffOpen = ref(false)

const selectedCount = computed(() => selectedIds.value.length)
const allSelected = computed(
  () => images.value.length > 0 && selectedCount.value === images.value.length
)
const partSelected = computed(() => selectedCount.value > 0 && !allSelected.value)
const pendingCount = computed(
  () =>
    (stats.value?.byStatus?.pending || 0) +
    (stats.value?.byStatus?.in_progress || 0) +
    (stats.value?.byStatus?.rejected || 0)
)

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

function setViewMode(mode) {
  viewMode.value = mode
  localStorage.setItem('projectImageView', mode)
}

function thumbUrl(img) {
  return img?.path ? `/uploads/${img.path}` : ''
}

async function loadMeta() {
  const [p, s] = await Promise.all([
    http.get(`/projects/${projectId.value}`),
    http.get(`/projects/${projectId.value}/stats`),
  ])
  project.value = p.data
  stats.value = s.data
}

async function loadImages() {
  const { data } = await http.get(`/projects/${projectId.value}/images`, {
    params: {
      page: page.value,
      pageSize: pageSize.value,
      ...(statusFilter.value ? { status: statusFilter.value } : {}),
    },
  })
  // 兼容旧接口（直接数组）
  if (Array.isArray(data)) {
    images.value = data
    imageTotal.value = data.length
  } else {
    images.value = data.items || []
    imageTotal.value = data.total ?? 0
    page.value = data.page ?? page.value
    pageSize.value = data.pageSize ?? pageSize.value
  }
  selectedIds.value = selectedIds.value.filter((id) =>
    images.value.some((img) => img.id === id)
  )
}

async function load() {
  await Promise.all([loadMeta(), loadImages()])
}

function onStatusFilterChange() {
  page.value = 1
  selectedIds.value = []
  loadImages()
}

function onPageChange(p) {
  page.value = p
  loadImages()
}

function onPageSizeChange(size) {
  pageSize.value = size
  page.value = 1
  loadImages()
}

async function loadDatasets() {
  if (!canManageProjects.value) return
  const { data } = await http.get('/datasets')
  datasets.value = data
  if (!targetDatasetId.value && data.length) {
    targetDatasetId.value = String(data[0].id)
  }
}

function toggleSelect(id) {
  const i = selectedIds.value.indexOf(id)
  if (i >= 0) selectedIds.value.splice(i, 1)
  else selectedIds.value.push(id)
}

function toggleSelectAll() {
  if (selectedIds.value.length === images.value.length) {
    selectedIds.value = []
  } else {
    selectedIds.value = images.value.map((img) => img.id)
  }
}

async function postAddToDataset(imageIds) {
  const { data } = await http.post(`/datasets/${targetDatasetId.value}/items`, {
    imageIds,
    force: forceAdd.value || undefined,
  })
  const errN = data.errors?.length || 0
  const msg = `已加入 ${data.added} 张` + (errN ? `，${errN} 张失败` : '')
  if (errN) {
    ElMessage.warning(msg)
    ElMessage.error({
      message: data.errors
        .slice(0, 5)
        .map((e) => `#${e.imageId}: ${e.error}`)
        .join('；'),
      duration: 6000,
    })
  } else {
    ElMessage.success(msg)
  }
  selectedIds.value = []
  forceAdd.value = false
}

async function fetchAllProjectImageIds() {
  const { data } = await http.get(`/projects/${projectId.value}/images`, {
    params: { idsOnly: 1 },
  })
  const ids = Array.isArray(data?.ids) ? data.ids : []
  if (!ids.length) throw new Error('项目中没有可加入的图片')
  return ids
}

/** 本页已全选且项目还有更多图时，询问范围；否则直接加入勾选 */
async function addToDataset() {
  if (!targetDatasetId.value) {
    ElMessage.warning('请先选择目标数据集（可到「数据集」页新建）')
    return
  }
  if (!selectedIds.value.length) {
    ElMessage.warning('请先勾选图片')
    return
  }
  const pageFullySelected =
    images.value.length > 0 &&
    images.value.every((img) => selectedIds.value.includes(img.id))
  const hasMoreThanPage = imageTotal.value > images.value.length
  if (pageFullySelected && hasMoreThanPage) {
    showAddScope.value = true
    return
  }
  try {
    await postAddToDataset([...selectedIds.value])
  } catch (e) {
    ElMessage.error(e.response?.data?.error || e.message || '加入数据集失败')
  }
}

async function confirmAddScope(scope) {
  addScopeLoading.value = true
  try {
    const ids =
      scope === 'all' ? await fetchAllProjectImageIds() : [...selectedIds.value]
    showAddScope.value = false
    await postAddToDataset(ids)
  } catch (e) {
    ElMessage.error(e.response?.data?.error || e.message || '加入数据集失败')
  } finally {
    addScopeLoading.value = false
  }
}

async function onUpload(e) {
  const files = e.target.files
  if (!files?.length) return
  const fd = new FormData()
  for (const f of files) fd.append('files', f)
  const loading = ElMessage({ message: '上传中…', type: 'info', duration: 0 })
  try {
    await http.post(`/projects/${projectId.value}/images`, fd)
    ElMessage.success(`已上传 ${files.length} 张`)
    await load()
  } catch (err) {
    ElMessage.error(err.response?.data?.error || '上传失败')
  } finally {
    loading.close()
    e.target.value = ''
  }
}

function openAnnotate(imageId) {
  router.push(`/projects/${projectId.value}/annotate/${imageId || ''}`)
}

onMounted(async () => {
  await load()
  await loadDatasets()
})
</script>

<template>
  <div v-if="project" class="page project-detail">
    <header class="page-hero compact-hero">
      <div class="hero-main">
        <h1>{{ project.name }}</h1>
        <p class="page-sub hero-sub">
          <span>{{ project.description || '无描述' }}</span>
          <span class="dot">·</span>
          <span>标签组 {{ project.labelGroup?.name || '未绑定' }}（{{ project.labels?.length || 0 }}）</span>
          <el-button link type="primary" @click="labelsOpen = !labelsOpen">
            {{ labelsOpen ? '收起标签' : '展开标签' }}
          </el-button>
          <template v-if="canManageProjects">
            <span class="dot">·</span>
            <el-button link type="primary" @click="router.push('/labels')">管理标签</el-button>
          </template>
          <template v-if="stats?.byUser?.length">
            <span class="dot">·</span>
            <el-button link type="primary" @click="staffOpen = !staffOpen">
              {{ staffOpen ? '收起人员' : '人员进度' }}
            </el-button>
          </template>
        </p>
      </div>
      <div class="page-actions">
        <el-button @click="router.push('/')">返回</el-button>
        <el-button type="primary" @click="openAnnotate()">开始标注</el-button>
      </div>
    </header>

    <div class="metrics-row" aria-label="项目进度">
      <div class="metric-tile" :title="`${stats?.approved ?? 0} / ${stats?.total ?? 0}`">
        <span class="m-label">完成率</span>
        <strong>{{ Math.round(stats?.completionRate ?? 0) }}%</strong>
        <div class="metric-bar">
          <i :style="{ width: Math.min(100, Math.round(stats?.completionRate ?? 0)) + '%' }" />
        </div>
      </div>
      <div class="metric-tile" title="待标注 / 进行中 / 已打回">
        <span class="m-label">待标注</span>
        <strong>{{ pendingCount }}</strong>
      </div>
      <div class="metric-tile" title="已提交待复核">
        <span class="m-label">待审核</span>
        <strong>{{ stats?.byStatus?.submitted || 0 }}</strong>
      </div>
      <div class="metric-tile" title="审核通过">
        <span class="m-label">已通过</span>
        <strong>{{ stats?.byStatus?.approved || 0 }}</strong>
      </div>
    </div>

    <el-card v-if="labelsOpen" shadow="never">
      <el-space wrap>
        <el-tag
          v-for="l in project.labels"
          :key="l.id"
          effect="plain"
          round
          :color="'transparent'"
          :style="{ borderColor: l.color, color: l.color }"
        >
          {{ l.name }}
        </el-tag>
        <span v-if="!project.labels?.length" class="muted">该组暂无标签</span>
      </el-space>
    </el-card>

    <el-card v-if="staffOpen && stats?.byUser?.length" shadow="never">
      <el-table :data="stats.byUser" size="small" row-key="userId">
        <el-table-column prop="username" label="标注员" />
        <el-table-column prop="total" label="分配" />
        <el-table-column prop="submitted" label="已提交" />
        <el-table-column prop="approved" label="已通过" />
      </el-table>
    </el-card>

    <el-card shadow="never">
      <template #header>
        <div class="card-head">
          <span>
            图片
            <el-tag size="small" type="info" class="count">{{ imageTotal }}</el-tag>
          </span>
          <el-space wrap>
            <el-radio-group :model-value="viewMode" size="small" @change="setViewMode">
              <el-radio-button value="list" label="list">列表</el-radio-button>
              <el-radio-button value="grid" label="grid">缩略图</el-radio-button>
            </el-radio-group>
            <el-select
              v-model="statusFilter"
              placeholder="全部状态"
              clearable
              style="width: 140px"
              @change="onStatusFilterChange"
            >
              <el-option
                v-for="s in IMAGE_STATUS_OPTIONS"
                :key="s.value"
                :label="s.label"
                :value="s.value"
              />
            </el-select>
            <el-button @click="fileInput?.click()">上传</el-button>
            <input ref="fileInput" type="file" accept="image/*" multiple hidden @change="onUpload" />
          </el-space>
        </div>
      </template>

      <el-space v-if="canManageProjects" wrap class="dataset-bar">
        <el-select v-model="targetDatasetId" placeholder="选择目标数据集" style="width: 240px">
          <el-option
            v-for="d in datasets"
            :key="d.id"
            :label="`${d.name}（${d._count?.items ?? 0}）`"
            :value="String(d.id)"
          />
        </el-select>
        <el-button
          type="primary"
          :disabled="!selectedCount || !targetDatasetId"
          @click="addToDataset"
        >
          加入数据集（{{ selectedCount }}）
        </el-button>
        <el-checkbox v-model="forceAdd">强制加入</el-checkbox>
        <el-button @click="router.push('/datasets')">数据集</el-button>
      </el-space>

      <!-- 列表 -->
      <el-table
        v-if="viewMode === 'list'"
        :data="images"
        stripe
        table-layout="auto"
        row-key="id"
        empty-text="暂无图片，请先上传"
      >
        <el-table-column v-if="canManageProjects" width="48">
          <template #header>
            <el-checkbox
              :model-value="allSelected"
              :indeterminate="partSelected"
              @change="toggleSelectAll"
            />
          </template>
          <template #default="{ row }">
            <el-checkbox
              :model-value="selectedIds.includes(row.id)"
              @change="toggleSelect(row.id)"
            />
          </template>
        </el-table-column>
        <el-table-column prop="id" label="ID" width="64" />
        <el-table-column prop="originalName" label="文件" min-width="160" show-overflow-tooltip />
        <el-table-column label="尺寸" width="110">
          <template #default="{ row }">{{ row.width }}×{{ row.height }}</template>
        </el-table-column>
        <el-table-column label="状态" width="96">
          <template #default="{ row }">
            <el-tag size="small" :type="statusTagType(row.status)">
              {{ statusLabel(row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="标注数" width="80">
          <template #default="{ row }">{{ row._count?.annotations ?? 0 }}</template>
        </el-table-column>
        <el-table-column label="分配" min-width="100" show-overflow-tooltip>
          <template #default="{ row }">{{ row.assignedTo?.username || '-' }}</template>
        </el-table-column>
        <el-table-column label="" width="72" align="right">
          <template #default="{ row }">
            <el-button type="primary" link @click="openAnnotate(row.id)">标注</el-button>
          </template>
        </el-table-column>
      </el-table>

      <!-- 缩略图：上图下文，信息齐全 -->
      <div v-else>
        <div v-if="canManageProjects && images.length" class="thumb-select-all">
          <el-checkbox
            :model-value="allSelected"
            :indeterminate="partSelected"
            @change="toggleSelectAll"
          >
            全选当前页（{{ selectedCount }}/{{ images.length }}）
          </el-checkbox>
        </div>
        <div v-if="images.length" class="thumb-grid">
          <el-card
            v-for="img in images"
            :key="img.id"
            shadow="never"
            class="thumb-card"
            :class="{ selected: selectedIds.includes(img.id) }"
            :body-style="{ padding: 0 }"
            title="双击图片开始标注"
          >
            <div class="thumb-media" @dblclick="openAnnotate(img.id)">
              <el-checkbox
                v-if="canManageProjects"
                class="thumb-check"
                :model-value="selectedIds.includes(img.id)"
                @change="toggleSelect(img.id)"
                @click.stop
              />
              <el-tag class="thumb-status" size="small" :type="statusTagType(img.status)">
                {{ statusLabel(img.status) }}
              </el-tag>
              <img
                :src="thumbUrl(img)"
                :alt="img.originalName"
                loading="lazy"
                @error="($e) => ($e.target.style.opacity = 0.25)"
              />
            </div>
            <div class="thumb-body">
              <div class="thumb-name" :title="img.originalName">{{ img.originalName }}</div>
              <div class="thumb-meta">
                <span>#{{ img.id }}</span>
                <span>{{ img.width }}×{{ img.height }}</span>
                <span>标注 {{ img._count?.annotations ?? 0 }}</span>
              </div>
              <div class="thumb-meta">
                <span>分配 {{ img.assignedTo?.username || '—' }}</span>
              </div>
              <div class="thumb-actions">
                <el-button size="small" @click="openAnnotate(img.id)">标注</el-button>
              </div>
            </div>
          </el-card>
        </div>
        <el-empty v-else description="暂无图片，请先上传" />
      </div>

      <div class="pager">
        <el-pagination
          background
          layout="total, sizes, prev, pager, next, jumper"
          :total="imageTotal"
          :current-page="page"
          :page-size="pageSize"
          :page-sizes="[24, 50, 100]"
          @current-change="onPageChange"
          @size-change="onPageSizeChange"
        />
      </div>
    </el-card>

    <el-dialog
      v-model="showAddScope"
      title="加入数据集范围"
      width="440px"
      align-center
      destroy-on-close
      :close-on-click-modal="!addScopeLoading"
    >
      <p class="scope-msg">
        当前已勾选本页全部 {{ images.length }} 张，项目中共有
        {{ imageTotal }} 张（列表筛选下）。请选择加入范围：
      </p>
      <p class="scope-hint">「全部项目图片」会忽略当前状态筛选，加入本项目全部图片。</p>
      <template #footer>
        <el-button :disabled="addScopeLoading" @click="showAddScope = false">取消</el-button>
        <el-button :loading="addScopeLoading" @click="confirmAddScope('page')">
          仅本页（{{ images.length }}）
        </el-button>
        <el-button type="primary" :loading="addScopeLoading" @click="confirmAddScope('all')">
          全部项目图片
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.project-detail {
  gap: 0.75rem;
}
.compact-hero {
  align-items: center;
  gap: 0.75rem;
}
.compact-hero h1 {
  margin: 0;
  font-size: 1.25rem;
  line-height: 1.25;
}
.hero-sub {
  margin-top: 0.2rem;
  font-size: 0.82rem;
  line-height: 1.45;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.2rem 0.35rem;
  max-width: none;
}
.hero-sub .dot {
  color: var(--el-text-color-placeholder);
}
.muted {
  font-size: 0.82rem;
  color: var(--el-text-color-secondary);
}
.metrics-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0;
  width: 100%;
  min-width: 0;
}
.metric-tile {
  min-width: 0;
  padding: 0.35rem 1.1rem;
  border-right: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
}
.metric-tile:first-child {
  padding-left: 0.1rem;
}
.metric-tile:last-child {
  border-right: none;
  padding-right: 0.1rem;
}
.m-label {
  display: block;
  color: var(--text-muted);
  font-size: 0.78rem;
  margin-bottom: 0.25rem;
}
.metric-tile strong {
  display: block;
  font-size: 1.45rem;
  color: var(--text-h);
  font-variant-numeric: tabular-nums;
  line-height: 1.15;
}
.metric-bar {
  margin-top: 0.45rem;
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}
.metric-bar i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--accent), var(--accent-strong));
}
@media (max-width: 960px) {
  .metrics-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.9rem 1rem;
  }
  .metric-tile {
    border-right: none;
    padding: 0.35rem 0.25rem;
  }
}
.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}
.count {
  margin-left: 0.35rem;
}
.scope-msg {
  margin: 0;
  color: var(--text);
  font-size: 0.92rem;
  line-height: 1.55;
}
.scope-hint {
  margin: 0.65rem 0 0;
  color: var(--text-muted);
  font-size: 0.78rem;
  line-height: 1.45;
}
.dataset-bar {
  margin-bottom: 0.75rem;
}
.pager {
  margin-top: 1rem;
  display: flex;
  justify-content: flex-end;
}
.thumb-select-all {
  margin: 0 0 0.65rem;
}
.thumb-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 0.85rem;
}
.thumb-card {
  overflow: hidden;
  border: 1px solid var(--border) !important;
  border-radius: 8px;
  background: var(--bg-panel);
  transition: background 0.15s, border-color 0.15s;
}
.thumb-card:hover {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border)) !important;
}
.thumb-card.selected {
  background: color-mix(in srgb, var(--el-color-primary) 14%, transparent) !important;
  border-color: color-mix(in srgb, var(--accent) 65%, var(--border)) !important;
}
.thumb-media {
  cursor: pointer;
  position: relative;
  aspect-ratio: 4 / 3;
  background: #0a0e13;
  overflow: hidden;
  border-bottom: 1px solid var(--border-soft);
}
.thumb-media img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.thumb-check {
  position: absolute;
  top: 0.45rem;
  left: 0.45rem;
  z-index: 2;
  height: auto;
  padding: 0.2rem 0.25rem 0.2rem 0.4rem;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.45);
}
.thumb-status {
  position: absolute;
  top: 0.45rem;
  right: 0.45rem;
  z-index: 2;
}
.thumb-body {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  padding: 0.65rem 0.7rem 0.75rem;
  min-width: 0;
}
.thumb-name {
  font-size: 0.86rem;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.thumb-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem 0.65rem;
  font-size: 0.75rem;
  color: var(--el-text-color-secondary);
}
.thumb-actions {
  margin-top: 0.25rem;
  display: flex;
  justify-content: flex-end;
}
</style>
