/**
 * SPA 路由（vue-router，hash 模式兼容 Tauri 协议）。
 *
 * 页面层级模型（对应极简黑白设计稿）：
 *   启动页 /home —— 左栏显示「基础」组
 *   模块页 /download/:cat、/settings/:sec、/more/:sec —— 左栏切换为模块分组
 *   详情页 /tasks、/select、/instance/:id/:tab、/resource/:kind/:id、/help/:id
 *     —— 顶栏出现返回按钮，侧栏保持来源模块分组
 */
import { createRouter, createWebHashHistory } from 'vue-router'
import { nextTick } from 'vue'
import Home from '../views/Home.vue'

/**
 * 首页静态引入（启动即渲染），其余页面一律动态 import：
 * 切页时才拉对应 chunk，首包只剩「首页 + 共享 store / 组件」。
 */
const Download = () => import('../views/Download.vue')
const Settings = () => import('../views/Settings.vue')
const More = () => import('../views/More.vue')
const Select = () => import('../views/Select.vue')
const TaskManager = () => import('../views/TaskManager.vue')
const Instance = () => import('../views/Instance.vue')
const ResourceDetail = () => import('../views/ResourceDetail.vue')
const HelpDetail = () => import('../views/HelpDetail.vue')
const VersionDetail = () => import('../views/VersionDetail.vue')
const Accounts = () => import('../views/Accounts.vue')
const BedrockInstance = () => import('../views/BedrockInstance.vue')
const BedrockSelect = () => import('../views/BedrockSelect.vue')
const BedrockSetup = () => import('../views/BedrockSetup.vue')

import { STAGE_VEIL_HOLD_MS, STAGE_VEIL_IN_MS, stageVeilOn } from '../lib/stageVeil'

const LAST_ROUTE_KEY = 'aelux:last-route'

/**
 * 只有「刷新 / 崩溃重载」才恢复上次页面；全新启动一律回首页。
 * 进程重启时 navigation.type 为 navigate，reload 时为 reload。
 */
function isReloadNavigation() {
  try {
    const [entry] = performance.getEntriesByType('navigation')
    return (entry as PerformanceNavigationTiming | undefined)?.type === 'reload'
  } catch {
    return false
  }
}

/**
 * 应用重载会丢掉 hash，路由兜底会落到首页。
 * 这里把上一次的详情/模块页写回 hash，保证下载中、下载完成或意外重载后仍停留在原页面。
 * 用 localStorage：WebView 进程重启后 sessionStorage 会被清空，localStorage 才能跨进程保留。
 */
function restoreLastRoute() {
  try {
    if (!isReloadNavigation()) return
    const saved = localStorage.getItem(LAST_ROUTE_KEY)
    if (!saved || location.hash) return
    const path = saved.split(/[?#]/)[0]
    const allowed =
      path === '/tasks' ||
      path === '/select' ||
      path === '/accounts' ||
      path.startsWith('/version/') ||
      path.startsWith('/download') ||
      path.startsWith('/instance/') ||
      path.startsWith('/settings') ||
      path.startsWith('/more/') ||
      path.startsWith('/resource/') ||
      path.startsWith('/help/') ||
      path === '/bedrock-select' ||
      path === '/bedrock-setup'
    if (allowed) history.replaceState(null, '', `#${saved}`)
  } catch {
    /* localStorage 不可用时忽略 */
  }
}

restoreLastRoute()

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/home' },
    { path: '/home', name: 'home', component: Home, meta: { module: 'home' } },
    { path: '/download', redirect: '/download/original' },
    { path: '/download/:cat', name: 'download', component: Download, meta: { module: 'download' } },
    { path: '/settings', redirect: '/settings/global' },
    { path: '/settings/:sec', name: 'settings', component: Settings, meta: { module: 'settings' } },
    { path: '/more', redirect: '/more/help' },
    { path: '/more/:sec', name: 'more', component: More, meta: { module: 'more' } },
    // 详情页（顶栏返回态）
    { path: '/select', name: 'select', component: Select, meta: { sub: 'select' } },
    { path: '/tasks', name: 'tasks', component: TaskManager, meta: { sub: 'tasks' } },
    {
      path: '/instance/:instanceId/:tab?',
      name: 'instance',
      component: Instance,
      meta: { sub: 'instance' },
    },
    {
      path: '/resource/:kind/:projectId',
      name: 'resource',
      component: ResourceDetail,
      meta: { sub: 'resource' },
    },
    { path: '/help/:entryId', name: 'help', component: HelpDetail, meta: { sub: 'help' } },
    { path: '/version/:versionId', name: 'version', component: VersionDetail, meta: { sub: 'version' } },
    { path: '/accounts', name: 'accounts', component: Accounts, meta: { sub: 'accounts' } },
    // 基岩版实例选择 / 版本设置：与 Java 版同一套页面级版式（不再是弹窗）
    { path: '/bedrock-select', name: 'bedrock-select', component: BedrockSelect, meta: { sub: 'bedrockSelect' } },
    { path: '/bedrock-setup', name: 'bedrock-setup', component: BedrockSetup, meta: { sub: 'bedrockSetup' } },
    // 基岩版实例内容页：世界 / 资源包 / 行为包 / 模组
    {
      path: '/bedrock/:instanceId/:tab?',
      name: 'bedrock',
      component: BedrockInstance,
      meta: { sub: 'bedrock' },
    },
    { path: '/:pathMatch(.*)*', redirect: '/home' },
  ],
})

router.beforeEach(async (to, from) => {
  // 同一页面内换分类（/download/mods → /download/original、设置分节）不遮，
  // 那是页内导航，遮一下反而显得笨重；跨页（尤其列表 ↔ 详情）才盖幕。
  const sameView =
    to.name === from.name &&
    (to.name !== 'resource' || to.params.projectId === from.params.projectId)
  if (!from.name || sameView) return true
  stageVeilOn.value = true
  // 先等幕完全盖上，再让 vue-router 真正切换内容：顺序不能反
  await new Promise((r) => setTimeout(r, STAGE_VEIL_IN_MS))
  return true
})

router.afterEach(async (to) => {
  try {
    localStorage.setItem(LAST_ROUTE_KEY, to.fullPath)
  } catch {
    /* localStorage 不可用时忽略 */
  }
  if (!stageVeilOn.value) return
  // 内容已经换好，等新页真正画到屏幕上再退幕。
  // 只等固定时长不够：详情页是动态 import 的 chunk，首次进入时
  // 「组件已挂载」和「第一帧已绘制」之间还差一两个 rAF，
  // 幕要是先退，露出来的就是旧列表 + 新页空白，看着像没切成功。
  await nextTick()
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  })
  // 再停一帧：避免幕刚盖上就撤，看着像闪了一下
  await new Promise((r) => setTimeout(r, STAGE_VEIL_HOLD_MS))
  stageVeilOn.value = false
})
