<script setup>
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import appBg from './assets/bg/home-rig.jpg'
import appIcon from './assets/app-icon.svg'
import http from './api/http'
import { useAuth, roleLabel } from './composables/useAuth'
import ConfirmDialog from './components/ConfirmDialog.vue'

const route = useRoute()
const router = useRouter()
const { user, clearSession } = useAuth()

const showNav = computed(() => route.name !== 'login')
const activeMenu = computed(() => {
  const name = String(route.name || '')
  if (['projects', 'project', 'annotate'].includes(name)) return '/'
  if (['datasets', 'dataset'].includes(name)) return '/datasets'
  if (name === 'train') return '/train'
  if (name === 'labels') return '/labels'
  if (name === 'tasks') return '/tasks'
  if (name === 'review') return '/review'
  if (name === 'users') return '/users'
  if (name === 'about') return '/about'
  return route.path
})

const showPwd = ref(false)
const oldPassword = ref('')
const newPassword = ref('')
const pwdLoading = ref(false)

function logout() {
  clearSession()
  router.push('/login')
}

async function changePassword() {
  pwdLoading.value = true
  try {
    await http.post('/auth/change-password', {
      oldPassword: oldPassword.value,
      newPassword: newPassword.value,
    })
    ElMessage.success('密码已更新')
    oldPassword.value = ''
    newPassword.value = ''
    showPwd.value = false
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '修改失败')
  } finally {
    pwdLoading.value = false
  }
}

function onMenuSelect(index) {
  if (route.path !== index) router.push(index)
}
</script>

<template>
  <div class="app-shell">
    <div class="app-bg" aria-hidden="true" :style="{ backgroundImage: `url(${appBg})` }" />

    <el-header v-if="showNav" class="topbar" height="56px">
      <div class="brand-block" @click="router.push('/')">
        <img :src="appIcon" alt="" width="32" height="32" />
        <div>
          <strong>视觉数据标注</strong>
          <span>JD Vision Annotation</span>
        </div>
      </div>
      <el-menu
        mode="horizontal"
        :ellipsis="false"
        :default-active="activeMenu"
        class="top-menu"
        background-color="transparent"
        text-color="var(--el-text-color-secondary)"
        active-text-color="var(--el-color-primary-light-3)"
        @select="onMenuSelect"
      >
        <el-menu-item index="/">工作台</el-menu-item>
        <el-menu-item index="/labels">标签</el-menu-item>
        <el-menu-item index="/datasets">数据集</el-menu-item>
        <el-menu-item index="/train">训练</el-menu-item>
        <el-menu-item index="/tasks">任务</el-menu-item>
        <el-menu-item index="/review">审核</el-menu-item>
        <el-menu-item v-if="user?.role === 'admin'" index="/users">账号</el-menu-item>
        <el-menu-item index="/about">关于</el-menu-item>
      </el-menu>
      <div class="user">
        <span v-if="user?.username" class="user-name">
          {{ user.username }}（{{ roleLabel(user.role) }}）
        </span>
        <el-button link type="primary" @click="showPwd = true">修改密码</el-button>
        <el-button link @click="logout">退出</el-button>
      </div>
    </el-header>

    <el-dialog v-model="showPwd" title="修改密码" width="400px" destroy-on-close>
      <el-form label-position="top" @submit.prevent="changePassword">
        <el-form-item label="原密码">
          <el-input v-model="oldPassword" type="password" show-password autocomplete="current-password" />
        </el-form-item>
        <el-form-item label="新密码（至少 6 位）">
          <el-input v-model="newPassword" type="password" show-password autocomplete="new-password" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showPwd = false">取消</el-button>
        <el-button type="primary" :loading="pwdLoading" @click="changePassword">确认修改</el-button>
      </template>
    </el-dialog>

    <ConfirmDialog />

    <main class="main">
      <router-view />
    </main>

    <el-footer v-if="showNav" class="app-footer" height="auto">
      <span>JD Vision Annotation v0.1.0</span>
      <span>内网部署 · 数据本地存储</span>
      <el-button link type="primary" @click="router.push('/about')">关于与文档</el-button>
    </el-footer>
  </div>
</template>

<style scoped>
.topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 0 var(--jd-page-x);
  border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
  background: var(--topbar-bg);
  backdrop-filter: blur(10px);
}
.brand-block {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  cursor: pointer;
  flex-shrink: 0;
}
.brand-block strong {
  display: block;
  font-size: 15px;
  color: var(--text-h);
}
.brand-block span {
  display: block;
  font-size: 11px;
  color: var(--text-muted);
  font-weight: 400;
}
.top-menu {
  flex: 1;
  border-bottom: none !important;
  min-width: 0;
}
.top-menu :deep(.el-menu-item) {
  border-bottom: none !important;
}
.user {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  flex-shrink: 0;
  font-size: 0.9rem;
  color: var(--el-text-color-secondary);
}
.user-name {
  margin-right: 0.35rem;
}
.app-footer {
  position: relative;
  z-index: 1;
  display: flex;
  gap: 1rem;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  padding: 0.75rem var(--jd-page-x);
  border-top: 1px solid color-mix(in srgb, var(--el-border-color) 40%, transparent);
  background: transparent;
  color: var(--el-text-color-secondary);
  font-size: 0.8rem;
}
</style>
