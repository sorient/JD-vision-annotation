<script setup>
import appIcon from '../assets/app-icon.svg'
import junduoLogo from '../assets/brands/junduo.svg'

const version = '0.1.0'
const build = 'local'
const releaseDate = '2026-12'

const modules = [
  { name: '项目管理', nameEn: 'Projects' },
  { name: '图像标注', nameEn: 'Annotate' },
  { name: '审核流转', nameEn: 'Review' },
  { name: '数据集精选', nameEn: 'Datasets' },
  { name: 'YOLO 训练', nameEn: 'Train' },
]

const roles = [
  {
    name: '系统管理员',
    nameEn: 'Admin',
    desc: '账号、项目、标签、数据集、审核与训练调度',
  },
  {
    name: '标注员',
    nameEn: 'Annotator',
    desc: '标注、自动保存、提交与撤回',
  },
  {
    name: '只读用户',
    nameEn: 'Viewer',
    desc: '查看数据，不可标注或审核',
  },
]
</script>

<template>
  <div class="page about-page">
    <h1 class="page-title">关于</h1>
    <p class="page-sub">About · Software Information</p>

    <div class="about-layout">
      <section class="hero">
        <img class="hero-mark" :src="appIcon" alt="" width="48" height="48" />
        <div class="hero-copy">
          <h2>视觉数据标注平台</h2>
          <p class="en">JD Vision Annotation</p>
          <div class="hero-meta">
            <span>V{{ version }}</span>
            <span>Build {{ build }}</span>
            <span>{{ releaseDate }}</span>
            <span>内网自托管</span>
          </div>
        </div>
        <div class="hero-vendor">
          <img :src="junduoLogo" alt="" class="vendor-logo" />
          <div>
            <strong>骏铎智造</strong>
            <span>Junduo · Internal License</span>
          </div>
        </div>
      </section>

      <p class="desc">
        面向小团队完成视觉数据集标注：分类、检测框、多边形与画笔掩码，支持审核与数据集精选，并可
        SSH 调度 YOLO 训练。
      </p>

      <div class="grid-2">
        <section class="block">
          <header class="block-head">
            <strong>版本信息</strong>
            <span>Version</span>
          </header>
          <dl class="kv">
            <div>
              <dt>完整名称</dt>
              <dd>骏铎智造 · 视觉数据标注平台</dd>
            </div>
            <div>
              <dt>软件版本</dt>
              <dd class="mono">V{{ version }} · {{ build }}</dd>
            </div>
            <div>
              <dt>发布日期</dt>
              <dd class="mono">{{ releaseDate }}</dd>
            </div>
            <div>
              <dt>授权说明</dt>
              <dd>内部授权版本</dd>
            </div>
          </dl>
        </section>

        <section class="block">
          <header class="block-head">
            <strong>技术形态</strong>
            <span>Stack</span>
          </header>
          <dl class="kv">
            <div>
              <dt>前端</dt>
              <dd>Vue 3 · Element Plus · Konva</dd>
            </div>
            <div>
              <dt>后端</dt>
              <dd>Express · Prisma</dd>
            </div>
            <div>
              <dt>数据</dt>
              <dd>MariaDB · 本地上传卷</dd>
            </div>
            <div>
              <dt>部署</dt>
              <dd>Docker Compose / 内网自托管</dd>
            </div>
          </dl>
        </section>
      </div>

      <section class="block">
        <header class="block-head">
          <strong>功能模块</strong>
          <span>Modules</span>
        </header>
        <div class="modules">
          <article v-for="m in modules" :key="m.name" class="module">
            <strong>{{ m.name }}</strong>
            <span>{{ m.nameEn }}</span>
          </article>
        </div>
      </section>

      <div class="grid-2 bottom">
        <section class="block">
          <header class="block-head">
            <strong>角色能力</strong>
            <span>Roles</span>
          </header>
          <div class="roles">
            <article v-for="r in roles" :key="r.name" class="role">
              <strong>{{ r.name }}</strong>
              <span>{{ r.nameEn }}</span>
              <p>{{ r.desc }}</p>
            </article>
          </div>
        </section>

        <section class="block">
          <header class="block-head">
            <strong>文档</strong>
            <span>Docs</span>
          </header>
          <ul class="docs">
            <li>
              <strong>《软件设计说明》</strong>
              <span>架构、API、数据模型</span>
            </li>
            <li>
              <strong>《软件操作 SOP》</strong>
              <span>安装、操作与排障</span>
            </li>
          </ul>
          <p class="legal-short">仓库 <code>docs/</code> 为长期维护真相源。</p>
          <p class="copyright">© 骏铎智造 · 内部授权使用</p>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.about-page {
  max-width: 1400px;
  padding-bottom: 28px;
}

