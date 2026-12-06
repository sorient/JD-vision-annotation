<script setup>
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import http from '../api/http'
import { useAuth } from '../composables/useAuth'
import { openConfirm } from '../composables/confirmDialog'
import { useListPager } from '../composables/useListPager'

const router = useRouter()
const { canManageProjects, isSystemAdmin } = useAuth()

const list = ref([])
const {
  page,
  pageSize,
  pageSizes,
  total,
  paged,
  onPageChange,
  onSizeChange,
} = useListPager(list)
const name = ref('')
const description = ref('')
const creating = ref(false)
const showCreate = ref(false)

async function load() {
  const { data } = await http.get('/datasets')
  list.value = data
}

async function create() {
  creating.value = true
  try {
    const { data } = await http.post('/datasets', {
      name: name.value.trim(),
      description: description.value.trim() || undefined,
    })
    name.value = ''
    description.value = ''
    showCreate.value = false
    ElMessage.success('已创建')
    await load()
    router.push(`/datasets/${data.id}`)
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '创建失败')
  } finally {
    creating.value = false
  }
}

async function removeDataset(row) {
  const ok = await openConfirm({
    title: '删除数据集？',
    message: `将删除「${row.name}」及全部快照文件，不可恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  try {
    await http.delete(`/datasets/${row.id}`)
    ElMessage.success('数据集已删除')
    await load()
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '删除失败')
  }
}

onMounted(load)
</script>

<template>
  <div class="page">
    <header class="page-hero">
      <div>
        <p class="page-eyebrow">数据集 · Datasets</p>
        <h1>数据集</h1>
        <p class="page-sub">从项目精选已通过图片入集；在「训练」页选用数据集一键调度 YOLO。</p>
      </div>
      <div class="page-actions">
        <el-button v-if="canManageProjects" type="primary" @click="showCreate = true">
          新建数据集
        </el-button>
      </div>
    </header>

    <section class="section">
      <header class="section-head">
        <strong>全部数据集</strong>
        <el-tag size="small" type="info">{{ list.length }}</el-tag>
      </header>
      <el-table :data="paged" stripe empty-text="暂无数据集，点击右上角新建">
        <el-table-column label="名称" min-width="220">
          <template #default="{ row }">
            <div class="name">{{ row.name }}</div>
            <div class="desc">{{ row.description || '无描述' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="标签组" min-width="120">
          <template #default="{ row }">{{ row.labelGroup?.name || '入集后锁定' }}</template>
        </el-table-column>
        <el-table-column label="样本数" width="100">
          <template #default="{ row }">{{ row._count?.items ?? 0 }}</template>
        </el-table-column>
        <el-table-column label="更新" width="180">
          <template #default="{ row }">{{ new Date(row.updatedAt).toLocaleString() }}</template>
        </el-table-column>
        <el-table-column label="操作" :width="isSystemAdmin ? 140 : 80" align="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button type="primary" link @click="router.push(`/datasets/${row.id}`)">
                打开
              </el-button>
              <el-button v-if="isSystemAdmin" type="danger" link @click="removeDataset(row)">
                删除
              </el-button>
            </div>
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
    </section>

    <el-dialog
      v-model="showCreate"
      title="新建数据集"
      width="480px"
      destroy-on-close
      align-center
    >
      <el-form label-position="top" @submit.prevent>
        <el-form-item label="名称" required>
          <el-input v-model="name" placeholder="数据集名称" maxlength="128" show-word-limit />
        </el-form-item>
        <el-form-item label="描述">
          <el-input
            v-model="description"
            type="textarea"
            :rows="4"
            placeholder="可写一段说明：用途、来源、划分约定等（可选）"
            maxlength="2000"
            show-word-limit
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showCreate = false">取消</el-button>
        <el-button
          type="primary"
          :disabled="!name.trim()"
          :loading="creating"
          @click="create"
        >
          创建
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.85rem;
  padding-bottom: 0.55rem;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 45%, transparent);
}
.section-head strong {
  color: var(--text-h);
  font-size: 0.95rem;
}
.name {
  font-weight: 600;
  color: var(--text-h);
}
.desc {
  margin-top: 0.2rem;
  font-size: 0.8rem;
  color: var(--text-muted);
  white-space: pre-wrap;
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.pager-bar {
  display: flex;
  justify-content: flex-end;
  margin-top: 0.85rem;
  padding-top: 0.55rem;
  border-top: 1px solid color-mix(in srgb, var(--border) 35%, transparent);
}
</style>
