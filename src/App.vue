<script setup lang="ts" vapor>
/**
 * 应用外壳（极简黑白设计稿）：
 *   全局顶栏（返回 + Logo + 窗口控制）
 *   + 侧栏（按模块分组切换 + 底部账户区）
 *   + 内容舞台（页面切换直接替换，内容块逐项淡入）
 */
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onErrorCaptured,
  onMounted,
  ref,
  watch,
  type Component,
} from 'vue'
import { router } from './router'
import { useAppStore } from './stores/app'
import TopHeader from './components/TopHeader.vue'
import SideNav from './components/SideNav.vue'
import AlxModal from './components/AlxModal.vue'
import { toasts, toast } from './lib/toast'
import { copyText } from './lib/clipboard'
import { stageVeilOn } from './lib/stageVeil'
import { parseAnnounceBody } from './lib/announce'
import { call, isTauri } from './lib/bridge'
import { readExtras } from './views/SettingsModel'
import { resolveLocale, setActiveLocale } from './lib/i18n'
import { convertFileSrc } from '@tauri-apps/api/core'
import Home from './views/Home.vue'
import DeviceLoginModal from './components/DeviceLoginModal.vue'
import DialogHost from './components/DialogHost.vue'
import AlxIcon from './components/AlxIcon.vue'

/**
 * 首屏只静态引入首页；下载页体积最大（版本清单 / 版本卡片 / 悬浮操作），
 * 改成切到下载页时再拉，首包只留首页 + 共享 store 与外壳。
 */
const Download = defineAsyncComponent(() => import('./views/Download.vue'))

/**
 * 路由级拆分：首屏只要首页 + 下载页，其余重页面按需加载。
 * 这些页面（设置 / 更多 / 资源详情 / 版本详情 / 实例设置等）只在切过去时才需要，
 * 打进首包会让启动时多解析几百 KB 的脚本。
 */
const Settings = defineAsyncComponent(() => import('./views/Settings.vue'))
const More = defineAsyncComponent(() => import('./views/More.vue'))
const Select = defineAsyncComponent(() => import('./views/Select.vue'))
const TaskManager = defineAsyncComponent(() => import('./views/TaskManager.vue'))
const Instance = defineAsyncComponent(() => import('./views/Instance.vue'))
const ResourceDetail = defineAsyncComponent(() => import('./views/ResourceDetail.vue'))
const HelpDetail = defineAsyncComponent(() => import('./views/HelpDetail.vue'))
const VersionDetail = defineAsyncComponent(() => import('./views/VersionDetail.vue'))
const Accounts = defineAsyncComponent(() => import('./views/Accounts.vue'))
const BedrockInstance = defineAsyncComponent(() => import('./views/BedrockInstance.vue'))
const BedrockSelect = defineAsyncComponent(() => import('./views/BedrockSelect.vue'))
const BedrockSetup = defineAsyncComponent(() => import('./views/BedrockSetup.vue'))

const COMPONENTS: Record<string, Component> = {
  home: Home,
  download: Download,
  settings: Settings,
  more: More,
  select: Select,
  tasks: TaskManager,
  instance: Instance,
  resource: ResourceDetail,
  help: HelpDetail,
  version: VersionDetail,
  accounts: Accounts,
  bedrock: BedrockInstance,
  'bedrock-select': BedrockSelect,
  'bedrock-setup': BedrockSetup,
}

const store = useAppStore()
const route = computed(() => router.currentRoute.value)

/** 任务页 / 资源详情页 / 帮助文章页是全屏视图：隐藏左侧导航，只保留顶栏 + 页面内容。
 *  帮助文章页隐藏左栏是为了让正文占满宽度，读教程时不用挤在窄列里。 */
const isFullPage = computed(
  () => route.value.name === 'tasks' || route.value.name === 'resource' || route.value.name === 'help',
)

