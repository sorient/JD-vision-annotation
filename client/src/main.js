import { createApp } from 'vue'
import VueKonva from 'vue-konva'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import * as ElementPlusIconsVue from '@element-plus/icons-vue'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import App from './App.vue'
import router from './router'
import './style.css'

/** 全站暗色（与原视觉一致） */
document.documentElement.classList.add('dark')

/** 全站禁用浏览器右键菜单 */
document.addEventListener('contextmenu', (e) => e.preventDefault())

const app = createApp(App)
for (const [key, component] of Object.entries(ElementPlusIconsVue)) {
  app.component(key, component)
}
app.use(router).use(VueKonva).use(ElementPlus, { locale: zhCn, size: 'default' })
app.mount('#app')