.page-title {
  margin: 0;
  color: var(--text-h);
  font-size: 1.45rem;
  font-weight: 650;
}

.page-sub {
  margin: 0.35rem 0 0;
  color: var(--text-muted);
  font-size: 0.82rem;
  letter-spacing: 0.04em;
}

.about-layout {
  margin-top: 1.1rem;
  display: flex;
  flex-direction: column;
  gap: 22px;
}

.hero {
  display: grid;
  grid-template-columns: auto 1fr auto;
  gap: 14px 18px;
  align-items: center;
  padding: 14px 4px 18px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 45%, transparent);
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--accent) 12%, transparent),
    transparent 55%
  );
}

.hero-mark {
  width: 48px;
  height: 48px;
  border-radius: 8px;
  display: block;
  flex-shrink: 0;
  object-fit: contain;
}

.hero-copy h2 {
  margin: 0;
  color: var(--text-h);
  font-size: 1.35rem;
  letter-spacing: 0.03em;
}

.hero-copy .en {
  margin: 4px 0 0;
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 0.8rem;
  letter-spacing: 0.04em;
}

.hero-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  margin-top: 10px;
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 0.74rem;
}

.hero-vendor {
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: 280px;
}

.vendor-logo {
  height: 36px;
  max-width: 110px;
  object-fit: contain;
  background: rgba(200, 210, 220, 0.78);
  border-radius: 4px;
  padding: 4px 6px;
}

.hero-vendor strong {
  display: block;
  color: var(--text-h);
  font-size: 0.86rem;
}

.hero-vendor span {
  display: block;
  margin-top: 3px;
  color: var(--text-muted);
  font-size: 0.7rem;
  font-family: var(--font-mono);
  line-height: 1.35;
}

.desc {
  margin: 0;
  line-height: 1.7;
  color: var(--text);
  font-size: 0.92rem;
}

.grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 18px 28px;
}

.block-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 40%, transparent);
}

.block-head strong {
  color: var(--text-h);
  font-size: 0.95rem;
  letter-spacing: 0.03em;
}

.block-head span {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 0.7rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.kv {
  margin: 0;
  display: grid;
  gap: 10px;
}

.kv > div {
  display: grid;
  grid-template-columns: 80px 1fr;
  gap: 10px;
  font-size: 0.86rem;
}

.kv dt {
  color: var(--text-muted);
}

.kv dd {
  margin: 0;
  color: var(--text-h);
}

.mono {
  font-family: var(--font-mono);
  font-size: 0.84rem;
}

.modules {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
}

.module {
  padding: 14px 12px;
  border-radius: 6px;
  background: var(--hover-wash);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.module strong {
  color: var(--text-h);
  font-size: 0.9rem;
}

.module span {
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 0.7rem;
  letter-spacing: 0.04em;
}

.roles {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.role {
  padding: 12px 12px;
  border-radius: 6px;
  background: var(--hover-wash);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.role strong {
  color: var(--text-h);
  font-size: 0.9rem;
}

.role span {
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 0.7rem;
  letter-spacing: 0.04em;
}

.role p {
  margin: 4px 0 0;
  color: var(--text-muted);
  font-size: 0.82rem;
  line-height: 1.5;
}

.docs {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.docs li {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 12px;
  border-radius: 6px;
  background: var(--hover-wash);
}

.docs strong {
  color: var(--text-h);
  font-size: 0.9rem;
}

.docs span {
  color: var(--text-muted);
  font-size: 0.8rem;
}

.legal-short {
  margin: 14px 0 0;
  color: var(--text-muted);
  font-size: 0.82rem;
  line-height: 1.6;
}

.legal-short code {
  font-family: var(--font-mono);
  font-size: 0.8rem;
  color: var(--accent-strong);
}

.copyright {
  margin: 10px 0 0;
  color: var(--text-h);
  font-size: 0.84rem;
}

@media (max-width: 900px) {
  .modules {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 760px) {
  .hero {
    grid-template-columns: auto 1fr;
  }

  .hero-vendor {
    grid-column: 1 / -1;
    max-width: none;
  }

  .grid-2,
  .modules {
    grid-template-columns: 1fr;
  }
}
</style>