/** 舞台内容键：同键视为同一页（用于判定是否需要切换动画）。 */
function stageKey(r: (typeof route.value)): string {
  const name = String(r.name ?? 'home')
  // tab 不进 key：实例子页切换只换面板，不整层重挂（否则每次点子页都全页重载）
  if (name === 'instance') return `instance:${r.params.instanceId}`
  if (name === 'bedrock') return `bedrock:${r.params.instanceId}`
  if (name === 'resource') return `resource:${r.params.projectId}`
  if (name === 'help') return `help:${r.params.entryId}`
  if (name === 'version') return `version:${r.params.versionId}`
  if (name === 'download') return `download:${r.params.cat}`
  if (name === 'settings') return `settings:${r.params.sec}`
  if (name === 'more') return `more:${r.params.sec}`
  return name
}

/** 该层的组件参数快照（退场期间内容不随路由漂移）。 */
function stageProps(r: (typeof route.value)): Record<string, unknown> {
  const name = String(r.name ?? 'home')
  if (name === 'instance')
    return { instanceId: String(r.params.instanceId ?? ''), tab: String(r.params.tab ?? 'overall') }
  if (name === 'bedrock')
    return { instanceId: String(r.params.instanceId ?? ''), tab: String(r.params.tab ?? 'worlds') }
  if (name === 'resource')
    return {
      resourceKind: String(r.params.kind ?? 'mod'),
      projectId: String(r.params.projectId ?? ''),
      title: String(r.query.title ?? ''),
      gameVersion: String(r.query.version ?? ''),
      loader: String(r.query.loader ?? ''),
    }
  if (name === 'help') return { entryId: String(r.params.entryId ?? ''), title: String(r.query.title ?? '') }
  if (name === 'version') return { versionId: String(r.params.versionId ?? '') }
  if (name === 'download') return { cat: String(r.params.cat ?? 'original') }
  if (name === 'settings') return { sec: String(r.params.sec ?? 'global') }
  if (name === 'more') return { sec: String(r.params.sec ?? 'help') }
  return {}
}

/** 右下角回到顶部：所有页面共用同一个滚动容器（.page-view）。 */
const showBackTop = ref(false)
const topBtn = ref<HTMLButtonElement | null>(null)
/** 当前页面的滚动容器（滚动事件里记录，点击时直接复用）。 */
let pageScroller: HTMLElement | null = null
/** 回顶按钮的触发高度：要滚过较长距离才出现，避免普通页面误触发。 */
const BACK_TOP_THRESHOLD = 600

/** 滚动事件不冒泡，用捕获阶段统一监听各页面自己的 .page-view。 */
function onStageScroll(e: Event) {
  const el = e.target as HTMLElement | null
  if (!el || !el.classList.contains('page-view')) return
  pageScroller = el
  showBackTop.value = el.scrollTop > BACK_TOP_THRESHOLD
}

function backToTop() {
  pageScroller?.scrollTo({ top: 0, behavior: 'smooth' })
  const btn = topBtn.value
  if (!btn) return
  // 点击时放大再回落（重置动画以支持连续点击）
  btn.classList.remove('is-pop')
  void btn.offsetWidth
  btn.classList.add('is-pop')
}

/** 页面切换后始终从顶部开始（不再保留上一页的滚动位置）。 */
function resetStageScroll() {
  showBackTop.value = false
  void nextTick(() => {
    const page = document.querySelector<HTMLElement>('.alx-stage__layer:last-child .page-view')
    if (page) page.scrollTop = 0
  })
}

/**
 * 舞台内容直接由路由派生：路由变化必然触发重渲染，避免手动层状态滞留。
 * key 额外并入 stageNonce：递增后当前页组件瞬时重挂（页面级「刷新归位」，
 * 不经 location.reload，无白屏），数据重拉由触发方在后台并行进行。
 */
const stage = computed(() => ({
  key: `${stageKey(route.value)}#${store.stageNonce}`,
  comp: COMPONENTS[String(route.value.name ?? 'home')] ?? Home,
  props: stageProps(route.value),
}))

// 页面切换后回到顶部（等新页 DOM 渲染完成再滚动）。
watch(
  () => stage.value.key,
  () => resetStageScroll(),
  { flush: 'post' },
)

/**
 * 页面渲染错误兜底：捕获舞台组件的渲染 / 侦听器错误，
 * 显示错误卡片而不是让整个窗口白屏；切页时自动清除。
 */
