<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import http from '../api/http'
import { useAuth } from '../composables/useAuth'
import { openConfirm } from '../composables/confirmDialog'
import { statusLabel } from '../composables/imageStatus'
import { formatTools } from '../composables/toolLabels'
import { useListPager } from '../composables/useListPager'

const router = useRouter()
const projects = ref([])
const {
  page: projectPage,
  pageSize: projectPageSize,
  pageSizes: projectPageSizes,
  total: projectTotal,
  paged: pagedProjects,
  onPageChange: onProjectPageChange,
  onSizeChange: onProjectPageSizeChange,
} = useListPager(projects)
const dash = ref(null)
const labelGroups = ref([])
const name = ref('')
const description = ref('')
const labelGroupId = ref('')
const creating = ref(false)
const showCreate = ref(false)
const { user, roleLabel, canManageProjects, canReview, isSystemAdmin } = useAuth()

const greeting = computed(() => {
  const h = new Date().getHours()
  if (h < 12) return '上午好'
  if (h < 18) return '下午好'
  return '晚上好'
})

const statusEntries = computed(() => {
  const by = dash.value?.byStatus || {}
  return Object.entries(by)
})

async function load() {
  const reqs = [http.get('/projects'), http.get('/dashboard')]
  if (canManageProjects.value) reqs.push(http.get('/label-groups'))
  const [p, d, g] = await Promise.all(reqs)
  projects.value = p.data
  dash.value = d.data
  if (g) {
    labelGroups.value = g.data
    if (!labelGroupId.value && g.data[0]) labelGroupId.value = String(g.data[0].id)
  }
}

async function createProject() {
  if (!labelGroupId.value) {
    ElMessage.warning('请先选择标签组')
    return
  }
  creating.value = true
  try {
    const { data } = await http.post('/projects', {
      name: name.value,
      description: description.value,
      labelGroupId: Number(labelGroupId.value),
      tools: ['classification', 'bbox', 'polygon', 'brush'],
    })
    name.value = ''
    description.value = ''
    showCreate.value = false
    ElMessage.success('项目已创建')
    await load()
    router.push(`/projects/${data.id}`)
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '创建失败')
  } finally {
    creating.value = false
  }
}

function openFirstAnnotate() {
  const p = projects.value[0]
  if (p) router.push(`/projects/${p.id}/annotate`)
}

function goCreateLabelGroup() {
  showCreate.value = false
  router.push('/labels')
}

