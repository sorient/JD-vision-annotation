<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import http from '../api/http'
import { useAuth } from '../composables/useAuth'
import { openConfirm } from '../composables/confirmDialog'

const route = useRoute()
const router = useRouter()
const { canManageProjects, isSystemAdmin } = useAuth()
const id = computed(() => route.params.id)

const ds = ref(null)
const items = ref([])
const itemTotal = ref(0)
const page = ref(1)
const pageSize = ref(50)
/** list | grid */
const viewMode = ref(localStorage.getItem('datasetItemView') || 'list')

function setViewMode(mode) {
  viewMode.value = mode
  localStorage.setItem('datasetItemView', mode)
}

function thumbUrl(it) {
  return it?.imagePath ? `/uploads/${it.imagePath}` : ''
}

async function load() {
  const { data } = await http.get(`/datasets/${id.value}`, {
    params: { page: page.value, pageSize: pageSize.value },
  })
  ds.value = data
  items.value = data.items || []
  itemTotal.value = data.total ?? data._count?.items ?? items.value.length
  if (data.page != null) page.value = data.page
  if (data.pageSize != null) pageSize.value = data.pageSize
}

function onPageChange(p) {
  page.value = p
  load()
}

function onPageSizeChange(size) {
  pageSize.value = size
  page.value = 1
  load()
}

async function removeItem(item) {
  const ok = await openConfirm({
    title: '移出样本？',
    message: `确定从数据集移出「${item.originalName}」？`,
    confirmText: '移出',
    danger: true,
  })
  if (!ok) return
  try {
    await http.delete(`/datasets/${id.value}/items/${item.id}`)
    ElMessage.success('已移出')
    await load()
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '移出失败')
  }
}

async function removeDataset() {
  const ok = await openConfirm({
    title: '删除数据集？',
    message: `将删除「${ds.value?.name}」及全部快照文件，不可恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  try {
    await http.delete(`/datasets/${id.value}`)
    router.push('/datasets')
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '删除失败')
  }
}

watch(id, () => load())
onMounted(load)
</script>

<template>
  <div v-if="ds" class="page">
    <header class="page-hero">
      <div>
        <p class="page-eyebrow">数据集 · Dataset</p>
        <h1>{{ ds.name }}</h1>
        <p class="page-sub">
          {{ ds.description || '无描述' }} · 标签组：{{ ds.labelGroup?.name || '尚未锁定' }} ·
          {{ itemTotal }} 张
        </p>
      </div>
      <div class="page-actions">
        <el-button @click="router.push('/datasets')">返回</el-button>
        <el-button v-if="isSystemAdmin" type="danger" @click="removeDataset">
          删除数据集
        </el-button>
      </div>
    </header>

    <el-card shadow="never">
      <template #header>
        <div class="card-head">
          <span>样本列表</span>
          <el-space wrap>
            <el-radio-group :model-value="viewMode" size="small" @change="setViewMode">
              <el-radio-button value="list" label="list">列表</el-radio-button>
              <el-radio-button value="grid" label="grid">缩略图</el-radio-button>
            </el-radio-group>
            <span class="muted">快照：入集后项目侧修改不影响此处</span>
          </el-space>
        </div>
      </template>

      <el-table
        v-if="viewMode === 'list'"
        :data="items"
        stripe
        table-layout="auto"
        row-key="id"
        empty-text="暂无样本。请到项目详情勾选已通过图片「加入数据集」。"
      >
        <el-table-column label="预览" width="72">
          <template #default="{ row }">
            <img class="thumb" :src="thumbUrl(row)" :alt="row.originalName" />
          </template>
        </el-table-column>
        <el-table-column prop="originalName" label="文件" min-width="160" show-overflow-tooltip />
        <el-table-column label="尺寸" width="110">
          <template #default="{ row }">{{ row.width }}×{{ row.height }}</template>
        </el-table-column>
        <el-table-column label="标注数" width="80">
          <template #default="{ row }">{{ row.annotations?.length ?? 0 }}</template>
        </el-table-column>
        <el-table-column label="来源图" width="88">
          <template #default="{ row }">{{ row.sourceImageId ?? '-' }}</template>
        </el-table-column>
        <el-table-column v-if="canManageProjects" label="" width="72" align="right">
          <template #default="{ row }">
            <el-button type="danger" link @click="removeItem(row)">移出</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div v-else>
        <div v-if="items.length" class="thumb-grid">
          <el-card
            v-for="it in items"
            :key="it.id"
            shadow="never"
            class="thumb-card"
            :body-style="{ padding: 0 }"
          >
            <div class="thumb-media">
              <el-tag v-if="it.sourceImageId" class="thumb-tag" size="small" type="info">
                来源 #{{ it.sourceImageId }}
              </el-tag>
              <img
                :src="thumbUrl(it)"
                :alt="it.originalName"
                loading="lazy"
                @error="($e) => ($e.target.style.opacity = 0.25)"
              />
            </div>
            <div class="thumb-body">
              <div class="thumb-name" :title="it.originalName">{{ it.originalName }}</div>
              <div class="thumb-meta">
                <span>#{{ it.id }}</span>
                <span>{{ it.width }}×{{ it.height }}</span>
                <span>标注 {{ it.annotations?.length ?? 0 }}</span>
              </div>
              <div v-if="canManageProjects" class="thumb-actions">
                <el-button type="danger" size="small" @click="removeItem(it)">移出</el-button>
              </div>
            </div>
          </el-card>
        </div>
        <el-empty v-else description="暂无样本。请到项目详情勾选已通过图片「加入数据集」。" />
      </div>

      <div v-if="itemTotal > 0" class="pager">
        <el-pagination
          background
          layout="total, sizes, prev, pager, next, jumper"
          :total="itemTotal"
          :current-page="page"
          :page-size="pageSize"
          :page-sizes="[24, 50, 100]"
          @current-change="onPageChange"
          @size-change="onPageSizeChange"
        />
      </div>
    </el-card>
  </div>
</template>

<style scoped>
.pager {
  margin-top: 1rem;
  display: flex;
  justify-content: flex-end;
}
.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}
.muted {
  font-size: 0.82rem;
  color: var(--el-text-color-secondary);
}
.thumb {
  width: 56px;
  height: 56px;
  object-fit: cover;
  border-radius: 6px;
  border: 1px solid var(--border);
  display: block;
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
  transition: border-color 0.15s;
}
.thumb-card:hover {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border)) !important;
}
.thumb-media {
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
.thumb-tag {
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