const stageError = ref<{ key: string; message: string } | null>(null)

onErrorCaptured((err, _instance, info) => {
  console.error('[Aelux] 页面渲染出错：', info, err)
  stageError.value = { key: stage.value.key, message: String((err as Error)?.message ?? err) }
  return false
})

watch(
  () => stage.value.key,
  () => {
    stageError.value = null
  },
)

function recoverFromStageError() {
  stageError.value = null
  store.setView('home')
}

/**
 * Java 版 ↔ 基岩版切换时的换场幕：整窗盖一层薄幕 + 居中的平台名。
 *
 * 幕的显隐由 store.platformSwapping 驱动，不是「平台值变了再补动画」——
 * store.switchPlatform() 先把幕盖上来、等它完全遮住才换内容，所以用户
 * 永远看不到内容已换、动画还没到的中间态。
 */
const platformSwapLabel = computed(() =>
  store.platformSwapping ? (store.platformSwapping === 'bedrock' ? '基岩版' : 'Java 版') : '',
)

/** 是否正在用自定义背景图（决定是否切到琉璃玻璃外观）。 */const hasWallpaper = computed(() => {
  const extras = readExtras(store.settings)
  return extras.backgroundMode === 'custom' && !!extras.backgroundPath
})

/**
 * 自定义背景下的玻璃参数：透明度与模糊半径由外观设置里的两条滑条决定，
 * 这里直接把值注入成 CSS 变量（--glass-alpha / --glass-blur），
 * theme.css 里所有面板都用这两个变量算底色，改滑条即时生效、无需重渲染组件。
 */
const glassVars = computed(() => {
  const extras = readExtras(store.settings)
  const alpha = Math.min(1, Math.max(0, 1 - extras.glassTransparency / 100))
  return {
    '--glass-alpha': alpha.toFixed(3),
    '--glass-blur': `${extras.glassBlur}px`,
  } as Record<string, string>
})

/** 自定义背景：直接铺在应用根节点上（设置页选择图片后立即生效）。 */const appStyle = computed(() => {
  const extras = readExtras(store.settings)
  if (extras.backgroundMode !== 'custom' || !extras.backgroundPath) return {}
  const url = isTauri ? convertFileSrc(extras.backgroundPath) : extras.backgroundPath
  return {
    backgroundImage: `url("${url}")`,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
    ...glassVars.value,
  }
})

/**
 * 自定义背景图的放行：asset 协议只在运行期放行用户选过的文件，
 * 重启后作用域是空的，所以拿到路径（含历史设置）就补一次放行。
 */
const allowedBackgrounds = new Set<string>()
watch(
  () => readExtras(store.settings).backgroundPath,
  (path) => {
    if (!isTauri || !path || allowedBackgrounds.has(path)) return
    allowedBackgrounds.add(path)
    void call('allow_asset_path', { path }).catch(() => {
      allowedBackgrounds.delete(path)
    })
  },
  { immediate: true },
)

/** 桌面端拦截 WebView 默认右键菜单（返回 / 刷新 / 另存为 / 打印 / 检查）。 */
function onContextMenu(e: MouseEvent) {
  // 仅发布包禁用；dev 构建保留右键「检查」便于调试
  if (isTauri && import.meta.env.PROD) e.preventDefault()
}

/** 桌面端拦截浏览器快捷键（F5 / Ctrl+R / 打印 / devtools / 前进后退）。 */
function onShortcut(e: KeyboardEvent) {
  // 仅发布包拦截；dev 构建保留 F12 / Ctrl+Shift+I 等便于调试
  if (!isTauri || import.meta.env.DEV) return
  const key = e.key.toLowerCase()
  const ctrl = e.ctrlKey || e.metaKey
  const blocked =
    key === 'f5' ||
    key === 'f12' ||
    (ctrl && ['r', 'p', 's', 'u'].includes(key)) ||
    (ctrl && e.shiftKey && ['r', 'i', 'j', 'c'].includes(key)) ||
    (e.altKey && (key === 'arrowleft' || key === 'arrowright'))
  if (!blocked) return
  e.preventDefault()
  e.stopPropagation()
}

