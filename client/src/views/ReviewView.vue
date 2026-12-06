<script setup>
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import http from '../api/http'
import { statusLabel } from '../composables/imageStatus'
import { useListPager } from '../composables/useListPager'

const router = useRouter()
const rows = ref([])
const loading = ref(true)
const {
  page,
  pageSize,
  pageSizes,
  total,
  paged,
  onPageChange,
  onSizeChange,
} = useListPager(rows)

async function load() {
  loading.value = true
  try {
    const { data: list } = await http.get('/projects')
    const chunks = await Promise.all(
      list.map(async (p) => {
        const { data } = await http.get(`/projects/${p.id}/images/queue`, {
          params: { mode: 'review' },
        })
        return data.map((img) => ({ ...img, projectName: p.name, projectId: p.id }))
      })
    )
    rows.value = chunks.flat().sort((a, b) => a.id - b.id)
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '加载失败')
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="page">
    <header class="page-hero">
      <div>
        <p class="page-eyebrow">审核队列 · Review</p>
        <h1>待审核</h1>
        <p class="page-sub">跨项目汇总已提交、待复核的图片。</p>
      </div>
    </header>

    <el-card shadow="never" v-loading="loading">
      <el-table :data="paged" stripe empty-text="当前没有待审核项">
        <el-table-column prop="projectName" label="项目" min-width="140" />
        <el-table-column prop="originalName" label="图片" min-width="180" show-overflow-tooltip />
        <el-table-column label="状态" width="120">
          <template #default="{ row }">
            <el-tag size="small" type="warning">{{ statusLabel(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="标注数" width="90">
          <template #default="{ row }">{{ row._count?.annotations ?? 0 }}</template>
        </el-table-column>
        <el-table-column label="" width="100" align="right">
          <template #default="{ row }">
            <el-button
              type="primary"
              link
              @click="router.push(`/projects/${row.projectId}/annotate/${row.id}`)"
            >
              审核
            </el-button>
          </template>
        </el-table-column>
      </el-table>
      <div v-if="total > 0" class="pager-bar">
        <el-pagination
          background
          layout="total, sizes, prev, pager, next"
          :total="total"
          :current-page="page"
          :page-size="pageSize"
          :page-sizes="pageSizes"
          @current-change="onPageChange"
          @size-change="onSizeChange"
        />
      </div>
    </el-card>
  </div>
</template>

<style scoped>
.pager-bar {
  display: flex;
  justify-content: flex-end;
  margin-top: 0.85rem;
  padding-top: 0.55rem;
  border-top: 1px solid color-mix(in srgb, var(--border) 35%, transparent);
}
</style>
