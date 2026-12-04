<script setup>
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import http from '../api/http'
import appIcon from '../assets/app-icon.svg'
import { setSession } from '../composables/useAuth'

const router = useRouter()
const route = useRoute()
const username = ref('')
const password = ref('')
const loading = ref(false)

async function submit() {
  loading.value = true
  try {
    const { data } = await http.post('/auth/login', {
      username: username.value,
      password: password.value,
    })
    setSession(data.token, data.user)
    router.replace(route.query.redirect || '/')
  } catch (e) {
    ElMessage.error(e.response?.data?.error || '登录失败')
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="login-page">
    <section class="login-hero">
      <div class="hero-brand">
        <img :src="appIcon" alt="" width="48" height="48" />
        <div>
          <h1>视觉数据标注平台</h1>
          <p class="en">JD Vision Annotation</p>
        </div>
      </div>
      <p class="lead">
        覆盖图像分类、目标检测、多边形分割与画笔掩码，并支持提交审核与一键训练调度。
      </p>
      <el-space direction="vertical" alignment="stretch" :size="14" class="features">
        <div>
          <strong>多任务标注</strong>
          <p class="muted">分类 / 矩形框 / 多边形 / 画笔掩码</p>
        </div>
        <div>
          <strong>协作审核</strong>
          <p class="muted">标注员提交，管理员通过或打回</p>
        </div>
        <div>
          <strong>训练调度</strong>
          <p class="muted">数据集精选 + SSH 训练机 YOLO 调度</p>
        </div>
        <div>
          <strong>内网自托管</strong>
          <p class="muted">数据落本地磁盘与 MariaDB</p>
        </div>
      </el-space>
      <p class="footnote muted">骏铎智造 · 内部授权使用 · 建议 Chrome / Edge</p>
    </section>

    <el-card class="login-card" shadow="never">
      <template #header>
        <div>
          <h2>账号登录</h2>
          <p class="muted">请使用管理员分配的账号进入系统</p>
        </div>
      </template>
      <el-form label-position="top" @submit.prevent="submit">
        <el-form-item label="用户名">
          <el-input v-model="username" autocomplete="username" placeholder="例如 admin" />
        </el-form-item>
        <el-form-item label="密码">
          <el-input
            v-model="password"
            type="password"
            show-password
            autocomplete="current-password"
            placeholder="密码"
            @keyup.enter="submit"
          />
        </el-form-item>
        <el-button type="primary" class="full" :loading="loading" native-type="submit">
          登录
        </el-button>
      </el-form>
    </el-card>
  </div>
</template>

<style scoped>
.login-page {
  width: 100%;
  max-width: var(--jd-content-max);
  margin: 0 auto;
  min-height: calc(100vh - 2.5rem);
  display: grid;
  grid-template-columns: minmax(0, 1fr) 380px;
  align-items: center;
  gap: 2.5rem;
}
.hero-brand {
  display: flex;
  align-items: center;
  gap: 0.9rem;
  margin-bottom: 1rem;
}
.hero-brand h1 {
  margin: 0;
  font-size: 1.55rem;
}
.en {
  margin: 0.15rem 0 0;
  color: var(--el-text-color-secondary);
  font-size: 0.85rem;
}
.lead {
  max-width: 36em;
  margin: 0 0 1.35rem;
  line-height: 1.7;
}
.features strong {
  color: var(--el-text-color-primary);
}
.features .muted {
  margin: 0.2rem 0 0;
  font-size: 0.88rem;
}
.footnote {
  margin: 1.4rem 0 0;
  font-size: 0.82rem;
}
.login-card h2 {
  margin: 0 0 0.25rem;
  font-size: 1.2rem;
}
.login-card .muted {
  margin: 0;
}
.full {
  width: 100%;
}
@media (max-width: 900px) {
  .login-page {
    grid-template-columns: 1fr;
    max-width: 480px;
    min-height: auto;
    padding-top: 1rem;
    gap: 1.5rem;
  }
}
</style>