/** 按偏好应用界面语言（system 用系统区域匹配；未知语言回退简体中文）。 */
function applyLauncherLanguage(preference: string) {
  setActiveLocale(resolveLocale(preference))
}

onMounted(() => {
  // 刷新后不还原上次的滚动位置：页面回到顶部。
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual'
  // Tauri WebView 的默认右键菜单与快捷键在桌面端全部禁用（浏览器预览保留，便于调试）
  document.addEventListener('contextmenu', onContextMenu, { capture: true })
  document.addEventListener('keydown', onShortcut, { capture: true })
  document.addEventListener('scroll', onStageScroll, { capture: true, passive: true })
  resetStageScroll()
  // 界面语言：先按「跟随系统」铺一次，设置读完后再按用户偏好校正（切换即时，不重载）
  applyLauncherLanguage(readExtras(store.settings).launcherLanguage)
  const boot = store.init().then(() => {
    // 设置是异步读盘/读内核的，读完再应用一次真实偏好
    applyLauncherLanguage(readExtras(store.settings).launcherLanguage)
    // 支持正版提示：等公告先排完队，再按启动次数 + 随机决定这次弹不弹
    void maybeShowPiracyHint()
    // 启动时恢复窗口图标：预设图标只存名字，老配置里也可能还是文件路径
    const icon = readExtras(store.settings).iconPath
    if (isTauri && icon) {
      const isPath = /[\\/]/.test(icon)
      void (isPath
        ? call('set_window_icon', { path: icon })
        : call('set_window_icon_preset', { name: icon })
      ).catch(() => {})
    }
  })
  void openWindow(boot)
  // 浏览器预览提示只停留 3 秒：说明数据是模拟的即可，不常驻遮挡内容
  window.setTimeout(() => {
    showPreviewTip.value = false
  }, 3000)
})

/**
 * 开场：窗口创建时是隐藏的（tauri.conf 的 visible: false），
 * 这样从进程起来到首屏渲染完之间用户看不到任何东西，也就没有「白一下」。
 * 顺序是：等一帧真渲染 → 显示窗口 → 等设置读完（最多 2.4 秒）→ 撤掉启动遮幕。
 */
async function openWindow(boot: Promise<unknown>) {
  await nextTick()
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  )
  if (isTauri) {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      await getCurrentWindow().show()
    } catch {
      /* 浏览器预览 / 权限缺失：窗口本来就是可见的 */
    }
  }
  /* 首次启动要落盘并加载内嵌内核，比后面几次慢；过一会儿换句说明，别让人以为卡死 */
  window.setTimeout(() => {
    const sub = document.querySelector('#boot-splash .boot-sub')
    if (sub) sub.textContent = '首次启动正在准备内核'
  }, BOOT_SLOW_MS)
  await Promise.race([boot, new Promise<void>((resolve) => window.setTimeout(resolve, 2400))])
  dismissSplash()
}

/** 启动遮幕起码展示这么久：快启时也别让动画一闪而过（进度条一整轮 1.15s）。 */
const BOOT_MIN_MS = 1500
/** 超过这个点还在遮幕上，就换一句说明，别让用户对着「正在启动」干等。 */
const BOOT_SLOW_MS = 1100

/**
 * 撤掉 index.html 里的启动遮幕（淡出后移除，不再占位）。
 *
 * 两个约束：①不能比 BOOT_MIN_MS 短，否则冷启快的时候遮幕只闪一下，观感像闪屏；
 * ②慢启时把副标题换成「首次启动准备内核」，让那 1~2 秒的等待有个解释。
 */
function dismissSplash() {
  const splash = document.getElementById('boot-splash')
  document.documentElement.removeAttribute('data-boot')
  if (!splash) return
  const started = Number((window as unknown as { __aeluxBootAt?: number }).__aeluxBootAt ?? 0)
  const elapsed = started ? performance.now() - started : BOOT_MIN_MS
  const wait = Math.max(0, BOOT_MIN_MS - elapsed)
  window.setTimeout(() => {
    splash.classList.add('boot-out')
    window.setTimeout(() => splash.remove(), 340)
  }, wait)
}

