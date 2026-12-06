<script setup>
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import http from '../api/http'
import { ROLES, roleLabel, useAuth } from '../composables/useAuth'
import { openConfirm } from '../composables/confirmDialog'
import { useListPager } from '../composables/useListPager'

const { user: me } = useAuth()
const myId = computed(() => me.value?.id)

const users = ref([])
const {
  page,
  pageSize,
  pageSizes,
  total,
  paged,
  onPageChange,
  onSizeChange,
} = useListPager(users)
const username = ref('')
const password = ref('')
const role = ref('annotator')
const creating = ref(false)

const editVisible = ref(false)
const editId = ref(null)
const editRole = ref('annotator')
const editPassword = ref('')
const saving = ref(false)

function isSelf(u) {
  return myId.value != null && Number(u.id) === Number(myId.value)
}

async function load() {
  const { data } = await http.get('/auth/users')
  users.value = data
}

async function createUser() {
  creating.value = true
  try {
    await http.post('/auth/users', {
      username: username.value.trim(),
      password: password.value,
      role: role.value,
    })
    username.value = ''
    password.value = ''
    ElMessage.success('账号已创建')
    await load()
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '创建失败')
  } finally {
    creating.value = false
  }
}

function startEdit(u) {
  editId.value = u.id
  editRole.value = u.role
  editPassword.value = ''
  editVisible.value = true
}

async function saveEdit() {
  saving.value = true
  try {
    const body = { role: editRole.value }
    if (editPassword.value) body.password = editPassword.value
    await http.patch(`/auth/users/${editId.value}`, body)
    editVisible.value = false
    ElMessage.success('已保存')
    await load()
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '保存失败')
  } finally {
    saving.value = false
  }
}

async function removeUser(u) {
  if (isSelf(u)) {
    ElMessage.warning('不能删除当前登录账号')
    return
  }
  const ok = await openConfirm({
    title: '删除账号？',
    message: `确定删除账号「${u.username}」？`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  try {
    await http.delete(`/auth/users/${u.id}`)
    ElMessage.success('已删除')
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
        <p class="page-eyebrow">账号 · Accounts</p>
        <h1>账号管理</h1>
        <p class="page-sub">三级角色：系统管理员 / 标注员 / 只读用户。</p>
      </div>
    </header>

    <el-card shadow="never">
      <template #header>新建账号</template>
      <el-space wrap>
        <el-input v-model="username" placeholder="用户名" style="width: 160px" autocomplete="off" />
        <el-input
          v-model="password"
          type="password"
          show-password
          placeholder="初始密码"
          style="width: 160px"
          autocomplete="new-password"
        />
        <el-select v-model="role" style="width: 140px">
          <el-option v-for="r in ROLES" :key="r.value" :label="r.label" :value="r.value" />
        </el-select>
        <el-button type="primary" :loading="creating" @click="createUser">创建</el-button>
      </el-space>
    </el-card>

    <el-card shadow="never">
      <template #header>账号列表</template>
      <el-table :data="paged" stripe empty-text="暂无账号">
        <el-table-column prop="id" label="ID" width="70" />
        <el-table-column prop="username" label="用户名" min-width="140" />
        <el-table-column label="角色" min-width="120">
          <template #default="{ row }">{{ roleLabel(row.role) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="160" align="right">
          <template #default="{ row }">
            <el-button type="primary" link @click="startEdit(row)">编辑</el-button>
            <el-button type="danger" link :disabled="isSelf(row)" @click="removeUser(row)">
              删除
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

    <el-dialog v-model="editVisible" title="编辑账号" width="420px" destroy-on-close>
      <el-form label-position="top">
        <el-form-item label="角色">
          <el-select v-model="editRole" style="width: 100%">
            <el-option v-for="r in ROLES" :key="r.value" :label="r.label" :value="r.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="重置密码（留空则不改）">
          <el-input v-model="editPassword" type="password" show-password />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveEdit">保存</el-button>
      </template>
    </el-dialog>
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