async function removeProject(row) {
  const ok = await openConfirm({
    title: '删除项目？',
    message: `将删除「${row.name}」及其全部图片与标注，不可恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  try {
    await http.delete(`/projects/${row.id}`)
    ElMessage.success('项目已删除')
    await load()
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '删除失败')
  }
}

onMounted(load)
</script>

<template>
  <div class="page workspace-page">
    <header class="page-hero">
      <div>
        <p class="page-eyebrow">工作台 · Workspace</p>
        <h1>{{ greeting }}，{{ user?.username || '用户' }}</h1>
        <p class="page-sub">{{ roleLabel }} · 项目进度与入口。</p>
      </div>
      <div class="page-actions">
        <el-button @click="router.push('/tasks')">我的任务</el-button>
        <el-button v-if="canReview" @click="router.push('/review')">待审核</el-button>
        <el-button v-if="projects.length" @click="openFirstAnnotate">继续标注</el-button>
        <el-button v-if="canManageProjects" type="primary" @click="showCreate = true">
          新建项目
        </el-button>
      </div>
    </header>

    <section v-if="dash" class="ws-block">
      <header class="ws-block-head">
        <h2>工作总览</h2>
        <p>项目规模与个人待办；流水线各状态见下方「图片状态分布」。</p>
      </header>
      <div class="metrics-row">
        <div class="metric-tile">
          <span class="m-label">项目</span>
          <strong>{{ dash.counts.projects }}</strong>
        </div>
        <div class="metric-tile">
          <span class="m-label">完成率</span>
          <strong>{{ dash.counts.completionRate }}%</strong>
          <small>{{ dash.counts.approved }}/{{ dash.counts.images }} 已通过</small>
        </div>
        <div class="metric-tile">
          <span class="m-label">我的待办</span>
          <strong>{{ dash.counts.myPending }}</strong>
          <small>待标 / 进行中 / 已打回</small>
        </div>
        <div class="metric-tile">
          <span class="m-label">待审核</span>
          <strong>{{ dash.counts.myReview }}</strong>
          <small>已提交队列</small>
        </div>
      </div>
    </section>

    <section v-if="dash" class="ws-block">
      <header class="ws-block-head">
        <h2>图片状态分布</h2>
        <p>全库图片按流水线状态拆分（与上方「我的待办」口径不同：此处为全局计数）。</p>
      </header>
      <div class="status-grid">
        <div
          v-for="([k, n]) in statusEntries"
          :key="k"
          class="status-card"
          :class="`st-${k}`"
        >
          <div class="sc-top">
            <span class="sc-dot" aria-hidden="true" />
            <span class="sc-name">{{ statusLabel(k) }}</span>
          </div>
          <div class="sc-value">{{ n }}</div>
          <div class="sc-meta">
            {{
              dash.counts.images
                ? ((n / dash.counts.images) * 100).toFixed(1)
                : '0.0'
            }}%
          </div>
          <div class="sc-bar" aria-hidden="true">
            <i
              :style="{
                width: (dash.counts.images ? (n / dash.counts.images) * 100 : 0) + '%',
              }"
            />
          </div>
        </div>
      </div>
    </section>

    <section class="ws-block projects-section">
      <header class="ws-block-head with-action">
        <div>
          <h2>我的项目</h2>
          <p>进入详情上传图片，或直接打开标注工作台；删除仅系统管理员可用。</p>
        </div>
        <el-tag size="small" type="info">{{ projects.length }}</el-tag>
      </header>

      <el-table
        :data="pagedProjects"
        stripe
        empty-text="暂无项目，请使用右上角「新建项目」"
        class="projects-table"
      >
        <el-table-column label="名称" min-width="180">
          <template #default="{ row }">
            <div class="name">{{ row.name }}</div>
            <div class="desc">{{ row.description || '无描述' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="图片" width="90">
          <template #default="{ row }">{{ row._count?.images ?? 0 }}</template>
        </el-table-column>
        <el-table-column label="标签组" min-width="120">
          <template #default="{ row }">
            <div>{{ row.labelGroup?.name || '-' }}</div>
            <div class="desc">{{ row._count?.labels ?? row.labelCount ?? 0 }} 个标签</div>
          </template>
        </el-table-column>
        <el-table-column label="工具" min-width="160">
          <template #default="{ row }">
            <span class="desc">{{ formatTools(row.tools) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" :width="isSystemAdmin ? 200 : 140" align="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button type="primary" link @click="router.push(`/projects/${row.id}`)">
                详情
              </el-button>
              <el-button type="primary" link @click="router.push(`/projects/${row.id}/annotate`)">
                标注
              </el-button>
              <el-button v-if="isSystemAdmin" type="danger" link @click="removeProject(row)">
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>
      <div v-if="projectTotal > 0" class="pager-bar">
        <el-pagination
          background
          layout="total, sizes, prev, pager, next"
          :total="projectTotal"
          :current-page="projectPage"
          :page-size="projectPageSize"
          :page-sizes="projectPageSizes"
          @current-change="onProjectPageChange"
          @size-change="onProjectPageSizeChange"
        />
      </div>
    </section>

    <el-dialog
      v-model="showCreate"
      title="新建项目"
      width="460px"
      destroy-on-close
      align-center
    >
      <el-form label-position="top" @submit.prevent>
        <el-form-item label="名称" required>
          <el-input v-model="name" placeholder="项目名称" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input
            v-model="description"
            type="textarea"
            :rows="3"
            placeholder="可写一段说明（可选）"
          />
        </el-form-item>
        <el-form-item label="标签组" required>
          <el-select v-model="labelGroupId" placeholder="选择标签组" style="width: 100%">
            <el-option
              v-for="g in labelGroups"
              :key="g.id"
              :label="`${g.name}（${g._count?.labels ?? 0}）`"
              :value="String(g.id)"
            />
          </el-select>
        </el-form-item>
        <p class="form-hint">
          项目必须绑定一个标签组；组内标签用于标注。若无标签组，请先到「标签」页创建。
        </p>
        <el-button v-if="!labelGroups.length" link type="primary" @click="goCreateLabelGroup">
          去创建标签组
        </el-button>
      </el-form>
      <template #footer>
        <el-button @click="showCreate = false">取消</el-button>
        <el-button
          type="primary"
          :disabled="!name || !labelGroupId"
          :loading="creating"
          @click="createProject"
        >
          创建
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.ws-block {
  margin-bottom: 1.65rem;
  padding-bottom: 1.35rem;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 40%, transparent);
  min-width: 0;
}
.ws-block:last-of-type {
  border-bottom: none;
  padding-bottom: 0;
  margin-bottom: 0;
}
.ws-block-head {
  margin-bottom: 0.95rem;
}
.ws-block-head.with-action {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem 1rem;
}
.ws-block-head h2 {
  margin: 0;
  font-size: 1.28rem;
  font-weight: 650;
  color: var(--text-h);
  letter-spacing: 0.01em;
  line-height: 1.25;
}
.ws-block-head p {
  margin: 0.35rem 0 0;
  max-width: 40rem;
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--text-muted);
}
.head-meta {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  flex-shrink: 0;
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
  padding: 0.35rem 1rem;
  border-right: 1px solid color-mix(in srgb, var(--border) 45%, transparent);
}
.metric-tile:first-child {
  padding-left: 0.05rem;
}
.metric-tile:last-child {
  border-right: none;
  padding-right: 0.05rem;
}
.m-label {
  display: block;
  color: var(--text-muted);
  font-size: 0.75rem;
  margin-bottom: 0.2rem;
  letter-spacing: 0.02em;
}
.metric-tile strong {
  display: block;
  font-size: 1.4rem;
  color: var(--text-h);
  font-variant-numeric: tabular-nums;
  line-height: 1.15;
}
.metric-tile small {
  display: block;
  margin-top: 0.2rem;
  color: var(--text-muted);
  font-size: 0.72rem;
}
.status-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 0.75rem;
  width: 100%;
  min-width: 0;
}
.status-card {
  --st: var(--accent);
  min-width: 0;
  padding: 0.85rem 0.9rem 0.75rem;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--hover-wash);
  transition: border-color 0.15s;
}
.status-card:hover {
  border-color: color-mix(in srgb, var(--accent) 35%, var(--border));
}
.status-card.st-pending {
  --st: #8a9bb0;
}
.status-card.st-in_progress {
  --st: #d4a017;
}
.status-card.st-submitted {
  --st: #4f8fd6;
}
.status-card.st-approved {
  --st: #2f9e9a;
}
.status-card.st-rejected {
  --st: #d45d5d;
}
.sc-top {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin-bottom: 0.45rem;
}
.sc-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--st);
  flex-shrink: 0;
}
.sc-name {
  color: var(--text-muted);
  font-size: 0.76rem;
  letter-spacing: 0.02em;
}
.sc-value {
  color: var(--st);
  font-size: 1.45rem;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  font-family: var(--font-mono);
  line-height: 1.1;
}
.sc-meta {
  margin-top: 0.2rem;
  color: var(--text-muted);
  font-size: 0.72rem;
  font-variant-numeric: tabular-nums;
}
.sc-bar {
  margin-top: 0.65rem;
  height: 3px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  overflow: hidden;
}
.sc-bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--st);
}
.name {
  font-weight: 600;
  color: var(--text-h);
}
.desc {
  margin-top: 0.15rem;
  font-size: 0.8rem;
  color: var(--text-muted);
}
.form-hint {
  margin: 0 0 0.75rem;
  color: var(--text-muted);
  font-size: 0.78rem;
  line-height: 1.45;
}
.pager-bar {
  display: flex;
  justify-content: flex-end;
  margin-top: 0.85rem;
  padding-top: 0.55rem;
  border-top: 1px solid color-mix(in srgb, var(--border) 35%, transparent);
}
@media (max-width: 960px) {
  .metrics-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.75rem 0.5rem;
  }
  .metric-tile {
    border-right: none;
    padding: 0.25rem 0.15rem;
  }
  .status-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