// 语言偏好从任何入口改（设置页、未来命令面板…）都在这里统一生效
watch(
  () => readExtras(store.settings).launcherLanguage,
  (next, prev) => {
    if (!prev || next === prev) return
    applyLauncherLanguage(next)
  },
)

onBeforeUnmount(() => {
  document.removeEventListener('contextmenu', onContextMenu, { capture: true })
  document.removeEventListener('keydown', onShortcut, { capture: true })
  document.removeEventListener('scroll', onStageScroll, { capture: true })
})

const announcement = computed(() => store.pendingAnnouncements[0] ?? null)
/** 公告正文按「小标题 + 条目」渲染，不再整段文本。 */
const announceBlocks = computed(() => parseAnnounceBody(announcement.value?.body ?? ''))
/** 更新说明与公告同格式（同一份 release-notes），一起按条目渲染。 */
const updateNoteBlocks = computed(() => parseAnnounceBody(store.updateInfo?.entry.notes ?? ''))
const showPreviewTip = ref(true)

/* ---------------------- 支持正版提示（启动次数 + 随机） ----------------------
 * 不按固定次数弹，也不每次启动都弹：满 5 次才开始有资格，且两次之间至少隔 8 次，
 * 命中概率 35%，命中后才会真正弹一次。这样既提醒得到，又不烦人。 */
const piracyHintOpen = ref(false)
const PIRACY_COUNT_KEY = 'launcher-launch-count'
const PIRACY_SHOWN_KEY = 'piracy-hint-at'
const PIRACY_MIN_LAUNCHES = 5
const PIRACY_GAP = 8
const PIRACY_CHANCE = 0.35

async function readKv(key: string): Promise<string> {
  try {
    return (await call<string | null>('kv_get', { key })) ?? ''
  } catch {
    return ''
  }
}

async function writeKv(key: string, value: string) {
  try {
    await call('kv_set', { key, value })
  } catch {
    /* 记忆写不进去就退化成每次都可能弹，不影响其它功能 */
  }
}

async function maybeShowPiracyHint() {
  // 公告弹窗优先：同时有公告时先让公告走完，正版提示留到下次
  if (!isTauri) return
  const count = Number(await readKv(PIRACY_COUNT_KEY) || '0') + 1
  await writeKv(PIRACY_COUNT_KEY, String(count))
  // 已登录微软账户（正版会话）时不提示；退出登录后恢复随机提示
  if (store.session?.type === 'microsoft') return
  if (count < PIRACY_MIN_LAUNCHES) return
  const last = Number(await readKv(PIRACY_SHOWN_KEY) || '0')
  if (count - last < PIRACY_GAP) return
  if (Math.random() > PIRACY_CHANCE) return
  // 公告弹窗优先：同时有公告时先让公告走完，正版提示留到下次
  if (store.pendingAnnouncements.length > 0) return
  // 已有别的弹窗开着（如登录方式、账户添加）就等下一次启动，避免两层弹窗叠在一起
  if (document.querySelector('.alx-modal-mask, .alx-mask, .alx-modal') != null) return
  piracyHintOpen.value = true
}

// 登录微软账户后立刻收起正在显示的支持正版提示
watch(
  () => store.session?.type,
  (type) => {
    if (type === 'microsoft' && piracyHintOpen.value) piracyHintOpen.value = false
  },
)

/** 记下「这次已经提示过」，再关弹窗。 */
async function closePiracyHint() {
  piracyHintOpen.value = false
  await writeKv(PIRACY_SHOWN_KEY, await readKv(PIRACY_COUNT_KEY) || '0')
}

/** 支持正版：打开官方商店页（外链交给系统浏览器）。 */
async function openMinecraftStore() {
  await closePiracyHint()
  try {
    await call('open_external', {
      url: 'https://www.minecraft.net/zh-hans/store/minecraft-java-bedrock-edition-pc',
    })
  } catch (e) {
    toast.error(`打开商店页失败：${(e as Error).message}`)
  }
}

/** 更新弹窗副标题：包大小 · 发布日期 · 来源，缺哪个就不显示哪个。 */
const updateMeta = computed(() => {
  const e = store.updateInfo?.entry
  if (!e) return ''
  const parts: string[] = []
  if (e.size && e.size > 0) parts.push(`${(e.size / 1024 / 1024).toFixed(1)} MB`)
  if (e.pubDate) parts.push(e.pubDate.slice(0, 10))
  if (e.source) parts.push(`来源 ${e.source}`)
  return parts.join(' · ')
})

/** 复制崩溃日志到剪贴板。 */
async function copyCrashLog() {
  const c = store.crashInfo
  if (!c) return
  try {
    await copyText(c.content)
    toast.success('崩溃日志已复制到剪贴板')
  } catch {
    toast.error('复制失败，请在日志中手动选择文本复制')
  }
}

/** 打开崩溃日志所在文件夹。 */
async function openCrashFolder() {
  const c = store.crashInfo
  if (!c) return
  if (!c.path) {
    toast.warning('没有找到崩溃日志文件')
    return
  }
  const dir = c.path.replace(/[\\/][^\\/]+$/, '')
  try {
    await call('open_folder_in_explorer', { path: dir })
  } catch (e) {
    toast.error(`打开失败：${(e as Error).message}`)
  }
}

/** 复制通用错误弹窗里的完整错误信息。 */
async function copyErrorDialog() {
  const d = store.errorDialog
  if (!d) return
  try {
    await copyText(d.message)
    toast.success('错误信息已复制到剪贴板')
  } catch {
    toast.error('复制失败，请手动选择文本复制')
  }
}

/** 打开启动器日志目录（.aelux/logs）。 */
async function openLogsFolder() {
  try {
    const dataDir = await call<string>('get_data_dir')
    const dir = `${dataDir.replace(/[\\/]+$/, '')}/logs`
    await call('open_folder_in_explorer', { path: dir })
  } catch (e) {
    toast.error(`打开日志文件夹失败：${(e as Error).message}`)
  }
}
</script>

<template>
  <div
    class="aelux-app"
    :class="{ 'has-wallpaper': hasWallpaper, 'is-platform-swap': !!platformSwapLabel }"
    :style="appStyle"
  >
    <TopHeader />

    <div class="main-body">
      <SideNav v-if="!isFullPage" />

      <div class="content-area">
        <div class="alx-stage">
          <!-- 换页：不再做「旧页先淡出」的双层过渡（WebView 上会留残影，
              且淡出的那 120ms 里旧列表还挂着、卡片高亮还在，看着像没切成功）。
               现在是「幕先盖住 → 换内容 → 幕退」，时序由路由钩子控制。 -->
          <div :key="stage.key" class="alx-stage__layer">
            <!-- 渲染出错时展示错误卡片，避免整窗白屏无从恢复 -->
            <div v-if="stageError" class="stage-error-card">
              <AlxIcon name="alert-circle" :size="28" />
              <div class="resource-state-title">页面渲染出错</div>
              <div class="resource-state-desc">{{ stageError.message }}</div>
              <div class="stage-error-actions">
                <button type="button" class="btn-download btn-ghost" @click="stageError = null">
                  重试渲染
                </button>
                <button type="button" class="btn-download" @click="recoverFromStageError">
                  回到首页
                </button>
              </div>
            </div>
            <component :is="stage.comp" v-else v-bind="stage.props" />
          </div>
          <!-- 换页幕：盖住内容区（不含侧栏），切完再退 -->
          <div class="alx-stage-veil" :class="{ 'is-on': stageVeilOn }" aria-hidden="true" />
        </div>

        <!-- 回到顶部：所有页面通用，滚动较深后出现在右下角 -->
        <button
          ref="topBtn"
          v-show="showBackTop"
          type="button"
          class="scroll-top-btn"
          aria-label="回到顶部"
          title="回到顶部"
          @click="backToTop"
        >
          <AlxIcon name="arrow-up" :size="18" />
        </button>

        <!-- 初始化提醒：浮在内容区右下角 -->
        <div v-if="store.initError || store.browserMode" class="aelux-init-alerts">
          <div v-if="store.initError" class="aelux-alert" role="alert">
            <div class="aelux-alert__head">
              <span class="aelux-alert__title">部分平台能力不可用</span>
            </div>
            <div class="aelux-alert__desc">{{ store.initError }}</div>
            <button type="button" class="btn-download btn-ghost" @click="store.init()">重试</button>
          </div>
          <div v-if="store.browserMode && showPreviewTip" class="aelux-alert" role="alert">
            <div class="aelux-alert__head">
              <span class="aelux-alert__title">浏览器预览模式</span>
            </div>
            <div class="aelux-alert__desc">
              未检测到 Tauri 运行时，连接不到启动器内核：版本清单、账户与启动都会读取失败，只能查看界面布局与动效。
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 平台切换的换场幕：盖住整窗，中间写切换到的平台名 -->
    <Transition name="platform-swap-veil">
      <div v-if="platformSwapLabel" class="platform-swap-veil" aria-live="polite">
        <div class="platform-swap-tag">{{ platformSwapLabel }}</div>
      </div>
    </Transition>

    <AlxModal
      :open="!!announcement"
      :title="announcement?.title ?? ''"
      @close="announcement && store.markAnnouncementShown(announcement.id)"
    >
      <div v-if="announcement" class="announce-body">
        <template v-for="(b, i) in announceBlocks" :key="i">
          <h4 v-if="b.type === 'head'" class="announce-head">{{ b.text }}</h4>
          <ul v-else-if="b.type === 'list'" class="announce-list">
            <li v-for="(it, j) in b.items" :key="j">{{ it }}</li>
          </ul>
          <p v-else class="announce-p">{{ b.text }}</p>
        </template>
      </div>
      <template #actions>
        <button
          type="button"
          class="btn-download"
          @click="announcement && store.markAnnouncementShown(announcement.id)"
        >
          知道了
        </button>
      </template>
    </AlxModal>

    <!-- 支持正版提示（未登录微软账户时，启动次数 + 随机触发；文案精简） -->
    <AlxModal :open="piracyHintOpen" title="支持正版" @close="closePiracyHint()">
      <div class="announce-body">
        <p class="announce-p">正版账号可进正版验证服，皮肤和名字也能正常显示。</p>
        <p class="announce-p">觉得好用的话，欢迎支持一下正版。</p>
      </div>
      <template #actions>
        <button type="button" class="btn-sub" @click="closePiracyHint()">下次一定</button>
        <button type="button" class="btn-download" @click="openMinecraftStore()">支持正版</button>
      </template>
    </AlxModal>

    <!-- 游戏崩溃弹窗（内核上报非 0 退出码时自动弹出） -->
    <AlxModal :open="!!store.crashInfo" title="游戏崩溃了" @close="store.dismissCrash()">
      <div v-if="store.crashInfo" class="crash-modal">
        <div class="crash-meta">
          <span class="tag">{{ store.crashInfo.instanceName }}</span>
          <span class="tag">退出码 {{ store.crashInfo.exitCode }}</span>
          <span class="tag">
            {{
              store.crashInfo.path.includes('crash-reports')
                ? '崩溃报告'
                : store.crashInfo.fromGame
                  ? '游戏日志'
                  : '启动器日志'
            }}
          </span>
        </div>
        <div class="crash-desc">
          游戏没有正常退出。下面是日志的末尾片段，完整内容可在崩溃日志文件夹中查看。
        </div>
        <pre class="crash-log">{{ store.crashInfo.content }}</pre>
      </div>
      <template #actions>
        <button type="button" class="btn-download btn-ghost" @click="store.dismissCrash()">
          取消
        </button>
        <button type="button" class="btn-download btn-ghost" @click="openCrashFolder">
          打开崩溃日志文件夹
        </button>
        <button type="button" class="btn-download" @click="copyCrashLog">复制崩溃日志</button>
      </template>
    </AlxModal>

    <!-- 通用错误详情弹窗：启动失败 / 更新失败等展示完整错误，支持复制与打开日志目录 -->
    <AlxModal
      :open="!!store.errorDialog"
      :title="store.errorDialog?.title ?? '出错了'"
      @close="store.dismissErrorDialog()"
    >
      <div v-if="store.errorDialog" class="crash-modal">
        <div class="crash-desc">
          完整错误信息如下，可复制后反馈；也可以打开日志文件夹查看详细日志。
        </div>
        <pre class="crash-log">{{ store.errorDialog.message }}</pre>
      </div>
      <template #actions>
        <button type="button" class="btn-download btn-ghost" @click="store.dismissErrorDialog()">
          关闭
        </button>
        <button type="button" class="btn-download btn-ghost" @click="openLogsFolder">
          打开日志文件夹
        </button>
        <button type="button" class="btn-download" @click="copyErrorDialog">复制错误</button>
      </template>
    </AlxModal>

    <!-- 下载失败弹窗（下载出错或长时间卡死时自动弹出） -->
    <AlxModal
      :open="!!store.installFailure"
      :title="store.installFailure?.title ?? '下载失败'"
      @close="store.dismissInstallFailure()"
    >
      <p>{{ store.installFailure?.message }}</p>
      <template #actions>
        <button type="button" class="btn-download btn-ghost" @click="store.dismissInstallFailure()">
          关闭
        </button>
        <button
          type="button"
          class="btn-download"
          @click="
            store.dismissInstallFailure();
            store.setView('download')
          "
        >
          返回下载页重试
        </button>
      </template>
    </AlxModal>

    <!-- 发现新版本弹窗：已静默下载完成 → 更新（立即重启）/ 取消（下次启动再提示） -->
    <AlxModal
      :open="store.updatePrompt"
      :title="store.updateState === 'staged' ? '新版本已就绪' : '发现新版本'"
      @close="store.dismissUpdatePrompt()"
    >
      <div class="update-modal">
        <div class="update-ver-row">
          <span class="update-ver-tag">{{ store.updateInfo?.currentVersion }}</span>
          <span class="update-ver-arrow">→</span>
          <span class="update-ver-tag update-ver-tag--new">
            {{ store.updateInfo?.entry.version ?? store.stagedVersion }}
          </span>
          <span v-if="updateMeta" class="update-ver-meta">{{ updateMeta }}</span>
        </div>
        <div v-if="store.updateInfo?.entry.notes" class="update-notes">
          <template v-for="(b, i) in updateNoteBlocks" :key="i">
            <h4 v-if="b.type === 'head'" class="announce-head">{{ b.text }}</h4>
            <ul v-else-if="b.type === 'list'" class="announce-list">
              <li v-for="(it, j) in b.items" :key="j">{{ it }}</li>
            </ul>
            <p v-else class="announce-p">{{ b.text }}</p>
          </template>
        </div>
        <div v-else class="update-notes update-notes--empty">这个版本没有写更新说明。</div>
        <div class="update-hint">
          {{
            store.updateState === 'staged'
              ? '新版本已在后台下载完成，点击「更新」立即重启生效；取消则下次启动再提示。'
              : '点击「更新」立即下载并重启到新版本；取消则下次启动再提示。'
          }}
        </div>
      </div>
      <template #actions>
        <button
          type="button"
          class="btn-sub"
          :disabled="store.updateState === 'downloading'"
          @click="store.dismissUpdatePrompt()"
        >
          取消
        </button>
        <button
          type="button"
          class="btn-download"
          :disabled="store.updateState === 'downloading'"
          @click="store.updatePromptPrimaryAction()"
        >
          {{ store.updateState === 'downloading' ? '更新中…' : '更新' }}
        </button>
      </template>
    </AlxModal>

    <!-- 微软设备码登录弹窗（全局：启动页 / 账户管理页侧栏均可触发） -->
    <DeviceLoginModal />

    <!-- 全局输入 / 确认对话框（替代原生 prompt / confirm） -->
    <DialogHost />

    <!-- 全局 toast -->
    <div class="aelux-toasts">
      <TransitionGroup name="aelux-toast">
        <div
          v-for="t in toasts.items"
          :key="t.id"
          :class="['aelux-toast', `aelux-toast--${t.kind}`]"
          @click="toast.dismiss(t.id)"
        >
          {{ t.text }}
        </div>
      </TransitionGroup>
    </div>
  </div>
</template>
