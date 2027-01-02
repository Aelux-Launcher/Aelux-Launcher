/**
 * 全局状态（Pinia）：Aelux 启动器的「组合根」。
 *
 * 数据与重活全部在 Rust 内核（aelux-core），前端通过 commands 调用；
 * store 负责：页面层级（主页面 / 副页面 / 页面栈）、数据缓存、
 * 用户操作到命令调用的翻译。
 */
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { router } from '../router'
import { call, kvGet, isTauri } from '../lib/bridge'
import { openDialog, saveDialog } from '../lib/dialogs'
import type { Account, BedrockDownload, BedrockMount, BedrockPackage, BedrockVersion, DeviceCodeSession, UpdateCheckResult } from '../lib/bindings'
import type { UpdateChannel } from '../views/SettingsModel'
import { extrasPatch, readExtras, UPDATE_NODE_BASES } from '../views/SettingsModel'
import { fetchOnlineSkinUrl } from '../lib/skins'
import { toast } from '../lib/toast'
import { promptDialog } from '../lib/dialog'
import { readUiCache, writeUiCache } from '../lib/uiCache'
import {
  DEFAULT_INSTANCE_UI,
  loadInstanceUiMap,
  saveInstanceUiMap,
  type InstanceUi,
} from '../lib/instanceUi'
import type {
  Announcement,
  AppModuleKey,
  AuthServer,
  CoreEvent,
  DeviceFlowState,
  DownloadManagerState,
  DownloadTaskState,
  ClearFolderResult,
  FolderScan,
  GameInstance,
  InstallResult,
  InstanceTab,
  BedrockContentItem,
  BedrockContentKind,
  JavaInstallResult,
  LaunchOutcome,
  LaunchResult,
  LocalContentItem,
  ModUpdate,
  ModpackImportResult,
  ResourceDetailData,
  EasyTierStatus,
  ResourceKind,
  ResourceProject,
  ResourceQuery,
  ResourceVersion,
  RunningGame,
  ScannedVersion,
  Session,
  Settings,
  StoredAccount,
  StoredFolder,
  SubPage,
  VersionEntry,
} from '../lib/types'
import {
  buildResourceDetailUrl,
  buildResourceProjectsUrl,
  buildResourceSearchUrl,
  buildResourceTeamMembersUrl,
  buildResourceVersionsUrl,
  RESOURCE_CATEGORIES,
  RESOURCE_PAGE_SIZE,
} from '../lib/modrinth'
import {
  isCurseForgeProjectId,
  loadCurseForgeDetail,
  searchCurseForge,
} from '../lib/curseforge'

/** 页面栈记录：进入详情页之前待返回的位置。 */
export interface PageStackEntry {
  /** 返回时恢复显示的模块 */
  view: AppModuleKey
  sub?: string
  /** 进入前的完整路由路径（用于从二级页进入任务页后原路返回）。 */
  path?: string
}

/** 测试期版本基线（三处版本号统一维护：package.json / tauri.conf.json / 内核 Cargo.toml）。 */
const APP_VERSION_FALLBACK = '0.1.0-beta.1'

/** 展示「前置资源」时忽略的两个基础前置（Fabric API / Quilt API）。 */
const IGNORED_DEPENDENCIES = new Set(['P7dR8mSH', 'qvIfYCYJ'])

const DEFAULT_SETTINGS: Settings = {
  memoryMb: 2048,
  javaPath: '',
  instancesDir: '',
  closeOnExit: false,
  autoUpdate: true,
  showConsole: true,
  aiFixMod: false,
}

/** 联机房间（本地记录：真实联机靠房间码对网，条目只是方便复用）。 */
export interface MultiplayerRoom {
  id: string
  /** 房间名 */
  name: string
  /** 房间码：虚拟网络名与密钥都由它派生，双方填同一个码就进同一个网 */
  code: string
  /** 是否为当前用户创建（只会有一个） */
  mine: boolean
  /** 创建时间（Unix 毫秒） */
  createdAt: number
}

/** 游戏非正常退出时展示的崩溃信息。 */
export interface CrashInfo {
  instanceId: string
  instanceName: string
  exitCode: number
  /** 报告文件路径（空 = 未找到） */
  path: string
  /** 末尾日志片段 */
  content: string
  /** 是否来自游戏 crash-reports */
  fromGame: boolean
}

export const useAppStore = defineStore('app', () => {
  /* 当前路由（模块级 router 单例，避免 store 内 useRoute 的 setup 约束） */
  const route = computed(() => router.currentRoute.value)

  /* ------------------------------- 页面层级 ------------------------------- */
  const view = computed<AppModuleKey>(() => (route.value.meta.module as AppModuleKey | undefined) ?? 'home')

  /**
   * 侧栏应显示的模块分组：
   *   详情页保持来源模块（页面栈记录），其余跟随当前路由。
   */
  const sideModule = computed<AppModuleKey>(() => {
    if (route.value.meta.sub) return pageStack.value[0]?.view ?? 'home'
    return view.value
  })

  /** 顶栏返回按钮可见性：非启动页模块或处于详情页。 */
  const showBack = computed(() => sideModule.value !== 'home' || subPage.value !== null)

  const subPage = computed<SubPage | null>(() => {
    const meta = route.value.meta
    if (meta.sub === 'select') return { kind: 'select' }
    if (meta.sub === 'tasks') return { kind: 'tasks' }
    if (meta.sub === 'instance')
      return {
        kind: 'instance',
        instanceId: String(route.value.params.instanceId ?? ''),
        tab: String(route.value.params.tab ?? 'overall') as InstanceTab,
      }
    if (meta.sub === 'bedrock')
      return {
        kind: 'bedrock',
        instanceId: String(route.value.params.instanceId ?? ''),
        tab: String(route.value.params.tab ?? 'worlds') as BedrockContentKind,
      }
    if (meta.sub === 'bedrockSelect') return { kind: 'bedrockSelect' }
    if (meta.sub === 'bedrockSetup') return { kind: 'bedrockSetup' }
    if (meta.sub === 'resource')
      return {
        kind: 'resource',
        resourceKind: String(route.value.params.kind ?? 'mod') as ResourceKind,
        projectId: String(route.value.params.projectId ?? ''),
        title: String(route.value.query.title ?? ''),
        gameVersion: String(route.value.query.version ?? '') || undefined,
        loader: String(route.value.query.loader ?? '') || undefined,
      }
    if (meta.sub === 'help')
      return {
        kind: 'help',
        entryId: String(route.value.params.entryId ?? ''),
        title: String(route.value.query.title ?? ''),
      }
    if (meta.sub === 'version')
      return { kind: 'version', versionId: String(route.value.params.versionId ?? '') }
    if (meta.sub === 'accounts') return { kind: 'accounts' }
    return null
  })

  /** 各模块当前选中的分类（切走再切回时保持）。 */
  const navState = ref<Record<AppModuleKey, string>>({
    home: 'default',
    download: 'original',
    settings: 'global',
    more: 'help',
  })
  const PAGE_STACK_KEY = 'aelux:page-stack'

  /** 读取重载/重启前保存的页面栈（失败时按空栈处理）。 */
  function readPageStack(): PageStackEntry[] {
    try {
      const raw = localStorage.getItem(PAGE_STACK_KEY)
      if (!raw) return []
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? (parsed as PageStackEntry[]) : []
    } catch {
      return []
    }
  }

  function persistPageStack() {
    try {
      localStorage.setItem(PAGE_STACK_KEY, JSON.stringify(pageStack.value))
    } catch {
      /* localStorage 不可用时忽略 */
    }
  }

  const pageStack = ref<PageStackEntry[]>(readPageStack())
  /** 页面内部层级返回（如日志详情 → 日志列表）；返回 true 表示已拦截。 */
  const innerBack = ref<null | (() => boolean)>(null)

  /**
   * 舞台重挂计数：App.vue 把它并进舞台 :key，递增即让当前页组件瞬时重挂。
   * 用于「页面 + 数据同时刷新」——页面重置卡顿/错位的界面状态（归位），
   * 但不经过 location.reload（整窗重启、白屏、慢），数据重拉在后台并行。
   */
  const stageNonce = ref(0)
  function remountStage() {
    stageNonce.value += 1
  }

  /** 切换一级模块（路由 redirect 会落到该模块的默认分类）。 */
  function setView(v: AppModuleKey) {
    pageStack.value = []
    persistPageStack()
    void router.push(`/${v}`)
  }

  /** 路由跳转包装（供组件使用，保持单一入口）。 */
  function routerPush(to: string) {
    return router.push(to)
  }

  /** 主页面左栏子项切换：只换内容，不动页面栈。 */
  function setNav(v: AppModuleKey, sub: string) {
    navState.value = { ...navState.value, [v]: sub }
  }

  /** 进入副页面：把来处压栈，标题栏切成返回态。 */
  function openSubPage(p: SubPage) {
    const current: PageStackEntry = {
      view: view.value,
      sub: navState.value[view.value],
      path: route.value.fullPath,
    }
    const exists = pageStack.value.some((e) => e.view === current.view)
    if (exists) {
      const idx = pageStack.value.findIndex((e) => e.view === current.view)
      pageStack.value = pageStack.value.slice(idx + 1)
    } else {
      pageStack.value = [current, ...pageStack.value]
    }
    persistPageStack()
    void router.push(subPath(p))
  }

  /** 标题栏下载指示器：打开下载进度页（已在任务页则忽略）。 */
  function openTasksPage() {
    if (route.value.name === 'tasks') return
    openSubPage({ kind: 'tasks' })
  }

  /** 退出详情页，回到所在模块（保留分类选择）。 */
  function closeSubPage() {
    void router.push(`/${view.value}`)
  }

  /**
   * 返回（顶栏 ← 按钮）：
   *   页面内部层级 → 先交给页面自己回退；详情页 → 逐级回退页面栈；
   *   模块态 → 回启动页；启动页 → 无操作。
   */
  function pageBack() {
    if (innerBack.value && innerBack.value()) return
    const [top, ...rest] = pageStack.value
    if (!top) {
      pageStack.value = []
      persistPageStack()
      void router.push('/home')
      return
    }
    pageStack.value = rest
    persistPageStack()
    if (top.sub) navState.value = { ...navState.value, [top.view]: top.sub }
    // 有完整路径（如版本详情）时原路返回，避免二级页回退落到模块首页。
    if (top.path) {
      void router.push(top.path)
      return
    }
    // 模块页恢复到进入前的分类；无记录则落到默认分类（redirect）
    void router.push(top.view === 'home' || !top.sub ? `/${top.view}` : `/${top.view}/${top.sub}`)
  }

  /** 注册页面内部返回处理器（如日志详情）；传 null 解除。 */
  function setInnerBack(fn: (() => boolean) | null) {
    innerBack.value = fn
  }

  /** 版本设置页左栏子项切换（同一副页面内换内容）。 */
  function setInstanceTab(tab: InstanceTab) {
    if (route.value.meta.sub === 'instance') {
      void router.replace(`/instance/${route.value.params.instanceId}/${tab}`)
    }
  }

  /** 版本设置页某个面板的刷新（不跳转，只让面板重新加载数据）。 */
  function reloadInstanceTab(tab: string) {
    instanceReloads.value = {
      ...instanceReloads.value,
      [tab]: (instanceReloads.value[tab] ?? 0) + 1,
    }
  }

  /* ------------------------------- 全局数据 ------------------------------- */
  const ready = ref(false)
  const initError = ref<string | null>(null)
  const browserMode = ref(!('__TAURI_INTERNALS__' in window))
  const session = ref<Session | null>(null)
  const settings = ref<Settings>({ ...DEFAULT_SETTINGS })
  const instances = ref<GameInstance[]>([])

  /* -------- 实例外观偏好（版本设置 → 版本概览 → 个性化） --------
   * 按实例 id 存本地 KV：图标 / 分类 / 收藏 / 版本描述。
   * 放 store 里统一持有，版本设置改了图标 / 分类 / 描述后，
   * 版本列表、日志页、概览卡片同一帧跟着变，不用重进页面。 */
  const instanceUiMap = ref<Record<string, InstanceUi>>({})

  /** 某实例的外观偏好（缺省字段补齐，控件不会拿到 undefined）。 */
  function instanceUiOf(id: string): InstanceUi {
    return { ...DEFAULT_INSTANCE_UI, ...(instanceUiMap.value[id] ?? {}) }
  }

  /** 从 KV 读全部实例的外观偏好（启动时一次）。 */
  async function refreshInstanceUis() {
    instanceUiMap.value = await loadInstanceUiMap()
  }

  /** 更新某实例的外观偏好（乐观更新 + 整表落 KV）。 */
  async function updateInstanceUi(id: string, patch: InstanceUi): Promise<InstanceUi> {
    const next = { ...(instanceUiMap.value[id] ?? {}), ...patch }
    const map = { ...instanceUiMap.value, [id]: next }
    instanceUiMap.value = map
    const ok = await saveInstanceUiMap(map)
    if (!ok) toast.error('外观偏好保存失败')
    return next
  }

  /** 当前选中的实例 id（启动页的启动目标）；持久化在 KV，实例列表刷新后按 id 反查。 */
  const selectedInstanceId = ref('')

  /** 启动页使用的实例：优先用户选中的实例，失效时回退到列表第一项。 */
  const selectedInstance = computed<GameInstance | null>(
    () =>
      instances.value.find((i) => i.id === selectedInstanceId.value) ??
      instances.value[0] ??
      null,
  )

  /** 选中一个实例（实例选择页点击卡片 / 启动前切换）。 */
  async function selectInstance(id: string) {
    if (!instances.value.some((i) => i.id === id)) return
    selectedInstanceId.value = id
    try {
      await call('kv_set', { key: 'selected-instance', value: id })
    } catch {
      /* 浏览器预览没有内核 KV */
    }
  }

  const theme = ref<'system' | 'light' | 'dark'>('system')
  const pendingAnnouncements = ref<Announcement[]>([])

  /* ------------------------------- 自动更新 ------------------------------- */
  /** 更新流程状态：idle（无事发生）→ checking → downloading → staged（就绪）。 */
  const updateState = ref<'idle' | 'checking' | 'downloading' | 'staged'>('idle')
  /** 最近一次检查结果（含当前渠道最新条目）。 */
  const updateInfo = ref<UpdateCheckResult | null>(null)
  const updateError = ref<string | null>(null)
  /** 已暂存待应用的版本（空 = 无）。 */
  const stagedVersion = ref('')
  /** 「发现新版本」弹窗（App.vue 全局展示；关闭自动下载时提示用户）。 */
  const updatePrompt = ref(false)
  /** 用户本次运行里点过「取消」的版本：同一个版本不再反复弹，下次启动重新提示。 */
  const dismissedUpdateVersion = ref('')
  /** 是否有可安装的新版本（旧字段语义保留：有新版本且尚未暂存）。 */
  const updateAvailable = computed(
    () => updateInfo.value?.status === 'available' && updateState.value !== 'staged',
  )

  /* ------------------------------- 版本信息 ------------------------------- */
  /** 启动器版本：运行时从 Tauri 读取（tauri.conf.json 的 version）；浏览器预览用基线值。 */
  const appVersion = ref(APP_VERSION_FALLBACK)
  /** 内核版本：aelux-core 的 CARGO_PKG_VERSION，经 get_core_version 命令读取。 */
  const coreVersion = ref('preview')

  /* ------------------------------ 版本 / 下载 ----------------------------- */
  const versions = ref<VersionEntry[]>([])
  const versionsLoading = ref(false)
  const versionsError = ref<string | null>(null)
  const installing = ref<string | null>(null)

  /** 一条安装队列条目（版本安装需要写共享的 libraries/assets，并行会互相踩盘，故串行排队）。 */
  interface InstallJob {
    key: string
    versionId: string
    label: string
    loader?: string
    loaderVersion?: string
    modApi?: { api: 'fabric-api' | 'qsl'; version?: string }
  }

  /** 排队中的安装任务（先进先出）。 */
  const installQueue = ref<InstallJob[]>([])
  /** 正在执行的安装任务（null = 空闲）。 */
  const runningJob = ref<InstallJob | null>(null)
  /** 排队中的版本 id：下载详情页据此显示「排队中」。 */
  const queuedVersionIds = computed(() => installQueue.value.map((j) => j.versionId))
  /** 队列长度（任务页与标题栏提示用）。 */
  const installQueueLength = computed(() => installQueue.value.length)

  const installError = ref<string | null>(null)
  /** 安装失败弹窗（App.vue 全局展示；用户取消下载时不弹）。 */
  const installFailure = ref<{ title: string; message: string } | null>(null)
  /** 卡死判定：连续 60 秒没有收到任何进度事件即视为失败。 */
  const STALL_TIMEOUT_MS = 60_000
  /** 安装任务序号：每次安装递增，卡死或新任务开始时让旧任务的收尾失效。 */
  let installJobSeq = 0
  /** 最近一次下载进度事件时间（卡死检测用）。 */
  let lastDownloadEventAt = 0
  let stallTimer: ReturnType<typeof setInterval> | null = null
  /** 用户是否点了「取消下载」：下载被中止后用于区分「失败」与「已取消」。 */
  const cancelRequested = ref(false)
  const downloadState = ref<DownloadManagerState>({
    tasks: [],
    active: 0,
    done: 0,
    failed: 0,
    pending: 0,
    finished: true,
  })

  /** 单个实例的启动进度（内核 LaunchProgress 事件驱动）。 */
  interface LaunchState {
    instanceId: string
    /** 启动面板的归属平台：java / bedrock（底部动作行按它判断是否显示结束启动）。 */
    kind?: 'java' | 'bedrock'
    /** 启动面板标题里展示的名称（基岩版外部包没有实例 id，需要显式带名字）。 */
    name?: string
    stage: string
    message: string
    current: number
    total: number
    done: boolean
    error: string | null
  }

  /**
   * 按实例保存的启动进度（多开：可以同时启动多个实例，互不覆盖）。
   * 没有条目的实例 = 当前没有启动流程。
   */
  const launchStates = ref<Record<string, LaunchState>>({})

  /** 当前展示的启动进度：优先选中的实例，其次任一仍在启动的，最后最近一次。 */
  const launchProgress = computed<LaunchState | null>(() => {
    const states = launchStates.value
    const selected = selectedInstanceId.value
    const selectedState = selected ? states[selected] : undefined
    // 选中实例仍在启动：优先展示它
    if (selectedState && !selectedState.done) return selectedState
    const all = Object.values(states)
    // 其次展示正在启动中的面板（例如切到基岩版后启动，不被 Java 版残留的完成态挡住）
    const launching = all.filter((s) => !s.done)
    if (launching.length) return launching[launching.length - 1]
    // 失败态优先于已完成残留：错误弹窗不能被另一个实例的「启动完成」遮住
    const failed = all.filter((s) => !!s.error)
    if (failed.length) return failed[failed.length - 1]
    if (selectedState) return selectedState
    return all.length ? all[all.length - 1] : null
  })

  /** 是否有任意实例正在启动（标题栏进度指示用）。 */
  const launchActive = computed(() => Object.values(launchStates.value).some((s) => !s.done))

  /** 某实例的启动进度（多开时按实例区分「启动中 / 游戏运行中」）。 */
  function launchStateOf(id: string): LaunchState | null {
    return launchStates.value[id] ?? null
  }

  /** 写入（覆盖）某实例的启动进度。 */
  function setLaunchState(state: LaunchState) {
    launchStates.value = { ...launchStates.value, [state.instanceId]: state }
  }

  /** 局部更新某实例的启动进度（条目不存在时忽略）。 */
  function patchLaunchState(id: string, patch: Partial<LaunchState>) {
    const current = launchStates.value[id]
    if (!current) return
    launchStates.value = { ...launchStates.value, [id]: { ...current, ...patch } }
  }

  /** 移除某实例的启动进度条目（面板收起）。 */
  function clearLaunchState(id: string) {
    if (!(id in launchStates.value)) return
    const next = { ...launchStates.value }
    delete next[id]
    launchStates.value = next
  }

  /** 是否有正在进行的下载：标题栏下载指示器的显示条件（启动进度不在下载页展示）。 */
  const downloadActive = computed(
    () =>
      runningJob.value !== null ||
      installQueue.value.length > 0 ||
      installing.value !== null ||
      // finished 只在整轮（含安装/解压/实例整理）真正结束后才置 true，
      // 所以下载完成但还在收尾时指示器会继续亮着，不会提前消失。
      !downloadState.value.finished,
  )

  /** 正在运行的游戏进程（内核 running_instances 的缓存）。 */
  const runningInstances = ref<RunningGame[]>([])

  /* ------------------------------- 平台 ------------------------------- */
  /** 当前平台（侧栏账户行的 Java / 基岩版切换，持久化在设置扩展字段里）。 */
  const platform = computed(() => readExtras(settings.value).platform)
  /** 本机已安装的基岩版包（商店版本，只读系统信息）。 */
  const bedrockPackages = ref<BedrockPackage[]>([])
  /** 初次读取完成前一直算「读取中」，避免首页主按钮先闪成「下载基岩版」。 */
  const bedrockLoading = ref(true)

  /** 切换平台：立即写设置，切到基岩版时顺手刷新一次本机包信息。 */
  async function setPlatform(next: 'java' | 'bedrock') {
    try {
      await saveSettings({ platform: next } as unknown as Partial<Settings>)
    } catch (e) {
      // 写设置失败（如浏览器预览无内核）只影响持久化，界面仍按本次选择渲染
      toast.warning(`平台已切换，但偏好没存住：${(e as Error).message}`)
    }
    if (next === 'bedrock') await refreshBedrock()
    // 公告按平台分发：切到基岩版要补拉一次，否则「基岩版还在预览阶段」这条永远不弹
    void pullAnnouncements().then((list) => {
      pendingAnnouncements.value = list
    })
  }

  /**
   * 换场幕的淡入时长：幕先完全盖住窗口，之后才允许换内容。
   * 与 theme.css 的 .platform-swap-veil-enter-active(180ms) 对齐。
   */
  const PLATFORM_VEIL_IN_MS = 190
  /** 内容换好后再让幕停一下（给平台名留出被看到的时间），随后淡出。 */
  const PLATFORM_VEIL_HOLD_MS = 170

  /** 换场进行中（值 = 要切到的平台），非空时整窗盖幕。 */
  const platformSwapping = ref<'' | 'java' | 'bedrock'>('')

  /**
   * 带换场的平台切换。
   *
   * 顺序必须是「幕先盖上 → 再换内容 → 幕退场」：以前是平台值一变就换内容、
   * 换场幕同时才淡入，于是用户先看到内容跳掉、动画随后才来，观感是错乱的。
   */
  async function switchPlatform() {
    if (platformSwapping.value) return
    const target: 'java' | 'bedrock' = platform.value === 'bedrock' ? 'java' : 'bedrock'
    platformSwapping.value = target
    await new Promise((r) => setTimeout(r, PLATFORM_VEIL_IN_MS))
    try {
      await setPlatform(target)
    } finally {
      await new Promise((r) => setTimeout(r, PLATFORM_VEIL_HOLD_MS))
      platformSwapping.value = ''
    }
  }

  /** 基岩版安装包目录（`.aelux/installers/bedrock`），进基岩版时取一次。 */
  const bedrockInstallerDir = ref('')

  /** 刷新本机已安装的基岩版（正式 / 预览）。 */
  async function refreshBedrock() {
    bedrockLoading.value = true
    try {
      bedrockPackages.value = await call<BedrockPackage[]>('bedrock_list')
    } catch (e) {
      bedrockPackages.value = []
      toast.warning(`检测基岩版失败：${(e as Error).message}`)
    } finally {
      bedrockLoading.value = false
    }
    try {
      bedrockInstallerDir.value = await call<string>('bedrock_installer_dir')
    } catch {
      bedrockInstallerDir.value = ''
    }
  }

  /** 正在请求启动的基岩版包族名（空串＝空闲），用于把按钮切成「启动中…」。 */
  const bedrockLaunching = ref('')

  /** 启动一个基岩版版本（AUMID 由内核拼）。
   *  - 传包对象：本地版本库的版本会先切换到系统注册（`replace` 允许替换同包族当前
   *    版本，游戏存档会保留）；
   *  - 传包族名字符串：直接拉起系统当前注册的那个包。
   *  启动中复用 Java 版的 LaunchProgress 状态（挥镐进度面板），失败走完整错误弹窗。 */
  async function launchBedrock(
    pkgOrFamily: string | BedrockPackage,
    replace = false,
  ) {
    if (bedrockLaunching.value) return
    const isPkg = typeof pkgOrFamily !== 'string'
    const packageFamily = isPkg ? pkgOrFamily.packageFamily : pkgOrFamily
    const localId = isPkg ? pkgOrFamily.localId || null : null
    const key = `bedrock-ext:${packageFamily}`
    const label = isPkg ? pkgOrFamily.name : packageFamily
    cancelledLaunches.delete(key)
    bedrockLaunching.value = isPkg ? pkgOrFamily.id || packageFamily : packageFamily
    setLaunchState({
      instanceId: key,
      kind: 'bedrock',
      name: label,
      stage: 'prepare',
      message: '准备启动基岩版',
      current: 0,
      total: 6,
      done: false,
      error: null,
    })
    try {
      patchLaunchState(key, { stage: 'launch', message: '正在启动游戏进程', current: 5 })
      await call('bedrock_launch', { packageFamily, localId, replace })
      if (cancelledLaunches.has(key)) {
        clearLaunchState(key)
        return
      }
      patchLaunchState(key, { stage: 'done', message: '已启动游戏', current: 6, done: true, error: null })
      scheduleLaunchDismiss(key)
    } catch (e) {
      if (cancelledLaunches.has(key)) {
        clearLaunchState(key)
        return
      }
      const message = (e as Error).message
      pushLaunchLog(`启动基岩版失败：${message}`)
      patchLaunchState(key, { stage: 'failed', message: '启动失败', done: true, error: message })
      // 防止壳层事件晚到再写一遍错误，重复弹窗
      cancelledLaunches.add(key)
    } finally {
      bedrockLaunching.value = ''
    }
  }

  /* --------------------------- 基岩版实例（数据隔离） --------------------------- */
  /**
   * 基岩版实例：一个实例 = 一个独立目录，启动前把游戏的数据目录（存档 / 资源包）
   * 换成指向这个目录的目录联接。没有实例时仍是「直接用系统里那个包启动」。
   */
  const bedrockInstances = ref<GameInstance[]>([])
  const bedrockInstancesLoading = ref(false)

  async function refreshBedrockInstances() {
    bedrockInstancesLoading.value = true
    try {
      bedrockInstances.value = await call<GameInstance[]>('bedrock_instance_list')
    } catch (e) {
      bedrockInstances.value = []
      toast.warning(`读取基岩版实例失败：${(e as Error).message}`)
    } finally {
      bedrockInstancesLoading.value = false
    }
  }

  /** 用本地版本库的某个版本（或本机已装商店包）创建一个基岩版实例（独立存档 / 资源包目录）。 */
  async function createBedrockInstance(name: string, packageFamily: string, localId?: string) {
    try {
      const inst = await call<GameInstance>('bedrock_instance_create', {
        name,
        packageFamily,
        localId: localId || null,
      })
      await refreshBedrockInstances()
      return inst
    } catch (e) {
      showErrorDialog('创建基岩版实例失败', e)
      return null
    }
  }

  /** 把一个已经解包的 GDK 目录导入为基岩版便携实例（只登记路径，不复制文件）。 */
  async function importBedrockPortable(source: string, name = '') {
    try {
      const inst = await call<GameInstance>('bedrock_portable_import', { source, name })
      await refreshBedrockInstances()
      void refreshBedrockMount(inst.id)
      return inst
    } catch (e) {
      showErrorDialog('导入 GDK 目录失败', e)
      return null
    }
  }

  /** 启动基岩版实例：内核先切换版本/部署并挂载数据目录，再拉起游戏；进度走挥镐面板。 */
  async function launchBedrockInstance(id: string, replace = false) {
    if (bedrockLaunching.value) return
    const inst = bedrockInstances.value.find((i) => i.id === id)
    cancelledLaunches.delete(id)
    bedrockLaunching.value = id
    setLaunchState({
      instanceId: id,
      kind: 'bedrock',
      name: inst?.name ?? id,
      stage: 'prepare',
      message: '准备启动基岩版',
      current: 0,
      total: 6,
      done: false,
      error: null,
    })
    try {
      await call('bedrock_instance_launch', { id, replace })
      if (cancelledLaunches.has(id)) {
        clearLaunchState(id)
        void refreshBedrockMount(id)
        return
      }
      // 启动后刷新一次「当前生效的数据目录」状态，弹窗里能立刻看到变化
      await refreshBedrockMount(id)
      const state = launchStates.value[id]
      if (state && !state.done) {
        patchLaunchState(id, {
          stage: 'done',
          message: '已启动游戏',
          current: 6,
          done: true,
          error: null,
        })
        scheduleLaunchDismiss(id)
      }
    } catch (e) {
      if (cancelledLaunches.has(id)) {
        clearLaunchState(id)
        return
      }
      const message = (e as Error).message
      pushLaunchLog(`启动基岩版失败：${message}`)
      patchLaunchState(id, { stage: 'failed', message: '启动失败', done: true, error: message })
      cancelledLaunches.add(id)
    } finally {
      bedrockLaunching.value = ''
    }
  }

  /** 结束启动：收起当前基岩版启动面板（内核部署流程会安全跑完，后续结果不再打扰）。 */
  function cancelBedrockLaunch(id?: string) {
    const target = id ?? (bedrockLaunching.value || launchProgress.value?.instanceId)
    if (!target) return
    cancelledLaunches.add(target)
    dismissLaunch(target)
  }

  async function deleteBedrockInstance(id: string) {
    try {
      await call('bedrock_instance_delete', { id })
      await refreshBedrockInstances()
    } catch (e) {
      showErrorDialog('删除基岩版实例失败', e)
    }
  }

  /** 只把实例从启动器里移除（不删目录与存档）。 */
  async function forgetBedrockInstance(id: string) {
    try {
      await call('bedrock_instance_forget', { id })
      await refreshBedrockInstances()
    } catch (e) {
      showErrorDialog('移除基岩版实例失败', e)
    }
  }

  /** 每个实例的数据目录挂载状态（只读查询，进弹窗时读一次）。 */
  const bedrockMounts = ref<Record<string, BedrockMount>>({})
  /**
   * 读不到挂载状态的原因（按实例 id）。
   * 静默失败只会让界面一直停在「获取中」，用户会以为路径找错了，
   * 所以把内核给的原话留下来，界面直接显示。
   */
  const bedrockMountErrors = ref<Record<string, string>>({})

  async function refreshBedrockMount(id: string) {
    try {
      const state = await call<BedrockMount>('bedrock_instance_status', { id })
      bedrockMounts.value = { ...bedrockMounts.value, [id]: state }
      if (bedrockMountErrors.value[id]) {
        const next = { ...bedrockMountErrors.value }
        delete next[id]
        bedrockMountErrors.value = next
      }
      return state
    } catch (e) {
      bedrockMountErrors.value = {
        ...bedrockMountErrors.value,
        [id]: (e as Error).message || '读取实例目录失败',
      }
      return null
    }
  }

  /* ---------------- 基岩版实例内容（世界 / 资源包 / 行为包 / 模组） ---------------- */
  /**
   * 内容清单缓存：`<实例id>:<类型>` → 条目数组。
   * 内容是磁盘目录扫描，切分段时才读一次，导入 / 删除后只重读受影响的类型。
   */
  const bedrockContent = ref<Record<string, BedrockContentItem[]>>({})
  const bedrockContentLoading = ref(false)

  function bedrockContentOf(instanceId: string, kind: BedrockContentKind) {
    return bedrockContent.value[`${instanceId}:${kind}`] ?? []
  }

  /** 读某一类内容（force=false 时已有缓存直接复用）。 */
  async function refreshBedrockContent(instanceId: string, kind: BedrockContentKind, force = false) {
    const key = `${instanceId}:${kind}`
    if (!force && bedrockContent.value[key]) return bedrockContent.value[key]
    bedrockContentLoading.value = true
    try {
      const items = await call<BedrockContentItem[]>('bedrock_content_list', { instanceId, kind })
      bedrockContent.value = { ...bedrockContent.value, [key]: items }
      return items
    } catch (e) {
      bedrockContent.value = { ...bedrockContent.value, [key]: [] }
      toast.warning(`读取内容失败：${(e as Error).message}`)
      return []
    } finally {
      bedrockContentLoading.value = false
    }
  }

  /** 一次刷新四类内容（导入可能同时落进资源包与行为包，没法只看一类）。 */
  async function refreshBedrockContentAll(instanceId: string) {
    bedrockContentLoading.value = true
    try {
      const kinds: BedrockContentKind[] = ['worlds', 'resourcepacks', 'behaviorpacks', 'mods']
      const lists = await Promise.all(
        kinds.map((kind) =>
          call<BedrockContentItem[]>('bedrock_content_list', { instanceId, kind }).catch(() => []),
        ),
      )
      const next = { ...bedrockContent.value }
      kinds.forEach((kind, i) => {
        next[`${instanceId}:${kind}`] = lists[i] ?? []
      })
      bedrockContent.value = next
    } finally {
      bedrockContentLoading.value = false
    }
  }

  /** 导入内容包（.mcworld / .mcpack / .mcaddon / .mcmod），返回导入的条目。 */
  async function importBedrockContent(instanceId: string, source: string) {
    const items = await call<BedrockContentItem[]>('bedrock_content_import', {
      instanceId,
      source,
    })
    await refreshBedrockContentAll(instanceId)
    return items
  }

  /**
   * 下载一个基岩内容包并导入当前实例。
   *
   * 登记成下载任务：进度在任务页 / 侧栏可见（以前 taskId 传 null，
   * 下载全程没有任何反馈，看着就像没生效）。完成后内核按包内容自动归类。
   */
  async function installBedrockContent(
    instanceId: string,
    file: { downloadUrl: string; fileName: string },
    label: string,
  ) {
    const taskId = beginDownloadTask(label, file.downloadUrl)
    try {
      const path = await call<string>('download_file', {
        url: file.downloadUrl,
        dest: `cache/bedrock/${file.fileName}`,
        sha1: null,
        taskId,
        name: label,
        versionId: null,
      })
      settleDownloadTask(taskId, 'done')
      // 下载完只是拿到内容包，导入 / 解包到实例也属于本次任务，全部完成后再收尾
      patchDownloadTask(taskId, { detail: '正在导入到实例…' })
      const imported = await importBedrockContent(instanceId, path)
      finishDownloadTasks('done', { taskIds: [taskId] })
      return imported
    } catch (e) {
      settleDownloadTask(taskId, 'failed', (e as Error).message)
      finishDownloadTasks('failed', { taskIds: [taskId] })
      throw e
    }
  }

  async function deleteBedrockContent(instanceId: string, kind: BedrockContentKind, dirName: string) {    await call('bedrock_content_delete', { instanceId, kind, dirName })
    await refreshBedrockContent(instanceId, kind, true)
  }

  /** 启用 / 停用一个模组（停用 = 目录加 .disabled 后缀，游戏就不会加载）。 */
  async function setBedrockContentEnabled(instanceId: string, dirName: string, enabled: boolean) {
    await call('bedrock_content_set_enabled', { instanceId, dirName, enabled })
    await refreshBedrockContent(instanceId, 'mods', true)
  }

  /** 打开某一类内容的所在目录（目录不存在时内核会建好）。 */
  async function openBedrockContentDir(instanceId: string, kind: BedrockContentKind) {
    const path = await call<string>('bedrock_content_dir', { instanceId, kind })
    await call('open_folder_in_explorer', { path })
  }

  /** 基岩版版本清单（正式 / 预览两通道，内核侧带半小时缓存）。 */  const bedrockVersions = ref<BedrockVersion[]>([])
  const bedrockVersionsLoading = ref(false)
  /**
   * 基岩版社区资源（世界 / 资源包 / 行为包 / 皮肤包）的重读信号。
   * 列表状态留在下载页本地，侧栏与头部只想「让它重读一次」时递增这里即可。
   */
  const bedrockCommunityNonce = ref(0)
  function refreshBedrockCommunity() {
    bedrockCommunityNonce.value += 1
  }
  async function refreshBedrockVersions(force = false) {
    if (bedrockVersionsLoading.value) return
    bedrockVersionsLoading.value = true
    try {
      bedrockVersions.value = await call<BedrockVersion[]>('bedrock_versions', { force })
    } catch (e) {
      toast.warning(`基岩版版本清单读取失败：${(e as Error).message}`)
    } finally {
      bedrockVersionsLoading.value = false
    }
  }

  /**
   * 正在下载并安装的基岩版版本号。appx 动辄几百 MB，两条并行就够，
   * 再多会互相抢带宽；安装那步（Add-AppxPackage）仍按顺序一个个来。
   */
  const BEDROCK_MAX_PARALLEL = 2
  const bedrockActive = ref<string[]>([])
  const bedrockQueued = ref<string[]>([])
  /** 兼容旧界面：第一条在跑的版本号。 */
  const bedrockInstalling = computed(() => bedrockActive.value[0] ?? '')

  /** 安装串行：安装要解包 / 写盘，两个包同时跑会互相抢磁盘，排队执行。 */
  let bedrockInstallChain: Promise<unknown> = Promise.resolve()

  function queueBedrockInstall(path: string, version?: string, channel?: string) {
    const run = bedrockInstallChain.then(() =>
      call<string>('bedrock_install', {
        path,
        version: version ?? null,
        channel: channel ?? null,
      }),
    )
    bedrockInstallChain = run.catch(() => {})
    return run
  }

  /** 按段比较两个基岩版版本号（1.21.114.1 > 1.21.99.2）。 */
  /**
   * 从安装回读的包全名（`Name_Version_Arch_ResourceId_PublisherId`）取包族名
   * （`Name_PublisherId`）；拿不到时按通道回落到 Minecraft 的两个固定包族。
   */
  function packageFamilyFrom(fullName: string, channel: string): string {
    const parts = (fullName || '').trim().split('_').filter((s) => s !== undefined)
    if (parts.length >= 5) return `${parts[0]}_${parts[parts.length - 1]}`
    if (channel === 'preview') return 'Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe'
    return 'Microsoft.MinecraftUWP_8wekyb3d8bbwe'
  }

  async function runBedrockJob(version: BedrockVersion) {
    // GDK 用目录里的完整包标识做文件名，安装时能直接认出包身份；
    // 旧名称 / 友好名也能由内核按版本参数兜底。
    const fileName = version.gdk
      ? `${version.updateId}.msixvc`
      : `Minecraft-${version.version}-${version.channel}.appx`
    // 先登记任务行再解析直链/测速：解析 CDN 最快节点可能要一两秒，
    // 不能等解析完才出现任务行，否则开场看起来像没反应。
    const taskId = beginDownloadTask(fileName, '')
    patchDownloadTask(taskId, { detail: '正在选择最快的下载节点…' })
    try {
      const info = await call<BedrockDownload>('bedrock_resolve', {
        updateId: version.updateId,
      })
      patchDownloadTask(taskId, { url: info.url, detail: '准备下载…' })
      try {
        const path = await call<string>('download_file', {
          url: info.url,
          dest: `.aelux/installers/bedrock/${fileName}`,
          sha1: info.sha1 ?? null,
          taskId,
          name: fileName,
          versionId: null,
          mirrors: info.mirrors ?? [],
        })
        // 下载完成后还有解压/写入本地版本库：任务继续保持「下载中」并显示安装阶段，
        // 不能先标完成再装作还在准备，否则进度条和速度看起来在结尾突然卡住。
        // 先关闭这一行后续的迟到进度帧，避免 100ms 合并队列把状态又改回「已完成」。
        pendingProgress.delete(taskId)
        closedTaskIds.add(taskId)
        patchDownloadTask(taskId, {
          status: 'downloading',
          detail: version.gdk ? '正在安装 GDK 版本…' : '正在解压安装到本地版本库…',
        })
        const localId = await queueBedrockInstall(path, version.version, version.channel)
        await refreshBedrock()
        // 装完就把这个版本接成一个独立实例：基岩的「实例」= 一份自己的存档目录，
        // 没有实例时版本设置 / 文件夹列表读不到任何路径，看起来就像没装上。
        const installed = bedrockPackages.value.find((p) => p.localId === localId)
        const family =
          installed?.packageFamily ?? packageFamilyFrom(version.updateId, version.channel)
        const existing = bedrockInstances.value.find((i) => i.loaderVersion === localId)
        const inst =
          existing ??
          (await createBedrockInstance(
            `${version.channel === 'preview' ? '预览版' : version.channel === 'beta' ? '测试版' : '正式版'} ${version.version}`,
            family,
            localId,
          ))
        if (inst) {
          // 下载好的版本直接设为当前实例：否则首页主按钮会绕过实例直接用「本机包」启动，
          // 存档隔离和实例目录都不生效，还会让已下载版本在实例外再露一份。
          try {
            const extras = readExtras(settings.value)
            await saveSettings(
              extrasPatch({ ...extras, bedrockInstanceId: inst.id, bedrockInstance: '' }),
            )
          } catch {
            /* 选中状态写失败不影响这次安装结果，用户仍可在实例选择里手动选 */
          }
          await refreshBedrockMount(inst.id)
          void refreshBedrockInstances()
        }
        finishDownloadTasks('done', {
          taskIds: [taskId],
          message: `基岩版 ${version.version} 已安装`,
        })
      } catch (e) {
        // 用户自己点的「取消这条」：任务已从列表移除，不要再弹一条失败提示
        const msg = (e as Error).message ?? ''
        if (/取消|cancell?ed/i.test(msg)) {
          finishDownloadTasks('failed', { taskIds: [taskId] })
          return
        }
        settleDownloadTask(taskId, 'failed', msg)
        finishDownloadTasks('failed', { taskIds: [taskId] })
        throw e
      }
    } catch (e) {
      showErrorDialog(`基岩版 ${version.version} 安装失败`, e)
    } finally {
      bedrockActive.value = bedrockActive.value.filter((v) => v !== version.version)
      pumpBedrockQueue()
    }
  }

  /** 空出并行位就取队列里的下一个开跑。 */
  function pumpBedrockQueue() {
    while (bedrockActive.value.length < BEDROCK_MAX_PARALLEL && bedrockQueued.value.length > 0) {
      const next = bedrockQueued.value.shift()
      if (!next) break
      const version = bedrockVersions.value.find((v) => v.version === next)
      if (!version) continue
      bedrockActive.value = [...bedrockActive.value, version.version]
      void runBedrockJob(version)
    }
  }

  /**
   * 下载并安装一个基岩版（UWP appx / GDK msixvc 都支持）。
   *
   * 每个版本都存进本地版本库（`.aelux/bedrock/versions/<版本>-<通道>`），
   * 因此不同版本可以同时存在；启动时再由内核切换到要玩的那个版本。
   */
  async function installBedrockVersion(version: BedrockVersion) {
    if (bedrockActive.value.includes(version.version) || bedrockQueued.value.includes(version.version)) {
      return
    }
    bedrockQueued.value = [...bedrockQueued.value, version.version]
    pumpBedrockQueue()
  }

  /** 基岩版跟随当前账户：微软 / 外置 / 离线账户都能用于启动。 */
  const bedrockAccount = computed<StoredAccount | null>(() => {
    const cur = session.value
    if (cur) {
      const hit =
        accounts.value.find((a) => a.uuid === cur.uuid) ??
        accounts.value.find((a) => a.username === cur.username)
      if (hit) return hit
    }
    return accounts.value.find((a) => a.type === 'microsoft') ?? accounts.value[0] ?? null
  })

  /* --------------------------------- 联机 --------------------------------- */
  /** 联机广场房间（自己的房间排在最前）。 */
  const rooms = ref<MultiplayerRoom[]>([])

  /** EasyTier 运行环境状态（未安装时为 { installed:false }）。
   *  初值取上次缓存，进页面第一帧就能显示「已就位 vX」，真结果回来再覆盖。 */
  const easyTier = ref<EasyTierStatus | null>(readUiCache<EasyTierStatus>('easytier-status'))

  /** 联机中继 / 对等节点地址；空串表示只在局域网内互找（KV：online-relay）。 */
  const roomServer = ref('')

  /** 读取 EasyTier 状态（纯本地查询，不联网，可反复调用）。 */
  async function refreshEasyTier() {
    try {
      easyTier.value = await call<EasyTierStatus>('easytier_status')
      if (easyTier.value) writeUiCache('easytier-status', easyTier.value)
    } catch {
      easyTier.value = null
    }
    return easyTier.value
  }

  /** 按需下载 EasyTier（进任务页，带真实进度），完成后刷新状态。 */
  async function installEasyTier() {
    const id = beginDownloadTask('EasyTier', '')
    try {
      const st = await call<EasyTierStatus>('install_easytier', { taskId: id })
      settleDownloadTask(id, 'done')
      finishDownloadTasks('done', { taskIds: [id] })
      easyTier.value = st
      return st
    } catch (e) {
      settleDownloadTask(id, 'failed', String(e))
      finishDownloadTasks('failed', { taskIds: [id] })
      throw e
    }
  }

  /** 读取联机中继 / 对等节点地址（旧键 `terracotta-server` 一并兼容）。 */
  async function loadRoomServer() {
    try {
      const current = await kvGet('online-relay')
      roomServer.value = current ?? (await kvGet('terracotta-server')) ?? ''
    } catch {
      roomServer.value = ''
    }
    return roomServer.value
  }

  /** 保存中继地址（空串 = 只在同一局域网内互找）。 */
  async function saveRoomServer(value: string) {
    const v = value.trim()
    await call('kv_set', { key: 'online-relay', value: v })
    roomServer.value = v
  }

  /* ------------------------------ 启动日志 ------------------------------ */
  /** 启动过程日志（任务管理页展示；最多保留 200 条）。 */
  const launchLogs = ref<string[]>([])

  function pushLaunchLog(line: string) {
    launchLogs.value = [...launchLogs.value.slice(-200), line]
  }

  function clearLaunchLogs() {
    launchLogs.value = []
  }

  /* ------------------------------ 崩溃报告 ------------------------------ */
  /** 非 0 退出码时加载的崩溃报告（null = 不显示弹窗）。 */
  const crashInfo = ref<CrashInfo | null>(null)

  /** 用户主动结束的实例：这类非 0 退出不算崩溃。 */
  const intentionallyKilled = new Set<string>()

  /**
   * 用户主动取消的启动流程（首页停止按钮）：内核后续补发的
   * LaunchProgress 事件直接丢弃，避免收起的进度面板重新弹出。
   */
  const cancelledLaunches = new Set<string>()

  /** 解析内核退出消息（`游戏进程已退出（实例 xxx，退出码 n）`）。 */
  function parseExitMessage(text: string): { instanceId: string; code: number } | null {
    const m = /游戏进程已退出（实例\s*(.+?)，退出码\s*(-?\d+)）/.exec(text)
    if (!m) return null
    return { instanceId: m[1], code: Number(m[2]) }
  }

  /** 读取崩溃报告并弹窗（优先游戏 crash-reports，回退启动器日志）。 */
  async function loadCrashReport(instanceId: string, exitCode: number) {
    const inst = instances.value.find((i) => i.id === instanceId)
    const base = {
      instanceId,
      instanceName: inst?.name ?? instanceId,
      exitCode,
    }
    try {
      const report = await call<{ path: string; content: string; fromGame: boolean }>(
        'read_crash_report',
        { instanceId },
      )
      crashInfo.value = { ...base, ...report }
    } catch (e) {
      crashInfo.value = {
        ...base,
        path: '',
        content: `读取崩溃报告失败：${(e as Error).message}`,
        fromGame: false,
      }
    }
  }

  function dismissCrash() {
    crashInfo.value = null
  }

  /* --------------------------- 通用错误详情弹窗 --------------------------- */
  /** 关键操作失败的完整错误信息（启动/更新等）：用弹窗展示，支持复制与打开日志目录。 */
  const errorDialog = ref<{ title: string; message: string } | null>(null)

  function showErrorDialog(title: string, error: unknown) {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : error && typeof error === 'object' && 'message' in error
            ? String((error as { message?: unknown }).message ?? '')
            : String(error ?? '')
    errorDialog.value = { title, message: message.trim() || '未知错误' }
  }

  function dismissErrorDialog() {
    errorDialog.value = null
  }

  /* ------------------------------- 社区资源 ------------------------------- */
  const resourceKind = ref<ResourceKind>('mod')
  const resourceQuery = ref<ResourceQuery>({
    name: '',
    source: 'all',
    gameVersion: '',
    loader: '',
    category: '',
  })
  const resourceTotal = ref(0)
  const resourcePage = ref(0)
  const resourcePageSize = RESOURCE_PAGE_SIZE
  const resourceProjects = ref<ResourceProject[]>([])
  const resourceLoading = ref(false)
  const resourceError = ref<string | null>(null)
  const resourceDetailData = ref<ResourceDetailData | null>(null)
  const resourceDetailLoading = ref(false)
  /** 搜索结果缓存：切换资源类型 / 来源 / 翻页时复用，避免重复请求。 */
  const resourceCache = new Map<string, { projects: ResourceProject[]; total: number }>()
  const RESOURCE_CACHE_LIMIT = 24
  /** 搜索请求序号：切换筛选/翻页时丢弃过期响应。 */
  let resourceSearchToken = 0

  /* ------------------------------- 实例设置 ------------------------------- */
  const instanceSettings = ref<Record<string, Record<string, unknown>>>({})

  /** 版本设置页的刷新计数：侧栏「刷新」按钮累加，对应面板 watch 后重新加载数据。 */
  const instanceReloads = ref<Record<string, number>>({})

  /* --------------------------------- 动作 --------------------------------- */

  /* 系统主题监听：偏好为「跟随系统」时随系统深浅色实时切换 */
  const systemDarkQuery = window.matchMedia('(prefers-color-scheme: dark)')

  /** 偏好 → 实际生效的深浅色。 */
  function resolveTheme(t: 'system' | 'light' | 'dark'): 'light' | 'dark' {
    if (t !== 'system') return t
    return systemDarkQuery.matches ? 'dark' : 'light'
  }

  function applyTheme(t: 'system' | 'light' | 'dark', persist: boolean) {
    document.documentElement.setAttribute('data-theme', resolveTheme(t))
    theme.value = t
    // 同步一份到 localStorage：index.html 的 boot-theme.js 在打包产物之前跑，
    // 只能读到这里，否则深色主题每次启动都要先闪一帧白底
    try {
      localStorage.setItem('aelux.theme', t)
    } catch {
      /* 存储不可用：下次启动按跟随系统处理，不影响功能 */
    }
    if (persist) void call('kv_set', { key: 'theme', value: t })
  }
  const setTheme = (t: 'system' | 'light' | 'dark') => applyTheme(t, true)

  systemDarkQuery.addEventListener('change', () => {
    if (theme.value === 'system') applyTheme('system', false)
  })

  /* --------------------------- 内核事件订阅 --------------------------- */

  /**
   * 用户手动取消过任务 → 这一轮结束时不要自动跳回首页。
   * 取消后剩下的任务可能都已完成，若不拦一下，页面会在用户眼前直接跳走，
   * 看不到「这条任务已经移除」的结果。
   */
  let suppressAutoHome = false
  /** 某个可回首页的任务已成功收尾，但还有并行任务没结束：等最后一个收尾时再回首页。 */
  let autoHomePending = false
  /** 是否有独占式安装任务（版本 / 整合包 / 实例补全）正在跑：它们用整轮收尾。 */
  let exclusiveDownloadActive = false
  /** 并行单文件下载（基岩版多开、另存为等）尚未收尾的任务 id。 */
  const openSingleTaskIds = new Set<string>()

  /** 重新计算下载状态计数（任务页 / 首页进度共用）：单次遍历，避免四次 filter。 */
  function recomputeDownloadState() {
    const ds = downloadState.value
    const tasks = ds.tasks
    let active = 0
    let done = 0
    let failed = 0
    let pending = 0
    for (const t of tasks) {
      if (t.status === 'downloading') active++
      else if (t.status === 'done') done++
      else if (t.status === 'failed') failed++
      else pending++
    }
    ds.active = active
    ds.done = done
    ds.failed = failed
    ds.pending = pending
    // 注意：finished 不能根据任务状态自动推导。进度事件全部到达（任务都打勾）后，
    // 内核还要解压 natives、合并版本、把 .pending 实例转正等收尾工作；以前这里
    // 一看到 active/pending 归零就置 finished=true 并自动回首页、清空任务列表，
    // 结果回到任务页只剩「正在准备…」的空态，安装完成提示也拖到最后才弹。
    // finished 只由 finishDownloadTasks / dropAllDownloadTasks 在操作真正结束时显式设置。
  }

  /**
   * 新一轮下载开始前的统一清理：丢弃上一轮遗留的排队进度与已关闭任务 id，
   * 解除上一轮的「取消不跳转」标记，避免旧事件污染新任务。
   */
  function openDownloadRound() {
    if (progressTimer !== null) {
      clearTimeout(progressTimer)
      progressTimer = null
    }
    pendingProgress.clear()
    closedTaskIds.clear()
    cancelledTaskIds.clear()
    openSingleTaskIds.clear()
    exclusiveDownloadActive = false
    autoHomePending = false
    prepareTaskId = null
    suppressAutoHome = false
  }

  /**
   * 内核自行生成任务 id 的下载（如资源安装）没有「准备清单」占位行：
   * 调用前先进入本轮激活态，否则空闲期的进度闸门会把这些事件当成滞后帧丢掉。
   * 若已有别的任务在跑（并发下载），保持当前轮不动，只让新事件追加进去。
   */
  function ensureDownloadRoundActive() {
    if (!downloadState.value.finished) return
    openDownloadRound()
    parallelWindow.value = 0
    downloadState.value = { tasks: [], active: 0, done: 0, failed: 0, pending: 0, finished: false }
    startSpeedSampling()
  }

  /**
   * 登记一条单文件下载任务，返回任务 id。
   * 进度由内核 `DownloadProgress` 事件按同一 id 回填。
   */
  function beginDownloadTask(name: string, url: string): string {
    const ds = downloadState.value
    if (ds.finished) {
      // 从空闲进入新一轮：清掉上一轮失败残留与滞后事件，重新开始采样
      openDownloadRound()
      parallelWindow.value = 0
      downloadState.value = { tasks: [], active: 0, done: 0, failed: 0, pending: 0, finished: false }
      startSpeedSampling()
    }
    const id = `file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    openSingleTaskIds.add(id)
    downloadState.value.tasks = [
      ...downloadState.value.tasks,
      { id, name, url, received: 0, total: 0, status: 'downloading' },
    ]
    downloadState.value.finished = false
    recomputeDownloadState()
    return id
  }

  /** 按 id 更新任务状态（进度事件会替换任务对象，不能持有旧引用）。 */
  function settleDownloadTask(
    id: string,
    status: 'done' | 'failed',
    error?: string,
  ) {
    const ds = downloadState.value
    ds.tasks = ds.tasks.map((t) => (t.id === id ? { ...t, status, error } : t))
    recomputeDownloadState()
  }

  /** 进度事件合并：100ms 内同 taskId 只保留最新值，避免上万条事件逐条触发 Vue 更新。 */
  type ProgressEvent = Extract<CoreEvent, { type: 'DownloadProgress' }>
  const pendingProgress = new Map<string, ProgressEvent>()
  /**
   * 用户已经取消掉的任务 id：内核把连接掐断前还会再推一两帧进度，
   * 不拦住的话这几帧会把刚从列表里删掉的那行又建回来。
   */
  const cancelledTaskIds = new Set<string>()
  /** 已收尾任务 id：收尾后内核补发的滞后进度帧直接丢弃，避免任务复活。 */
  const closedTaskIds = new Set<string>()
  let progressTimer: ReturnType<typeof setTimeout> | null = null

  function queueDownloadProgress(ev: ProgressEvent) {
    // 自动更新走无痕下载：任务不进入任务面板，进度事件也不参与任务状态/速度采样
    if (ev.taskId.startsWith('update-silent-')) return
    // 本轮已收尾（空闲）后到达的滞后帧直接丢弃，不能把刚清空的任务列表又建回来
    if (downloadState.value.finished) return
    if (cancelledTaskIds.has(ev.taskId) || closedTaskIds.has(ev.taskId)) return
    lastDownloadEventAt = Date.now()
    pendingProgress.set(ev.taskId, ev)
    if (progressTimer === null) progressTimer = setTimeout(flushDownloadProgress, 100)
  }

  /**
   * 「准备清单」占位行：内核在真正下发文件前要先拉版本 JSON、解析依赖库与资源索引，
   * 原版一万多个资源对象这一步能干十几秒，期间一条进度事件都没有，
   * 任务页就只是干巴巴一句「正在准备…」。这里先摆一行 0%，
   * 等第一条真实进度到达再把它换掉。
   */
  /** 内核上报的当前并发窗口（这一轮真正同时在跑的文件数）。 */
  const parallelWindow = ref(0)

  let prepareTaskId: string | null = null

  function setPrepareRow(label: string) {
    // 新一轮开始：丢弃上一轮未处理的进度、关闭任务 id，并重新开始速度采样
    openDownloadRound()
    exclusiveDownloadActive = true
    parallelWindow.value = 0
    prepareTaskId = `prepare-${Date.now()}`
    downloadState.value = {
      tasks: [
        {
          id: prepareTaskId,
          name: `正在准备 ${label} 的下载清单…`,
          url: '',
          received: 0,
          total: 0,
          status: 'downloading',
        },
      ],
      active: 1,
      done: 0,
      failed: 0,
      pending: 0,
      finished: false,
    }
    startSpeedSampling()
  }

  /** 真实进度到了就把占位行摘掉（只摘一次，避免每批都扫描）。 */
  function dropPrepareRow(tasks: DownloadTaskState[]): DownloadTaskState[] {
    if (!prepareTaskId) return tasks
    const next = tasks.filter((t) => t.id !== prepareTaskId)
    prepareTaskId = null
    return next
  }

  /* --------------------------- 下载速度（全局采样） --------------------------- */

  /**
   * 每秒采样一次已接收字节，用「近 4 秒窗口平均」算速度（内核暂未直接上报速度）。
   *
   * 采样放在 store 而不是下载页：页面挂载才开始采样的话，中途进页面时
   * 速度、预计剩余这两栏会先空好几秒，看着像「进了页面才开始下载」。
   * 这里始终跟着下载任务跑，页面一打开就有值。
   */
  const downloadSpeed = ref(0)
  const SPEED_PAUSE_MS = 1800
  let speedTimer: ReturnType<typeof setInterval> | null = null
  let speedLastBytes = 0
  let speedLastAt = 0
  let speedLastProgressAt = 0
  let speedSmoothed = 0

  function receivedBytesOf(tasks: DownloadTaskState[]): number {
    return tasks.reduce((sum, t) => sum + Math.max(0, t.received), 0)
  }

  function stopSpeedSampling() {
    if (speedTimer !== null) {
      clearInterval(speedTimer)
      speedTimer = null
    }
    speedLastBytes = 0
    speedLastAt = 0
    speedLastProgressAt = 0
    speedSmoothed = 0
    downloadSpeed.value = 0
  }

  function tickSpeed() {
    const ds = downloadState.value
    // 没有任务或本轮已收尾：停掉采样并清零，别让上次的速度留在页面上
    if (ds.finished || ds.tasks.length === 0) {
      stopSpeedSampling()
      return
    }
    const now = performance.now()
    const bytes = receivedBytesOf(ds.tasks)
    if (speedLastAt === 0) {
      speedLastAt = now
      speedLastBytes = bytes
      speedLastProgressAt = now
      return
    }
    const dt = Math.max(0.2, (now - speedLastAt) / 1000)
    const delta = bytes - speedLastBytes
    speedLastAt = now
    speedLastBytes = bytes
    if (delta > 0) {
      // 按每秒真实增量算即时速度，再平滑一次；不再用「固定 4 秒平均」——
      // 旧算法会把准备清单/解压安装这些 0 字节等待也算进平均，导致开场和结尾
      // 看起来像速度骤降，实际下载本身并没有变慢。
      const instant = delta / dt
      speedSmoothed = speedSmoothed > 0 ? speedSmoothed * 0.45 + instant * 0.55 : instant
      speedLastProgressAt = now
      downloadSpeed.value = speedSmoothed
    } else if (now - speedLastProgressAt >= SPEED_PAUSE_MS) {
      // 连续一段时间没有任何新字节（安装/解压阶段）：归零，别让旧速度挂着骗人。
      speedSmoothed = 0
      downloadSpeed.value = 0
    }
  }

  /** 新一轮下载开始：清空旧采样立刻起表（首秒就能给出第一段真实速度）。 */
  function startSpeedSampling() {
    const now = performance.now()
    speedLastAt = now
    speedLastBytes = receivedBytesOf(downloadState.value.tasks)
    speedLastProgressAt = now
    speedSmoothed = 0
    downloadSpeed.value = 0
    if (speedTimer === null) speedTimer = setInterval(tickSpeed, 1000)
  }

  /** 批量写入任务列表（同 taskId 覆盖，未知则追加）并只重算一次总进度。 */
  function flushDownloadProgress() {
    progressTimer = null
    if (pendingProgress.size === 0) return
    // 任何一条路径（安装 / 模组 / 资源包 / 自更新）开始推进度就起表，页面后进来也有速度
    if (speedTimer === null) startSpeedSampling()
    const batch = Array.from(pendingProgress.values()).filter(
      (ev) => !cancelledTaskIds.has(ev.taskId),
    )
    pendingProgress.clear()
    const ds = downloadState.value
    const tasks = ds.tasks.slice()
    // 一次建索引表：批量写回时按 id 定位，避免每条都 findIndex（上千任务时是 O(n²) 扫描）
    const indexById = new Map<string, number>()
    for (let i = 0; i < tasks.length; i++) indexById.set(tasks[i].id, i)
    for (const ev of batch) {
      const idx = indexById.get(ev.taskId) ?? -1
      const complete = ev.total > 0 && ev.received >= ev.total
      const next: DownloadTaskState = {
        id: ev.taskId,
        name: ev.name,
        url: '',
        received: ev.received,
        total: ev.total,
        status: complete ? 'done' : 'downloading',
        detail: ev.detail,
        skipped: ev.skipped,
      }
      // 并发窗口由内核随组事件带出，同一轮所有组共用一个值。
      if (typeof ev.parallel === 'number' && ev.parallel > 0) parallelWindow.value = ev.parallel
      if (idx >= 0) tasks[idx] = { ...tasks[idx], ...next, url: tasks[idx].url }
      else {
        indexById.set(ev.taskId, tasks.length)
        tasks.push(next)
      }
    }
    downloadState.value = { ...ds, finished: false, tasks: dropPrepareRow(tasks) }
    recomputeDownloadState()
  }

  interface FinishDownloadOptions {
    /** 只收尾这些任务 id（并行单文件任务 / 单任务下载）；不传 = 整轮收尾 */
    taskIds?: string[]
    /** 只收尾不属于该快照的新任务（内核自行生成任务 id 的资源安装） */
    since?: Set<string>
    /** 成功后统一提示（与回首页同一时刻弹出） */
    message?: string
    /** 是否允许成功后自动回首页（后台更新等传 false，避免抢页面） */
    autoHome?: boolean
  }

  /**
   * 显式收尾一轮下载/安装。
   * 只有整个操作（下载 + 解压 / 安装 / 实例整理）真正完成后才调用这里：
   *   - 成功后立刻清空任务列表（不留「已完成 / 正在准备」残留），同步弹完成提示，
   *     用户正停在任务页时再回首页；
   *   - 失败时保留失败任务行供排查，不自动离开任务页；
   *   - 丢弃尚未触发的进度帧并把任务 id 标记为已关闭，滞后事件无法把任务建回来。
   */
  function finishDownloadTasks(status: 'done' | 'failed', opts: FinishDownloadOptions = {}) {
    if (progressTimer !== null) {
      clearTimeout(progressTimer)
      progressTimer = null
    }
    pendingProgress.clear()
    const ds = downloadState.value
    let targetIds: Set<string> | null = null
    if (opts.taskIds) targetIds = new Set(opts.taskIds)
    else if (opts.since) {
      targetIds = new Set(
        ds.tasks
          .filter((t) => !opts.since!.has(t.id) && t.id !== prepareTaskId)
          .map((t) => t.id),
      )
    }
    const scoped = targetIds !== null
    // 整轮收尾只作用于本轮独占安装的任务：并行单文件下载（后台更新 / 基岩版等）的行原样保留，
    // 不能被当成「下载完成」一起改状态或清掉
    const openSingle = new Set(openSingleTaskIds)
    let nextTasks = ds.tasks.map((t) => {
      if (scoped && !targetIds!.has(t.id)) return t
      if (!scoped && openSingle.has(t.id)) return t
      if (t.status === 'downloading' || t.status === 'pending') return { ...t, status }
      return t
    })
    if (status === 'done') {
      // 单文件任务安装/导入收尾后清掉过程提示，避免已完成行还挂着「正在安装到系统…」
      nextTasks = nextTasks.map((t) => {
        if (scoped) return targetIds!.has(t.id) ? { ...t, detail: '' } : t
        if (openSingle.has(t.id)) return t
        return { ...t, detail: '' }
      })
    }
    if (scoped) {
      for (const id of targetIds!) {
        closedTaskIds.add(id)
        openSingleTaskIds.delete(id)
      }
    } else {
      for (const t of ds.tasks) {
        if (!openSingle.has(t.id)) closedTaskIds.add(t.id)
      }
      if (prepareTaskId) closedTaskIds.add(prepareTaskId)
      nextTasks = nextTasks.filter((t) => t.id !== prepareTaskId)
      prepareTaskId = null
      exclusiveDownloadActive = false
    }
    // 失败时保证列表里有失败项（即使失败发生在下载事件全部完成后的收尾阶段）
    if (
      status === 'failed' &&
      !nextTasks.some((t) => t.status === 'failed') &&
      nextTasks.length > 0
    ) {
      const last = nextTasks.length - 1
      nextTasks = nextTasks.map((t, i) => (i === last ? { ...t, status: 'failed' as const } : t))
    }
    if (status === 'done' && opts.message) toast.success(opts.message)
    if (
      status === 'done' &&
      !suppressAutoHome &&
      opts.autoHome !== false &&
      route.value.name === 'tasks'
    ) {
      autoHomePending = true
    }
    // 只收尾了别处的任务且本操作没留下任何新任务（如极快的资源安装没来得及产生进度事件）：
    // 不能把仍在进行的其它任务当成本轮结束
    if (scoped && targetIds!.size === 0 && nextTasks.length > 0) {
      downloadState.value = { ...ds, finished: false, tasks: nextTasks }
      recomputeDownloadState()
      return
    }
    const remainingActive = nextTasks.some(
      (t) => t.status === 'downloading' || t.status === 'pending',
    )
    // 还有并行单任务 / 独占安装没收尾：不能只看任务行状态（单文件任务可能在等系统安装，
    // 行本身已是 done 图标），否则会提前清空列表、提前回首页并让另一个任务的提示只剩半截。
    const otherOpsRunning = openSingleTaskIds.size > 0 || exclusiveDownloadActive
    if (remainingActive || otherOpsRunning) {
      downloadState.value = { ...ds, finished: false, tasks: nextTasks }
      recomputeDownloadState()
      return
    }
    const hasFailed = status === 'failed' || nextTasks.some((t) => t.status === 'failed')
    const shouldAutoHome = autoHomePending
    autoHomePending = false
    stopSpeedSampling()
    parallelWindow.value = 0
    if (!hasFailed) {
      downloadState.value = {
        tasks: [],
        active: 0,
        done: 0,
        failed: 0,
        pending: 0,
        finished: true,
      }
      if (!suppressAutoHome && shouldAutoHome && route.value.name === 'tasks') {
        setView('home')
      }
      return
    }
    downloadState.value = { ...ds, finished: true, tasks: nextTasks }
    recomputeDownloadState()
  }

  /** 更新单个任务行的展示字段（如「正在安装到系统…」），不改状态计数。 */
  function patchDownloadTask(id: string, patch: Partial<DownloadTaskState>) {
    const ds = downloadState.value
    let hit = false
    const tasks = ds.tasks.map((t) => {
      if (t.id !== id) return t
      hit = true
      return { ...t, ...patch }
    })
    if (!hit) return
    downloadState.value = { ...ds, tasks }
    recomputeDownloadState()
  }

  /** 弹出下载失败提示（用户取消时不弹）。 */
  function reportInstallFailure(label: string, message: string) {
    installFailure.value = {
      title: '下载失败',
      message: label ? `「${label}」下载失败：${message}` : `下载失败：${message}`,
    }
  }

  function dismissInstallFailure() {
    installFailure.value = null
  }

  function stopStallWatch() {
    if (stallTimer !== null) {
      clearInterval(stallTimer)
      stallTimer = null
    }
  }

  /**
   * 安装卡死看门狗：内核请求有 120 秒超时，但界面不能一直停在「下载中」。
   * 连续 60 秒没有任何进度事件即判定失败，恢复按钮并中止内核下载。
   */
  function startStallWatch(seq: number, label: string) {
    stopStallWatch()
    lastDownloadEventAt = Date.now()
    stallTimer = setInterval(() => {
      if (seq !== installJobSeq || !installing.value) {
        stopStallWatch()
        return
      }
      if (Date.now() - lastDownloadEventAt < STALL_TIMEOUT_MS) return
      // 让仍在等待的旧任务在收尾时不再改写状态，同时恢复界面。
      installJobSeq += 1
      stopStallWatch()
      installing.value = null
      finishDownloadTasks('failed')
      const message = '下载超时：长时间没有收到任何进度，任务已判定为失败'
      installError.value = message
      reportInstallFailure(label, message)
      void call('cancel_download').catch(() => {})
    }, 5_000)
  }

  /** 事件监听只绑一次：init() 可能被「重试」按钮再次调用，重复绑定会让每条事件被处理多次。 */
  let eventsBound = false

  /** 订阅内核事件（下载进度 / 游戏日志 / 提示）。 */
  async function subscribeCoreEvents() {
    if (!isTauri || eventsBound) return
    eventsBound = true
    try {
      // 走 Channel（IPC 回调），不依赖 Tauri 事件总线：后者在本机 Tauri 2.12 + WebView2
      // 上前端收不到任何事件（JS 侧分发函数缺失，Rust emit 成功但回调不触发）。
      const { Channel } = await import('@tauri-apps/api/core')
      const channel = new Channel<string>()
      channel.onmessage = (raw) => {
        let ev: CoreEvent
        try {
          ev = JSON.parse(raw) as CoreEvent
        } catch {
          return
        }
        handleCoreEvent(ev)
      }
      await call('core_event_subscribe', { channel })
    } catch {
      /* 浏览器预览环境没有 Tauri IPC；失败时允许下次 init 重试 */
      eventsBound = false
      return
    }

    // 窗口在后台时系统会把定时器节流到很低的频率，进度条会看起来「卡住」；
    // 回到前台 / 重新可见时立刻把积压的进度补写一次（下载本身在内核里未停）。
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return
      flushDownloadProgress()
      void pollRunningOnce()
    })
    window.addEventListener('focus', () => flushDownloadProgress())
  }

  /** 单条内核事件的分发（与传输方式无关，便于测试与后续替换）。 */
  function handleCoreEvent(ev: CoreEvent) {
    {
        if (ev.type === 'DownloadProgress') {
          queueDownloadProgress(ev)
        } else if (ev.type === 'LaunchProgress') {
          // 用户已主动取消：内核补发的事件直接丢弃，避免面板重新弹出
          if (cancelledLaunches.has(ev.instanceId)) return
          const prev = launchStates.value[ev.instanceId]
          setLaunchState({
            instanceId: ev.instanceId,
            // 内核事件只有 instanceId：保留启动入口写入的归属平台与名称
            kind: prev?.kind ?? 'java',
            name: prev?.name,
            stage: ev.stage,
            message: ev.message,
            current: ev.current,
            total: ev.total,
            done: ev.done,
            error: ev.error ?? null,
          })
          // 内核确认游戏窗口已出现后先展示「启动完成」，稍后自动收起面板
          if (ev.done && !ev.error) {
            scheduleLaunchDismiss(ev.instanceId)
            // 启动器可见性：最小化 / 关闭 / 隐藏（游戏退出后的动作走 GameExited）
            void applyLauncherVisibility('after-launch')
          }
          pushLaunchLog(`[启动] ${ev.message}`)
          // 失败事件已经送达：标记本轮结束，避免调用方 catch 再补一次同样的错误状态 / 弹窗
          if (ev.done && ev.error) cancelledLaunches.add(ev.instanceId)
        } else if (ev.type === 'Log') {
          pushLaunchLog(ev.line)
        } else if (ev.type === 'Message') {
          pushLaunchLog(`[${ev.level}] ${ev.text}`)
          if (ev.level === 'error') toast.error(ev.text)
          // 游戏退出 → 重新向内核取运行表（同一实例可能还有别的进程在跑，不能按实例整体删）
          const exit = parseExitMessage(ev.text)
          if (exit) {
            void syncAfterGameExit()
            // 非 0 退出码 → 弹窗展示崩溃日志（用户主动结束进程时跳过）
            if (exit.code !== 0) {
              if (intentionallyKilled.delete(exit.instanceId)) return
              // 启动过程中退出：内核会紧接着发「启动失败」事件，交给它展示，避免双弹窗
              window.setTimeout(() => {
                const progress = launchStates.value[exit.instanceId]
                if (progress && progress.done && progress.error) return
                void loadCrashReport(exit.instanceId, exit.code)
              }, 300)
            }
          }
        } else if (ev.type === 'GameExited') {
          // 结构化退出事件：同步运行表 + 全部进程都退出后才执行「游戏退出后」可见性策略
          void syncAfterGameExit()
        }
    }
  }

  async function init() {
    // 先判断运行环境：浏览器预览没有内核，后续 kv/命令读取失败时仍要能正确降级。
    browserMode.value = !('__TAURI_INTERNALS__' in window)
    // 会话 / 账户是首页最先要显示的数据：立即并行拉起，不等主题读取与版本探测，
    // 否则头像和用户名要等几百毫秒才出现（刷新时肉眼可见地闪一下）。
    const sessionBoot = Promise.allSettled([restoreSession(), loadAccounts(), loadAuthServers()])
    let savedTheme: string | null = null
    try {
      savedTheme = await kvGet('theme')
    } catch {
      /* 浏览器预览环境没有内核 KV */
    }
    applyTheme(
      savedTheme === 'light' || savedTheme === 'dark' || savedTheme === 'system' ? savedTheme : 'system',
      false,
    )
    initError.value = null

    // 内核事件订阅（下载进度 / 启动日志），失败不影响启动
    void subscribeCoreEvents()
    // 启动时查一次运行态：上一会话遗留的游戏进程仍在跑时要能立刻反映出来。
    // 没有运行中实例就不会留下常驻定时器（空闲期零轮询）。
    void refreshRunningInstances()

    // 版本信息：启动器版本来自 Tauri 运行时，内核版本来自内核命令
    try {
      const { getVersion } = await import('@tauri-apps/api/app')
      appVersion.value = (await getVersion()) || APP_VERSION_FALLBACK
    } catch {
      /* 浏览器预览环境：保留基线值 */
    }
    try {
      coreVersion.value = await call<string>('get_core_version')
    } catch {
      /* 预览环境无内核 */
    }

    // 逐段容错：任何一段失败都不应把启动器卡死。
    // 关键：本地数据与网络清单并行加载。版本清单是最慢一段（走网络，最坏要等超时），
    // 串行会让账户 / 实例 / 设置全部排在它后面，整页数据要等很久才出来。
    await Promise.allSettled([
      refreshInstances(),
      // 基岩版本状态首屏就要定下来（主按钮靠它决定「启动」还是「下载」）
      refreshBedrock(),
      sessionBoot,
      kvGet('login-mode').then((savedMode) => {
        if (savedMode === 'official' || savedMode === 'third' || savedMode === 'offline') {
          loginMode.value = savedMode
        }
      }),
      kvGet('selected-instance').then((savedId) => {
        if (savedId) selectedInstanceId.value = savedId
      }),
      call<string>('get_minecraft_dir').then((dir) => {
        minecraftDir.value = dir
      }),
      call<string | null>('detect_official_minecraft').then((path) => {
        officialFolderPath.value = path ?? ''
      }),
      loadAddedFolders(),
      loadFolderNames(),
      refreshInstanceUis(),
      loadSettings(),
      loadQuickPlayTarget(),
      loadRooms(),
    ])
    if (!officialFolderPath.value && selectedFolderId.value === 'official') {
      selectedFolderId.value = 'current'
    }
    ready.value = true
    // 基岩实例清单要扫每个实例的目录与存档挂载，比首屏其它数据慢一档；
    // 首页主按钮只看「本机有没有基岩版」，所以不必让它等首屏。
    void refreshBedrockInstances()
    // 首屏不需要等这两段：版本清单与公告都走网络，最坏要等超时；
    // 让界面先可用，再在后台补齐（公告弹窗、下载页数据晚一点出现没关系）。
    void loadVersions()
    void pullAnnouncements().then((list) => {
      pendingAnnouncements.value = list
    })
    void call<{ currentVersion: string; stagedVersion: string }>('update_status')
      .then((s) => {
        stagedVersion.value = s.stagedVersion
        if (s.stagedVersion) {
          updateState.value = 'staged'
          // 上次已静默下载好的更新：拉一次清单拿到版本说明，然后弹出「更新 / 取消」
          window.setTimeout(() => {
            if (updateState.value === 'staged' && !updatePrompt.value) void checkForUpdates(true)
          }, 1200)
        }
      })
      .catch(() => {
        /* 浏览器预览没有更新命令 */
      })
    scheduleSilentUpdateCheck()
  }

  /* ----------------------------- 自动更新流程 ----------------------------- */

  const UPDATE_POLL_MS = 15 * 60 * 1000
  const UPDATE_FOCUS_GAP_MS = 5 * 60 * 1000
  let updatePollTimer: number | null = null
  let updateFocusBound = false
  let lastUpdateCheckAt = 0

  function maybePeriodicUpdateCheck() {
    if (!settings.value.autoUpdate) return
    if (document.visibilityState === 'hidden') return
    if (updateState.value === 'checking' || updateState.value === 'downloading') return
    void checkForUpdates(true)
  }

  function onUpdateWindowFocus() {
    if (Date.now() - lastUpdateCheckAt < UPDATE_FOCUS_GAP_MS) return
    maybePeriodicUpdateCheck()
  }

  /**
   * 启动后延迟静默检查更新（自动检查开启时；延迟避免抢占启动带宽），
   * 运行期间每 15 分钟静默检查一次，窗口从后台回到前台（距上次 > 5 分钟）
   * 也会补查一次，这样启动器一直开着也能发现上游更新并后台静默下载。
   */
  function scheduleSilentUpdateCheck() {
    if (!isTauri) return
    // 开发模式不自动检查：HMR 会让页面上下文重建，Rust 侧还在跑的请求回来时
    // 找不到旧回调，控制台会刷 "Couldn't find callback id"。手动点检查更新仍可用。
    if (import.meta.env.DEV) return
    setTimeout(() => {
      if (settings.value.autoUpdate) void checkForUpdates(true)
    }, 30_000)
    if (updatePollTimer === null) {
      updatePollTimer = window.setInterval(maybePeriodicUpdateCheck, UPDATE_POLL_MS)
    }
    if (!updateFocusBound) {
      updateFocusBound = true
      window.addEventListener('focus', onUpdateWindowFocus)
    }
  }

  /**
   * 本机装的是哪个通道的启动器：版本号带预发布后缀（`0.1.0-beta.5` / `-dev.2`）算测试版。
   * 更新通道默认跟着它走，用户手动选过（updateChannelManual）才按手动值。
   */
  const installedChannel = computed<'release' | 'dev'>(() => (/-/.test(appVersion.value) ? 'dev' : 'release'))

  /** 设置页下拉的当前值：没手选过就显示「跟随当前版本」。 */
  const updateChannelPref = computed<UpdateChannel>(() => {
    const extras = readExtras(settings.value)
    return extras.updateChannelManual ? extras.updateChannel : 'auto'
  })

  /** 实际用于检查更新的通道（auto = 跟随 installedChannel）。 */
  const effectiveUpdateChannel = computed<'release' | 'dev'>(() => {
    const pref = updateChannelPref.value
    return pref === 'release' || pref === 'dev' ? pref : installedChannel.value
  })

  /**
   * 检查更新：按设置里的渠道 / 更新源 / 自建与 R2 地址调用 `update_check`。
   * silent 时无更新不打扰；发现新版本时按「自动后台下载」设置走无痕流程，
   * 未开启自动下载且允许弹窗时才弹「发现新版本」。
   */
  async function checkForUpdates(silent = false) {
    if (!isTauri) {
      if (!silent) toast.info('浏览器预览不支持检查更新，请在桌面端操作')
      return
    }
    if (updateState.value === 'checking' || updateState.value === 'downloading') return
    lastUpdateCheckAt = Date.now()
    updateState.value = 'checking'
    updateError.value = null
    const extras = readExtras(settings.value)
    const channel = effectiveUpdateChannel.value
    try {
      const result = await call<UpdateCheckResult>('update_check', {
        channel,
        source: extras.updateSource,
        // 节点地址由前端常量给出，不再读用户输入的地址（界面只显示节点名）
        selfBase: UPDATE_NODE_BASES.self,
        r2Base: UPDATE_NODE_BASES.r2,
      })
      updateInfo.value = result
      stagedVersion.value = result.stagedVersion
      if (result.status === 'staged') {
        updateState.value = 'staged'
        // 已下载完成 / 上次取消后再次启动：弹出「更新 / 取消」；同一个版本本次运行取消过就不再自动弹，
        // 但用户主动点「检查更新」时仍然展示
        const version = result.entry?.version ?? result.stagedVersion ?? ''
        if (version && (!silent || dismissedUpdateVersion.value !== version)) {
          updatePrompt.value = true
        }
      } else if (result.status === 'available') {
        updateState.value = 'idle'
        if (extras.autoDownloadUpdate) {
          // 无痕：后台静默下载，完成后弹「更新 / 取消」，不再往任务面板里塞一条下载任务
          void downloadUpdate(true)
        } else if (
          (extras.showUpdateDialog || !silent) &&
          (!silent || dismissedUpdateVersion.value !== result.entry.version)
        ) {
          updatePrompt.value = true
        }
      } else {
        updateState.value = 'idle'
        if (!silent) toast.success(`当前已是最新版本（${result.currentVersion}）`)
      }
    } catch (e) {
      updateState.value = 'idle'
      const message = (e as Error).message
      updateError.value = message
      // 「所有源都没有该渠道的版本」是正常情况（例如正式版还没发布），不是检查失败：
      // 以前统一弹红色警告，用户会以为网络或配置坏了。
      const noRelease = /没有可用的更新版本|还没有.{0,6}渠道的发布|清单中没有/.test(message)
      if (noRelease) {
        if (!silent) {
          const channelLabel = channel === 'dev' ? '测试版' : '正式版'
          toast.info(`当前${channelLabel}渠道暂无新的更新包`)
        }
      } else if (!silent) {
        toast.warning(`检查更新失败：${message}`)
      }
    }
  }

  /**
   * 下载更新包并暂存。
   *
   * 无痕：使用 `update-silent-` 前缀任务 id，不登记到任务面板；下载完成后不自动重启，
   * 而是打开「更新 / 取消」弹窗（取消则保留暂存包，下次启动再提示）。
   */
  async function downloadUpdate(silent = false): Promise<boolean> {
    const entry = updateInfo.value?.entry
    // preferred* 由内核算好（exe 优先、ZIP 回退），前端只负责展示与调用
    if (!entry?.version || !entry.preferredDownloadUrl) return false
    if (updateState.value === 'downloading') return false
    updateState.value = 'downloading'
    updateError.value = null
    const taskId = `update-silent-${Date.now()}`
    try {
      await call<string>('update_download', { entry, taskId })
      stagedVersion.value = entry.version
      updateState.value = 'staged'
      if (dismissedUpdateVersion.value !== entry.version) updatePrompt.value = true
      return true
    } catch (e) {
      const message = (e as Error).message
      updateState.value = 'idle'
      updateError.value = message
      if (silent) {
        // 后台静默下载失败不打断当前操作，仅提示一次；手动检查时可重试
        toast.warning(`更新下载失败：${message}`)
      } else {
        updatePrompt.value = false
        showErrorDialog('更新下载失败', message)
      }
      return false
    }
  }

  /** 立即换身重启到新版本（成功后当前进程退出）。 */
  async function applyUpdateRestart(): Promise<boolean> {
    try {
      await call('update_apply_restart')
      return true
    } catch (e) {
      showErrorDialog('应用更新失败', e)
      return false
    }
  }

  /**
   * 弹窗主按钮「更新」：已暂存就直接换身重启；未下载则先静默下载，完成后自动重启。
   */
  async function downloadUpdateNow() {
    if (updateState.value === 'downloading') return
    if (updateState.value !== 'staged') {
      const ok = await downloadUpdate(false)
      if (!ok) return
    }
    await applyUpdateRestart()
  }

  async function updatePromptPrimaryAction() {
    await downloadUpdateNow()
  }

  function dismissUpdatePrompt() {
    updatePrompt.value = false
    const version = updateInfo.value?.entry?.version ?? stagedVersion.value
    if (version) dismissedUpdateVersion.value = version
  }

  async function loadVersions(force = false) {
    versionsLoading.value = true
    versionsError.value = null
    try {
      // 后台 20s 单候选超时 + 本地缓存兜底已经能防挂死，这里再兜一层：
      // 任何情况下 30s 内必须给出结果或错误态，不能让下载页一直转圈。
      const manifest = await Promise.race([
        call<{ latest: { release: string; snapshot: string }; versions: VersionEntry[] }>(
          'fetch_minecraft_manifest',
          { force },
        ),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('版本清单拉取超时，请点刷新重试')), 30_000),
        ),
      ])
      versions.value = manifest.versions
    } catch (e) {
      versionsError.value = (e as Error).message
    } finally {
      versionsLoading.value = false
    }
  }

  async function refreshInstances() {
    const list = await call<GameInstance[]>('get_instances')
    // 基岩版实例存在同一个目录里（kind=bedrock），Java 侧一律看不到它们，
    // 否则两个平台的实例会混在一张列表里。
    const javaOnly = Array.isArray(list) ? list.filter((i) => i.kind !== 'bedrock') : []
    // 数据未变化就不替换引用，避免账户区刷新时整页列表无意义重渲染。
    // 用轻量签名比对（id/name/version/loader/最后游玩）代替两次 JSON.stringify：
    // 实例多时 stringify 整个对象是纯开销，而且会随字段增多线性变慢。
    if (!Array.isArray(list)) return
    const sig = (arr: GameInstance[]) =>
      arr
        .map(
          (i) =>
            `${i.id}|${i.name}|${i.version}|${i.loader ?? ''}|${i.versionId ?? ''}|${i.lastPlayedAt ?? ''}|${i.playtimeSecs}`,
        )
        .join('\n')
    if (sig(javaOnly) !== sig(instances.value)) instances.value = javaOnly
  }

  async function createInstance(
    name: string,
    version: string,
    loader?: string,
    loaderVersion?: string,
  ): Promise<GameInstance> {
    const inst = await call<GameInstance>('create_instance', {
      name,
      version,
      loader: loader ?? null,
      loaderVersion: loaderVersion ?? null,
    })
    // 内核把它记在 .pending（安装中）：原版 + 加载器 + 前置 API 全部装完、
    // install_instance 收尾转正后实例才会出现在列表里。这里不能提前塞进
    // instances.value，否则下载到一半就能被选中 / 启动。
    return inst
  }

  async function deleteInstance(id: string) {
    // 启动中 / 运行中不让删：内核会再校验一次正在运行的进程，前端先给明确提示
    const ls = launchStates.value[id]
    if (ls && !ls.done) throw new Error('该版本正在启动中，请先取消启动再删除')
    await call('delete_instance', { id })
    instances.value = instances.value.filter((i) => i.id !== id)
    // 清理只属于这个实例的本地状态，避免残留脏数据（同名新实例继承旧设置 / 收藏夹）
    try {
      await call('kv_remove', { key: `instance-settings:${id}` })
    } catch {
      /* 没有该设置或预览环境：忽略 */
    }
    if (instanceSettings.value[id]) {
      const next = { ...instanceSettings.value }
      delete next[id]
      instanceSettings.value = next
    }
    if (instanceUiMap.value[id]) {
      const next = { ...instanceUiMap.value }
      delete next[id]
      instanceUiMap.value = next
      void saveInstanceUiMap(next)
    }
    cancelledLaunches.delete(id)
    dismissLaunch(id)
    runningInstances.value = runningInstances.value.filter((r) => r.instanceId !== id)
    if (selectedInstanceId.value === id) {
      const nextId = instances.value[0]?.id ?? ''
      selectedInstanceId.value = nextId
      try {
        await call('kv_set', { key: 'selected-instance', value: nextId })
      } catch {
        /* 忽略 */
      }
    }
  }

  /**
   * 修改版本名：走内核真实重命名（版本文件夹、<名>.json/.jar/-natives 一起改名），
   * 成功后用内核返回的最新描述替换列表项。旧版只把别名写在本地 KV，这里顺手清掉。
   */
  async function renameInstance(id: string, name: string): Promise<GameInstance> {
    const updated = await call<GameInstance>('rename_instance', { id, name })
    instances.value = instances.value.map((i) => (i.id === id ? updated : i))
    if (instanceUiMap.value[id]?.alias) {
      const next = { ...instanceUiMap.value, [id]: { ...instanceUiMap.value[id], alias: '' } }
      instanceUiMap.value = next
      void saveInstanceUiMap(next)
    }
    return updated
  }

  /** 启动实例：内核拉起进程，进度由 LaunchProgress 事件驱动（等待游戏窗口出现为止）。 */
  async function launchInstance(id: string): Promise<LaunchResult | null> {
    const inst = instances.value.find((i) => i.id === id)
    if (!inst) return null
    pushLaunchLog(`正在启动 ${inst.name}…`)
    // 清掉上一次取消的标记，避免本次进度事件被误丢弃
    cancelledLaunches.delete(id)
    setLaunchState({
      instanceId: id,
      kind: 'java',
      name: inst.name,
      stage: 'prepare',
      message: '准备启动实例',
      current: 0,
      total: 9,
      done: false,
      error: null,
    })
    try {
      // 进程往往是「先出现、窗口后出现」：1s 轮询确保面板不会长时间停在启动中
      startLaunchPoll(id)
      // 内核在游戏窗口出现（或兜底超时）后才返回，期间由轮询 / 事件流推进进度
      const outcome = await call<LaunchOutcome>('launch_instance', { id })
      stopLaunchPoll(id)
      // 同一实例可以多开：按 pid 记账，不能清掉该实例其他仍在跑的进程
      runningInstances.value = [
        ...runningInstances.value.filter((r) => r.pid !== outcome.pid),
        { instanceId: id, pid: outcome.pid },
      ]
      // 有游戏在跑了：这时才需要开启运行态兜底轮询
      syncRunningPoll()
      // 进程可能在窗口标记出现前就已退出（退出码 0 正常收尾）：立刻对一次真实运行表，避免残留假运行态
      void pollRunningOnce()
      // 事件丢失时兜底标记完成，避免进度面板一直停在“启动中”
      const state = launchStates.value[id]
      if (state && !state.done) {
        patchLaunchState(id, {
          stage: 'window',
          message: '已启动游戏',
          current: 9,
          done: true,
          error: null,
        })
        scheduleLaunchDismiss(id)
      }
      // 内核回写游玩时长，刷新列表让首页显示最新状态
      void refreshInstances().catch(() => {})
      return { ok: true, pid: outcome.pid }
    } catch (e) {
      stopLaunchPoll(id)
      const message = (e as Error).message
      // 用户主动取消不算失败：面板已由 stopInstance 收起
      if (cancelledLaunches.has(id)) return { ok: false, cancelled: true, error: message }
      pushLaunchLog(`启动失败：${message}`)
      patchLaunchState(id, {
        stage: 'failed',
        message: '启动失败',
        done: true,
        error: message,
      })
      cancelledLaunches.add(id)
      return { ok: false, error: message }
    }
  }

  /** 关闭启动进度（失败弹窗关闭 / 取消启动后调用）：不传 id 时收起当前展示的那一个。 */
  function dismissLaunch(id?: string) {
    const target = id ?? launchProgress.value?.instanceId
    if (!target) return
    stopLaunchPoll(target)
    const timer = launchDismissTimers.get(target)
    if (timer !== undefined) {
      clearTimeout(timer)
      launchDismissTimers.delete(target)
    }
    clearLaunchState(target)
  }

  /** 每个实例的「启动完成自动收起」定时器（多开时各自独立）。 */
  const launchDismissTimers = new Map<string, ReturnType<typeof setTimeout>>()

  /**
   * 启动成功收尾：只有内核确认游戏进程已拉起（拿到 pid）后才会走到这里。
   * 面板先停留展示「启动完成」，约 2 秒后自动收起。
   */
  function scheduleLaunchDismiss(id: string) {
    const existing = launchDismissTimers.get(id)
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      launchDismissTimers.delete(id)
      const state = launchStates.value[id]
      if (state?.done && !state.error) clearLaunchState(id)
    }, 2000)
    launchDismissTimers.set(id, timer)
  }

  /** 结束实例进程。 */
  async function killInstance(id: string): Promise<boolean> {
    try {
      const ok = await call<boolean>('kill_instance', { id })
      if (ok) {
        intentionallyKilled.add(id)
        // 启动等待期被结束：屏蔽内核随后补发的「游戏在启动过程中退出」失败事件
        const state = launchStates.value[id]
        if (state && !state.done) {
          cancelledLaunches.add(id)
        }
        runningInstances.value = runningInstances.value.filter((r) => r.instanceId !== id)
        pushLaunchLog('已请求结束游戏进程')
      }
      return ok
    } catch (e) {
      toast.error(`结束进程失败：${(e as Error).message}`)
      return false
    }
  }

  /**
   * 结束游戏（首页右下角停止按钮）：用户点它就是要把游戏停掉，不给「无法取消」这种推脱。
   *
   * 内核 `cancel_launch` = 让启动代数失效 + 杀掉已拉起进程，返回值只表示**是否真杀到了进程**：
   *   · 启动中（进程还没 spawn）点它 → 返回 false 是正常的，代数失效后启动流程会在下一个
   *     检查点中止，这就算取消成功，必须按「已取消启动」提示；
   *   · 进程已拉起 → 返回 true；
   *   · 返回 false 且界面认为在跑（轮询表还没刷新）→ 再补一刀 `kill_instance` 双保险。
   */
  async function stopInstance(id: string): Promise<boolean> {
    const launching = !!launchStates.value[id] && !launchStates.value[id].done
    if (launching) {
      // 先收起进度面板并屏蔽内核补发的事件，再请求内核取消
      cancelledLaunches.add(id)
      dismissLaunch(id)
      pushLaunchLog('已请求结束游戏进程')
    }
    try {
      const cancelled = await call<boolean>('cancel_launch', { id }).catch(() => false)
      // 代数已失效但没杀到进程时，再直接杀一次：多开 / 残留句柄的情况也兜住
      const killed = cancelled
        ? false
        : await call<boolean>('kill_instance', { id }).catch(() => false)
      const ended = cancelled || killed
      if (killed) pushLaunchLog('启动已结束，直接结束残留进程')
      if (ended) {
        intentionallyKilled.add(id)
        runningInstances.value = runningInstances.value.filter((r) => r.instanceId !== id)
      }
      if (launching) {
        // 代数失效 = 启动流程必然中止，这里就是成功取消，不再看返回值
        toast.success('已取消启动')
        void refreshRunningInstances()
        return true
      }
      if (ended) {
        toast.success('已结束游戏进程')
        void refreshRunningInstances()
        return true
      }
      // 没在启动、也没杀到进程：如实说「没有正在运行的游戏」，并回查运行表纠正假状态
      toast.info('当前没有正在运行的游戏')
      void refreshRunningInstances()
      return false
    } catch (e) {
      toast.error(`结束游戏失败：${(e as Error).message}`)
      return false
    }
  }

  /** 刷新运行中列表（任务页进入时调用）。 */
  async function refreshRunningInstances() {
    try {
      runningInstances.value = await call<RunningGame[]>('running_instances')
    } catch {
      runningInstances.value = []
    }
    syncRunningPoll()
  }

  /** 游戏退出后的同步：向内核取真实运行表；全部进程都退出后才执行「游戏退出后」策略。
   *  同一实例多开时，单个进程退出不代表该实例结束，不能按实例整体清空。 */
  async function syncAfterGameExit() {
    await refreshRunningInstances()
    if (runningInstances.value.length === 0) void applyLauncherVisibility('on-game-exit')
  }

  /* --------------------------- 运行状态轮询兜底 ---------------------------
   * 事件（LaunchProgress / GameExited）现在走内核 → 壳层 Channel，能实时到达；
   * 轮询只作为「进程没了但事件丢了」的兜底，并且只在真的有游戏在跑时才开：
   *   - 空闲（没有运行中实例）时定时器根本不存在，零唤醒、零 IPC；
   *   - 有游戏在跑时 3s 查一次；窗口在后台就跳过这一拍（没必要唤起进程扫描）。
   */

  const RUNNING_POLL_MS = 3000
  let runningPollTimer: ReturnType<typeof setInterval> | null = null

  async function pollRunningOnce(): Promise<void> {
    if (!isTauri) return
    let list: RunningGame[]
    try {
      list = await call<RunningGame[]>('running_instances')
    } catch {
      return
    }
    const before = runningInstances.value
    const stillRunning = (id: string) => list.some((r) => r.instanceId === id)

    // 启动中：进程已拉起 → 面板改成「已拉起，等待游戏窗口」，
    // 成功与否仍由内核返回（进程起来后秒退的情况不会被误报成功）。
    // 多开时可能有多个实例同时处于启动中，逐个更新。
    for (const state of Object.values(launchStates.value)) {
      if (
        !state.done &&
        !cancelledLaunches.has(state.instanceId) &&
        stillRunning(state.instanceId) &&
        state.stage !== 'spawn'
      ) {
        patchLaunchState(state.instanceId, {
          stage: 'spawn',
          message: '游戏进程已拉起，等待窗口出现',
        })
        pushLaunchLog(`[启动] ${state.instanceId} 进程已拉起`)
      }
    }

    // 运行中 → 已消失：玩家自己在游戏里退出（主动结束的不再重复提示）
    // 多开时同一实例可能有多条进程记录，按实例去重，只提示 / 触发一次
    const goneIds = new Set(
      before
        .filter((r) => !stillRunning(r.instanceId))
        .map((r) => r.instanceId),
    )
    runningInstances.value = list
    for (const id of goneIds) {
      if (intentionallyKilled.delete(id)) continue
      if (cancelledLaunches.delete(id)) continue
      pushLaunchLog(`[启动] ${id} 已退出`)
      void applyLauncherVisibility('on-game-exit')
    }
    syncRunningPoll()
  }

  /** 按「是否有运行中的游戏」开关轮询（幂等，可在任意状态变化后调用）。 */
  function syncRunningPoll() {
    if (!isTauri) return
    if (runningInstances.value.length === 0) {
      if (runningPollTimer !== null) {
        clearInterval(runningPollTimer)
        runningPollTimer = null
      }
      return
    }
    if (runningPollTimer !== null) return
    runningPollTimer = setInterval(() => {
      if (runningInstances.value.length === 0) {
        syncRunningPoll()
        return
      }
      // 后台窗口不查进程：定时器节流得厉害，查了也没人看
      if (document.hidden) return
      void pollRunningOnce()
    }, RUNNING_POLL_MS)
  }

  /** 启动期低频确认（1.5s）：内核返回前先让面板显示「进程已拉起」。多开时共用一个定时器。 */
  let launchPollTimer: ReturnType<typeof setInterval> | null = null
  /** 正在等待内核返回的实例（多开时可能同时有多个）。 */
  const launchPollingIds = new Set<string>()
  function startLaunchPoll(id: string) {
    launchPollingIds.add(id)
    if (launchPollTimer !== null) return
    launchPollTimer = setInterval(() => {
      let any = false
      for (const pollId of launchPollingIds) {
        const state = launchStates.value[pollId]
        // 面板已收起 / 已结束 / 已取消：这一路停止轮询
        if (!state || state.done || cancelledLaunches.has(pollId)) {
          launchPollingIds.delete(pollId)
          continue
        }
        any = true
      }
      if (!any) {
        stopLaunchPoll()
        return
      }
      void pollRunningOnce()
    }, 1500)
  }
  function stopLaunchPoll(id?: string) {
    if (id) launchPollingIds.delete(id)
    if (!id || launchPollingIds.size === 0) {
      launchPollingIds.clear()
      if (launchPollTimer !== null) {
        clearInterval(launchPollTimer)
        launchPollTimer = null
      }
    }
  }

  /* ------------------------------- 安装版本 ------------------------------- */

  /**
   * 把版本加入安装队列（同版本重复点击不会重复入队）。
   *
   * 为什么要排队而不是并行：内核安装器写入的是**共享**的 `libraries/`、`assets/`
   * 与版本目录，两个版本同时安装会互相覆盖同一批文件（.part 临时文件与原子改名竞争），
   * 进度任务 id 也只有 `install:libraries` / `install:assets` 一套，并行会把两组数字混在一起。
   * 所以这里串行执行，但允许用户连续排队多个版本，队列可见、可取消。
   */
  function enqueueInstall(
    id: string,
    meta?: {
      name?: string
      loader?: string
      loaderVersion?: string
      modApi?: { api: 'fabric-api' | 'qsl'; version?: string }
    },
  ): { status: 'running' | 'queued' | 'duplicate'; position: number } {
    if (runningJob.value?.versionId === id) return { status: 'running', position: 0 }
    const existing = installQueue.value.findIndex((j) => j.versionId === id)
    if (existing >= 0) return { status: 'duplicate', position: existing + 1 }

    const job: InstallJob = {
      key: `install-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      versionId: id,
      label: meta?.name?.trim() || id,
      loader: meta?.loader,
      loaderVersion: meta?.loaderVersion,
      modApi: meta?.modApi,
    }
    installQueue.value = [...installQueue.value, job]
    const status = runningJob.value ? 'queued' : 'running'
    void pumpInstallQueue()
    return { status, position: installQueue.value.length }
  }

  /** 依次执行安装队列：一次只跑一个版本安装，跑完自动接下一个。 */
  async function pumpInstallQueue() {
    if (runningJob.value) return
    while (installQueue.value.length > 0) {
      const job = installQueue.value[0]
      installQueue.value = installQueue.value.slice(1)
      runningJob.value = job
      try {
        const ok = await runInstallJob(job)
        if (ok) {
          // 实例列表先刷新好，再把「完成提示 + 回首页 / 清空任务」一次性收尾：
          // 不再在下载进度刚满时就提前跳首页，也不会出现提示比回首页晚一截的情况。
          await refreshInstances().catch(() => {})
          finishDownloadTasks('done', { message: `已完成 ${job.label} 的安装` })
        }
      } finally {
        runningJob.value = null
      }
    }
  }

  /**
   * 执行单个版本的安装（全部交给内核安装器）：
   *   1. 建立实例（记录加载器与加载器版本，内核会自动给同名实例编号 (1)(2)(3)）
   *   2. `install_instance` 下载版本 JSON / 客户端 / 依赖库 / 资源并解压 natives
   *   3. 可选安装前置 API（Fabric API / QSL）
   * 进度经 `core-event` 实时写入 downloadState，任务管理页可见。
   */
  async function runInstallJob(job: InstallJob): Promise<boolean> {
    const seq = ++installJobSeq
    const label = job.label
    installing.value = job.versionId
    installError.value = null
    installFailure.value = null
    cancelRequested.value = false
    setPrepareRow(label)
    startStallWatch(seq, label)

    /** 本次任务新建的实例：安装失败/取消时它没有 jar，留着只会是个点不动的空壳。 */
    let createdId: string | null = null

    try {
      const loader = job.loader ?? 'vanilla'
      // 实例先以「安装中」登记（内核 .pending）：在 install_instance 全部成功后转正之前，
      // 它不会出现在实例列表里，也就不能被选中 / 启动。
      const inst = await createInstance(label, job.versionId, loader, job.loaderVersion)
      createdId = inst.id
      // 前置 API 先装进实例版本文件夹，最后才装游戏本体：
      // install_instance 把原版 + 加载器 + 依赖库 + 资源 + natives 全部装完才会转正，
      // 所以「原版 + 加载器 + API」是一个完整任务，缺任何一段都不算完成。
      if (job.modApi) {
        await call('install_mod_api', {
          instanceId: inst.id,
          api: job.modApi.api,
          mcVersion: job.versionId,
          version: job.modApi.version ?? null,
        })
      }
      await call<InstallResult>('install_instance', { id: inst.id })
      if (seq !== installJobSeq) return false
      // 不在这里收尾：等 pumpInstallQueue 刷新完实例列表后再统一提示 + 清任务 + 回首页
      return true
    } catch (e) {
      stopStallWatch()
      const message = cancelRequested.value ? '下载已取消' : (e as Error).message
      // 回滚：删掉尚未完成的实例（内核会清掉 pending 描述与版本文件夹；共享 libraries/assets 保留）
      if (createdId) {
        try {
          await call('delete_instance', { id: createdId })
          await refreshInstances()
          if (selectedInstanceId.value === createdId) selectedInstanceId.value = ''
        } catch {
          // 删除失败不掩盖原始错误
        }
      }
      // 看门狗已经收尾过的旧任务：不再改写界面状态
      if (seq !== installJobSeq) return false
      finishDownloadTasks('failed')
      installError.value = message
      if (!cancelRequested.value) reportInstallFailure(label, message)
      return false
    } finally {
      if (seq === installJobSeq) {
        stopStallWatch()
        installing.value = null
      }
    }
  }

  /** 取消排队中的某个版本安装；不传则清空整个队列。返回清掉的条数。 */
  function cancelQueuedInstall(versionId?: string): number {
    if (!versionId) {
      const cleared = installQueue.value.length
      installQueue.value = []
      return cleared
    }
    const before = installQueue.value.length
    installQueue.value = installQueue.value.filter((j) => j.versionId !== versionId)
    return before - installQueue.value.length
  }

  /** 取消当前下载任务：内核检测到取消标记后中止并清理临时文件。 */
  async function cancelDownload() {
    if (!downloadActive.value) return
    cancelRequested.value = true
    try {
      await call('cancel_download')
    } catch (e) {
      toast.error(`取消下载失败：${(e as Error).message}`)
    }
    // 取消后任务条目一并清掉：内核已中止，留着这些「下载中」的行只会一直挂在
    // 任务页上点不动（用户反馈的就是这个「取消不掉、清不掉」）。
    dropAllDownloadTasks()
  }

  /** 取消 / 失败之后把任务页彻底清干净（任务行 + 错误卡片 + 取消标记）。 */
  function clearDownloadResult() {
    dropAllDownloadTasks()
    installError.value = null
    cancelRequested.value = false
    dismissInstallFailure()
  }

  /** 把整个任务列表清空（取消 / 放弃后使用）。 */
  function dropAllDownloadTasks() {
    if (progressTimer !== null) {
      clearTimeout(progressTimer)
      progressTimer = null
    }
    pendingProgress.clear()
    const ds = downloadState.value
    for (const t of ds.tasks) cancelledTaskIds.add(t.id)
    if (prepareTaskId) cancelledTaskIds.add(prepareTaskId)
    prepareTaskId = null
    openSingleTaskIds.clear()
    exclusiveDownloadActive = false
    autoHomePending = false
    downloadState.value = { ...ds, tasks: [], active: 0, pending: 0, failed: 0, done: 0, finished: true }
    stopStallWatch()
    stopSpeedSampling()
    parallelWindow.value = 0
  }

  /**
   * 取消单个任务组（任务页每一行后面的「取消」）：
   * 内核把这一组后续文件跳过，界面立刻把这行移出列表，其余任务继续。
   */
  async function cancelTask(taskId: string) {
    try {
      await call('cancel_task', { taskId })
    } catch (e) {
      toast.error(`取消该任务失败：${(e as Error).message}`)
      return
    }
    // 取消是用户在任务页里主动做的，别让「下载完成自动回首页」把结果盖掉
    suppressAutoHome = true
    cancelledTaskIds.add(taskId)
    const ds = downloadState.value
    downloadState.value = { ...ds, tasks: ds.tasks.filter((t) => t.id !== taskId) }
    recomputeDownloadState()
  }

  /** 拉取版本 JSON（含 client / server 下载地址）。 */
  async function fetchVersionJson(id: string): Promise<VersionJson> {
    const entry = versions.value.find((v) => v.id === id)
    if (!entry) throw new Error('版本不存在')
    const raw = await call<string>('fetch_json', { url: entry.url })
    return JSON.parse(raw) as VersionJson
  }

  /**
   * 解析客户端 jar 下载信息。
   * 加载器版本（Fabric / Forge / NeoForge / Quilt）的版本 JSON 没有 downloads.client，
   * 此时回退到 inheritsFrom 指向的原版版本，取其 client jar（内容与游戏用的一致）。
   */
  async function resolveClientJar(
    id: string,
  ): Promise<{ url: string; sha1: string; name: string; versionId: string }> {
    const json = await fetchVersionJson(id)
    const client = json.downloads?.client
    if (client) return { url: client.url, sha1: client.sha1, name: `${id}.jar`, versionId: id }
    const base = json.inheritsFrom
    if (base) {
      const baseClient = (await fetchVersionJson(base)).downloads?.client
      if (baseClient) {
        return { url: baseClient.url, sha1: baseClient.sha1, name: `${base}.jar`, versionId: base }
      }
    }
    throw new Error('该版本没有可保存的客户端 jar')
  }

  /**
   * 另存为：选位置保存客户端 jar。
   * 对话框取消返回 null；成功返回保存路径（绝对路径，内核 join 语义下可直接落盘）。
   */
  async function saveVersionClient(id: string): Promise<string | null> {
    const client = await resolveClientJar(id)
    const path = await saveDialog({
      defaultPath: client.name,
      filters: [{ name: 'Minecraft 客户端', extensions: ['jar'] }],
    })
    if (!path) return null
    const taskId = beginDownloadTask(client.name, client.url)
    try {
      await call('download_file', {
        url: client.url,
        dest: path,
        sha1: client.sha1,
        taskId,
        name: client.name,
        versionId: client.versionId,
      })
      settleDownloadTask(taskId, 'done')
      finishDownloadTasks('done', { taskIds: [taskId] })
      return path
    } catch (e) {
      settleDownloadTask(taskId, 'failed', (e as Error).message)
      finishDownloadTasks('failed', { taskIds: [taskId] })
      throw e
    }
  }

  /** 下载服务端 jar 到游戏目录 .minecraft/servers/<id>/server.jar，返回落盘路径。 */
  async function downloadVersionServer(id: string): Promise<string> {
    const json = await fetchVersionJson(id)
    const server = json.downloads?.server
    if (!server) throw new Error('该版本没有提供服务端下载')
    const dest = `.minecraft/servers/${id}/server.jar`
    const taskId = beginDownloadTask(`server-${id}.jar`, server.url)
    try {
      await call('download_file', {
        url: server.url,
        dest,
        sha1: server.sha1,
        taskId,
        name: `server-${id}.jar`,
        // 服务端 jar 同样补 BMCLAPI 入口（/version/<id>/server），官方源经常 502。
        versionId: id,
      })
      settleDownloadTask(taskId, 'done')
      finishDownloadTasks('done', { taskIds: [taskId] })
      return dest
    } catch (e) {
      settleDownloadTask(taskId, 'failed', (e as Error).message)
      finishDownloadTasks('failed', { taskIds: [taskId] })
      throw e
    }
  }

  /* ----------------------------- 加载器版本列表 ----------------------------- */

  interface LoaderVersionsState {
    loading: boolean
    loaded: boolean
    versions: string[]
    error: string | null
  }

  /** 加载器版本列表缓存（key = `loader:mcVersion`），按需展开时拉取。 */
  const loaderVersions = ref<Record<string, LoaderVersionsState>>({})

  /** 前置 API（Fabric API / QSL）版本列表缓存（key = `api:mcVersion`）。 */
  const modApiVersions = ref<Record<string, LoaderVersionsState>>({})

  /** 拉取加载器版本：来源白名单与解析都在内核，前端只拿字符串列表。 */
  const loaderVersionPending = new Map<string, Promise<void>>()
  async function loadLoaderVersions(loader: string, mcVersion: string, force = false) {
    const key = `${loader}:${mcVersion}`
    const st = loaderVersions.value[key]
    // 同 key 正在请求中：等它结束，调用方拿到的就是最终结果（失败后再次调用会重试）
    if (st?.loading) {
      const pending = loaderVersionPending.get(key)
      if (pending) await pending
      return
    }
    // force = 用户点了「重试」：跳过缓存重新拉（包括空列表缓存）
    if (!force && st?.loaded) return
    const task = (async () => {
      loaderVersions.value[key] = { loading: true, loaded: false, versions: [], error: null }
      try {
        const versions = await call<string[]>('loader_versions', { loader, mcVersion })
        loaderVersions.value[key] = { loading: false, loaded: true, versions, error: null }
      } catch (e) {
        loaderVersions.value[key] = {
          loading: false,
          loaded: false,
          versions: [],
          error: (e as Error).message,
        }
      }
    })()
    loaderVersionPending.set(key, task)
    try {
      await task
    } finally {
      loaderVersionPending.delete(key)
    }
  }

  /** 拉取前置 API 版本（Modrinth 来源由内核负责）。 */
  async function loadModApiVersions(api: string, mcVersion: string) {
    const key = `${api}:${mcVersion}`
    const st = modApiVersions.value[key]
    if (st?.loading || st?.loaded) return
    modApiVersions.value[key] = { loading: true, loaded: false, versions: [], error: null }
    try {
      const versions = await call<string[]>('mod_api_versions', { api, mcVersion })
      modApiVersions.value[key] = { loading: false, loaded: true, versions, error: null }
    } catch (e) {
      modApiVersions.value[key] = {
        loading: false,
        loaded: false,
        versions: [],
        error: (e as Error).message,
      }
    }
  }

  /* ------------------------------- 游戏文件夹 ------------------------------- */

  /** 游戏根目录（`.minecraft`）：所有游戏相关文件的根，也是「当前文件夹」的路径。 */
  const minecraftDir = ref('')

  /** 官方启动器 .minecraft 路径：检测到有数据才非空，未检测到就不显示官方文件夹卡片。 */
  const officialFolderPath = ref('')

  /** 用户添加的游戏文件夹（落 kv 'game-folders'；当前/官方文件夹为派生态）。 */
  const addedFolders = ref<StoredFolder[]>([])

  /** 文件夹自定义显示名（落 kv 'game-folder-names'，按文件夹 id 存）。 */
  const folderNames = ref<Record<string, string>>({})

  /** 文件夹版本扫描状态（按文件夹 id 缓存）。 */
  interface FolderScanState {
    loading: boolean
    loaded: boolean
    error: string | null
    items: ScannedVersion[]
  }
  const folderScans = ref<Record<string, FolderScanState>>({})

  async function loadAddedFolders() {
    try {
      const raw = await kvGet('game-folders')
      const parsed = raw ? (JSON.parse(raw) as unknown) : []
      addedFolders.value = Array.isArray(parsed)
        ? parsed.filter(
            (f): f is StoredFolder =>
              !!f &&
              typeof f === 'object' &&
              typeof (f as StoredFolder).path === 'string' &&
              (f as StoredFolder).type === 'added',
          )
        : []
    } catch {
      addedFolders.value = []
    }
  }

  async function persistAddedFolders() {
    await call('kv_set', { key: 'game-folders', value: JSON.stringify(addedFolders.value) })
  }

  async function loadFolderNames() {
    try {
      const raw = await kvGet('game-folder-names')
      const parsed = raw ? (JSON.parse(raw) as unknown) : {}
      folderNames.value =
        parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {}
    } catch {
      folderNames.value = {}
    }
  }

  /** 版本选择页的文件夹列表：当前文件夹 + 官方文件夹（仅检测到）+ 添加的文件夹。 */
  const gameFolders = computed<StoredFolder[]>(() => {
    const list: StoredFolder[] = [
      {
        id: 'current',
        type: 'current',
        path: minecraftDir.value,
      },
    ]
    if (officialFolderPath.value) {
      list.push({ id: 'official', type: 'official', path: officialFolderPath.value })
    }
    list.push(...addedFolders.value)
    return list
  })

  /** 版本选择页当前选中的文件夹（决定内容区显示哪个文件夹的版本）。 */
  const selectedFolderId = ref('current')

  function selectFolder(id: string) {
    selectedFolderId.value = id
    const folder = gameFolders.value.find((f) => f.id === id)
    // 外部文件夹需要扫描版本；当前文件夹的实例列表由内核直接提供
    if (folder && folder.type !== 'current' && folder.path) {
      void scanFolder(id).catch(() => {})
    }
  }

  /** 文件夹展示名：自定义名 > 内置固定名 > 路径末段。 */
  function folderDisplayName(f: StoredFolder): string {
    const custom = folderNames.value[f.id]?.trim()
    if (custom) return custom
    if (f.type === 'current') return '当前文件夹'
    if (f.type === 'official') return '官方文件夹'
    const tail = f.path.split(/[\\/]/).filter(Boolean).pop()
    return tail || f.path || '文件夹'
  }

  /** 重命名文件夹（只改展示名，不动磁盘目录）。 */
  async function renameGameFolder(id: string, name: string) {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('文件夹名称不能为空')
    if (trimmed.length > 30) throw new Error('文件夹名称不能超过 30 个字符')
    folderNames.value = { ...folderNames.value, [id]: trimmed }
    await call('kv_set', {
      key: 'game-folder-names',
      value: JSON.stringify(folderNames.value),
    })
  }

  /** 扫描文件夹里的版本，结果按文件夹 id 缓存；force = 跳过缓存。 */
  async function scanFolder(id: string, force = false): Promise<ScannedVersion[]> {
    const folder = gameFolders.value.find((f) => f.id === id)
    if (!folder || !folder.path) {
      folderScans.value = {
        ...folderScans.value,
        [id]: { loading: false, loaded: true, error: '该文件夹路径不可用', items: [] },
      }
      return []
    }
    const state = folderScans.value[id]
    if (!force && state?.loaded && !state.error) return state.items
    folderScans.value = {
      ...folderScans.value,
      [id]: { loading: true, loaded: false, error: null, items: state?.items ?? [] },
    }
    try {
      const scan = await call<FolderScan>('scan_folder_versions', { path: folder.path })
      // 用户选到父目录时，内核会解析出真正的游戏根目录：顺手修正已添加文件夹的路径
      if (scan.root && scan.root !== folder.path && folder.type === 'added') {
        addedFolders.value = addedFolders.value.map((f) =>
          f.id === folder.id ? { ...f, path: scan.root } : f,
        )
        await persistAddedFolders()
      }
      folderScans.value = {
        ...folderScans.value,
        [id]: { loading: false, loaded: true, error: null, items: scan.versions },
      }
      return scan.versions
    } catch (e) {
      folderScans.value = {
        ...folderScans.value,
        [id]: {
          loading: false,
          loaded: true,
          error: (e as Error).message,
          items: state?.items ?? [],
        },
      }
      throw e
    }
  }

  /** 文件夹里扫描到的版本数（尚未扫描完成时为 null，界面据此隐藏计数）。 */
  function folderVersionCount(id: string): number | null {
    const state = folderScans.value[id]
    return state?.loaded && !state.error ? state.items.length : null
  }

  /** 刷新文件夹：重新扫描版本；当前文件夹同时刷新内核实例列表。 */
  async function refreshGameFolder(id: string): Promise<number> {
    const folder = gameFolders.value.find((f) => f.id === id)
    if (!folder) throw new Error('文件夹不存在')
    const jobs: Array<Promise<unknown>> = [scanFolder(id, true)]
    if (folder.type === 'current') jobs.push(refreshInstances())
    const results = await Promise.allSettled(jobs)
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    if (failed) {
      throw failed.reason instanceof Error ? failed.reason : new Error(String(failed.reason))
    }
    // 当前文件夹的“条目”是内核实例；外部文件夹才是扫描到的版本
    if (folder.type === 'current') return instances.value.length
    return folderVersionCount(id) ?? 0
  }

  /** 清空文件夹（删除版本 / 存档 / 配置等全部内容，文件夹本身保留）。 */
  async function clearGameFolder(id: string): Promise<ClearFolderResult> {
    const folder = gameFolders.value.find((f) => f.id === id)
    if (!folder?.path) throw new Error('该文件夹路径不可用')
    // 当前 `.minecraft` 的实例描述由内核在清空时一并删除；有实例被清理时刷新缓存
    const result = await call<ClearFolderResult>('clear_game_folder', { path: folder.path })
    if (result.instancesRemoved > 0) {
      selectedInstanceId.value = ''
      await refreshInstances().catch(() => {})
    }
    folderScans.value = {
      ...folderScans.value,
      [id]: { loading: false, loaded: true, error: null, items: [] },
    }
    return result
  }

  /** 添加已有文件夹（Tauri 目录对话框；浏览器预览退化为路径输入）。 */
  async function addGameFolder(): Promise<void> {
    let path: string | null = null
    if (isTauri) {
      const picked = await openDialog({ directory: true, multiple: false })
      if (typeof picked === 'string') path = picked
      else if (Array.isArray(picked)) path = picked[0] ?? null
    } else {
      const r = await promptDialog({
        title: '添加已有文件夹',
        message: '预览模式下请手动填写文件夹路径。',
        fields: [{ key: 'path', label: '文件夹路径', placeholder: '例如 D:/Games/.minecraft' }],
        confirmText: '添加',
      })
      path = r?.path.trim() || null
    }
    if (!path) return
    const normalized = normalizeFolderPath(path)
    if (
      gameFolders.value.some((f) => f.path && sameFolderPath(f.path, normalized))
    ) {
      toast.info('该文件夹已在列表中')
      return
    }
    const folder: StoredFolder = {
      id: `folder-${Date.now()}`,
      type: 'added',
      path: normalized,
    }
    addedFolders.value = [...addedFolders.value, folder]
    await persistAddedFolders()
    // 添加后直接选中并扫描，用户能立刻看到里面的版本
    selectedFolderId.value = folder.id
    try {
      const items = await scanFolder(folder.id, true)
      toast.success(
        items.length > 0
          ? `已添加文件夹，找到 ${items.length} 个版本`
          : '已添加文件夹，但目录下没有找到版本',
      )
    } catch (e) {
      toast.warning(`已添加文件夹，但扫描失败：${(e as Error).message}`)
    }
  }

  /** 删除已添加的文件夹（只从列表移除，不删除磁盘文件）。 */
  async function removeGameFolder(id: string) {
    addedFolders.value = addedFolders.value.filter((f) => f.id !== id)
    const scans = { ...folderScans.value }
    delete scans[id]
    folderScans.value = scans
    await persistAddedFolders()
  }

  /** 统一路径比较：去掉首尾引号 / 末尾分隔符，Windows 下忽略大小写。 */
  function normalizeFolderPath(path: string): string {
    return path.trim().replace(/^"|"$/g, '').replace(/[\\/]+$/, '')
  }

  function sameFolderPath(a: string, b: string): boolean {
    const left = normalizeFolderPath(a).replace(/\\/g, '/').toLowerCase()
    const right = normalizeFolderPath(b).replace(/\\/g, '/').toLowerCase()
    return left === right
  }

  /** 导入整合包（.mrpack / CurseForge ZIP / 自导出 ZIP / 普通 zip·7z 客户端包）：
   *  内核先解压到暂存目录，再建实例、落内容、装游戏本体。 */
  async function importModpack(): Promise<GameInstance | null> {
    if (installing.value) return null
    let picked: string
    if (isTauri) {
      const selected = await openDialog({
        multiple: false,
        filters: [{ name: '整合包', extensions: ['mrpack', 'zip', '7z'] }],
      })
      if (typeof selected !== 'string' || !selected) return null
      picked = selected
    } else {
      toast.info('浏览器预览环境不支持导入整合包')
      return null
    }

    const label = '整合包'
    const seq = ++installJobSeq
    installing.value = picked
    installError.value = null
    installFailure.value = null
    cancelRequested.value = false
    // 解压 / 拉清单 / 装本体期间内核可能几十秒没有进度事件：
    // 先摆一行「准备清单」占位，再由看门狗兜底，不能只留一张空任务页。
    setPrepareRow(label)
    startStallWatch(seq, label)
    try {
      const result = await call<ModpackImportResult>('import_modpack', {
        source: picked,
        name: null,
      })
      if (seq !== installJobSeq) return null
      instances.value = [...instances.value, result.instance]
      finishDownloadTasks('done', {
        message: `整合包已导入：${result.instance.name}（${result.files} 个文件）`,
      })
      return result.instance
    } catch (e) {
      if (seq !== installJobSeq) return null
      stopStallWatch()
      finishDownloadTasks('failed')
      const message = cancelRequested.value ? '下载已取消' : (e as Error).message
      installError.value = message
      if (!cancelRequested.value) reportInstallFailure(label, message)
      return null
    } finally {
      if (seq === installJobSeq) {
        stopStallWatch()
        installing.value = null
      }
    }
  }

  /* ----------------------------- 资源安装 / 更新 ----------------------------- */

  /** 把 Modrinth 资源直接安装进实例目录（同名覆盖）。 */
  async function installResource(
    instanceId: string,
    kind: string,
    url: string,
    fileName: string,
    sha1?: string | null,
  ): Promise<LocalContentItem | null> {
    const before = new Set(downloadState.value.tasks.map((t) => t.id))
    ensureDownloadRoundActive()
    try {
      const item = await call<LocalContentItem>('install_resource', {
        instanceId,
        kind,
        url,
        fileName,
        sha1: sha1 ?? null,
      })
      // 统一收尾：完成提示与回首页同刻，任务列表立刻清空（只收尾本次安装产生的任务）
      finishDownloadTasks('done', { since: before, message: `已安装 ${item.name}` })
      const TAB_BY_KIND: Record<string, string> = {
        mods: 'mod',
        resourcepacks: 'resourcepack',
        shaderpacks: 'resourcepack',
        saves: 'world',
        schematics: 'schematic',
      }
      const tab = TAB_BY_KIND[kind]
      if (tab) reloadInstanceTab(tab)
      return item
    } catch (e) {
      finishDownloadTasks('failed', { since: before })
      showErrorDialog('安装失败', e)
      return null
    }
  }

  /** 从远端直接安装整合包（Modrinth / CurseForge 下载地址）：内核下载后新建实例。 */
  async function installModpackFromUrl(url: string, name?: string | null): Promise<GameInstance | null> {
    if (installing.value) return null
    const label = name?.trim() || '整合包'
    const seq = ++installJobSeq
    installing.value = url
    installError.value = null
    installFailure.value = null
    cancelRequested.value = false
    setPrepareRow(label)
    startStallWatch(seq, label)
    try {
      const result = await call<ModpackImportResult>('import_modpack_url', {
        url,
        name: name ?? null,
      })
      if (seq !== installJobSeq) return null
      instances.value = [...instances.value, result.instance]
      finishDownloadTasks('done', {
        message: `整合包已安装：${result.instance.name}（${result.files} 个文件）`,
      })
      return result.instance
    } catch (e) {
      if (seq !== installJobSeq) return null
      stopStallWatch()
      finishDownloadTasks('failed')
      const message = cancelRequested.value ? '下载已取消' : (e as Error).message
      installError.value = message
      if (!cancelRequested.value) reportInstallFailure(label, message)
      return null
    } finally {
      if (seq === installJobSeq) {
        stopStallWatch()
        installing.value = null
      }
    }
  }

  /**
   * 对已有实例执行安装 / 换加载器 / 补全文件（实例页的按钮统一走这里）：
   * 挂上「准备清单」占位行与卡死看门狗，进度写入任务页，失败弹窗说明原因。
   */
  async function runInstanceInstall(
    id: string,
    label: string,
    action: 'install' | 'loader',
    loader?: string,
    loaderVersion?: string | null,
  ): Promise<InstallResult | null> {
    if (installing.value) {
      toast.warning('已有安装任务在进行，请等待完成')
      return null
    }
    const seq = ++installJobSeq
    installing.value = id
    installError.value = null
    installFailure.value = null
    cancelRequested.value = false
    setPrepareRow(label)
    startStallWatch(seq, label)
    try {
      const result =
        action === 'loader'
          ? await call<InstallResult>('set_instance_loader', {
              id,
              loader: loader ?? 'vanilla',
              loaderVersion: loaderVersion ?? null,
            })
          : await call<InstallResult>('install_instance', { id })
      if (seq !== installJobSeq) return null
      finishDownloadTasks('done')
      return result
    } catch (e) {
      if (seq !== installJobSeq) return null
      stopStallWatch()
      finishDownloadTasks('failed')
      const message = cancelRequested.value ? '下载已取消' : (e as Error).message
      installError.value = message
      if (!cancelRequested.value) reportInstallFailure(label, message)
      return null
    } finally {
      if (seq === installJobSeq) {
        stopStallWatch()
        installing.value = null
      }
    }
  }

  /** 检查 Mod 更新（Modrinth 哈希反查）。 */
  async function checkModUpdates(instanceId: string): Promise<ModUpdate[]> {
    try {
      return await call<ModUpdate[]>('check_mod_updates', { instanceId })
    } catch (e) {
      toast.error(`检查更新失败：${(e as Error).message}`)
      return []
    }
  }

  /** 应用单条 Mod 更新：下载新文件并删除旧文件。 */
  async function applyModUpdate(instanceId: string, update: ModUpdate): Promise<boolean> {
    const before = new Set(downloadState.value.tasks.map((t) => t.id))
    ensureDownloadRoundActive()
    try {
      await call('install_resource', {
        instanceId,
        kind: 'mods',
        url: update.downloadUrl,
        fileName: update.newFileName,
        sha1: update.sha1 ?? null,
      })
      if (update.newFileName !== update.fileName) {
        await call('delete_content', {
          instanceId,
          kind: 'mods',
          fileName: update.fileName,
        })
      }
      finishDownloadTasks('done', {
        since: before,
        message: `已更新 ${update.projectTitle} → ${update.latestVersion}`,
      })
      reloadInstanceTab('mod')
      return true
    } catch (e) {
      finishDownloadTasks('failed', { since: before })
      toast.error(`更新 ${update.projectTitle} 失败：${(e as Error).message}`)
      return false
    }
  }

  /** 导出启动脚本（.bat / .sh），返回落盘路径。 */
  async function exportLaunchScript(instanceId: string): Promise<string | null> {
    try {
      const path = await call<string>('export_launch_script', { id: instanceId })
      toast.success(`启动脚本已导出：${path}`)
      return path
    } catch (e) {
      toast.error(`导出启动脚本失败：${(e as Error).message}`)
      return null
    }
  }

  /** 导出整合包（ZIP 快照），返回落盘路径。 */
  async function exportModpack(
    instanceId: string,
    options?: {
      name?: string
      version?: string
      format?: 'aelux' | 'curseforge' | 'modrinth'
      include?: string[]
      destDir?: string
    },
  ): Promise<string | null> {
    try {
      const path = await call<string>('export_modpack', {
        instanceId,
        options: options ?? null,
      })
      toast.success(`整合包已导出：${path}`)
      return path
    } catch (e) {
      toast.error(`导出整合包失败：${(e as Error).message}`)
      return null
    }
  }

  /** 在线安装 Java 运行时（vendor：temurin / microsoft），并写回 javaPath 设置。 */
  async function installJava(
    major: number,
    vendor: 'temurin' | 'microsoft' = 'temurin',
  ): Promise<JavaInstallResult | null> {
    const before = new Set(downloadState.value.tasks.map((t) => t.id))
    ensureDownloadRoundActive()
    try {
      const result = await call<JavaInstallResult>('install_java', { major, vendor })
      await saveSettings({ javaPath: result.runtime.path })
      finishDownloadTasks('done', {
        since: before,
        message: `Java ${major} 已安装：${result.runtime.path}`,
      })
      return result
    } catch (e) {
      finishDownloadTasks('failed', { since: before })
      showErrorDialog('安装 Java 失败', e)
      return null
    }
  }

  interface VersionJson {
    id?: string
    /** 加载器版本：继承的原版版本号（客户端 jar 从这里取）。 */
    inheritsFrom?: string
    downloads?: Record<string, { url: string; size: number; sha1: string }>
    libraries?: Array<{
      name: string
      downloads?: {
        artifact?: { path: string; url: string; size: number; sha1: string }
      }
      rules?: Array<{ action: string; os?: { name?: string } }>
    }>
    assetIndex?: { id: string; url: string; size: number; sha1: string }
  }

  /* --------------------------------- 会话 --------------------------------- */

  async function restoreSession() {
    // 会话真相源在内核（accounts.session.get）
    const next = await call<Session | null>('account_session_get')
    // 数据未变化就不替换引用，避免账户卡（头像 / 用户名）无意义重渲染闪动
    if (JSON.stringify(next) === JSON.stringify(session.value)) return
    session.value = next
  }

  /* ------------------------------- 多账户管理 ------------------------------- */

  /** 账户列表（微软 / 离线多账户并存；内核 accounts.list）。 */
  const accounts = ref<StoredAccount[]>([])

  async function loadAccounts() {
    // 成功才覆盖：刷新失败时保留旧列表，避免页面被清空；
    // 数据未变化也不替换引用，避免账户列表无意义重渲染闪动。
    const list = await call<StoredAccount[]>('accounts_list')
    if (Array.isArray(list) && JSON.stringify(list) !== JSON.stringify(accounts.value)) {
      accounts.value = list
    }
    // 账户就绪后异步同步在线皮肤；失败不影响列表展示（头像回退本地皮肤）
    void loadAccountSkins()
  }

  /* --------------------------------- 皮肤 --------------------------------- */

  /** account.id → 在线皮肤贴图地址（未取到的不入表）。 */
  const skinUrls = ref<Record<string, string>>({})

  /** 为所有在线账户拉取皮肤贴图地址（外置账户需要认证服务器列表）。 */
  async function loadAccountSkins(force = false) {
    if (authServers.value.length === 0) {
      try {
        await loadAuthServers()
      } catch {
        /* 认证服务器不可用时只处理微软账户 */
      }
    }
    const targets = accounts.value.filter((a) => a.type !== 'offline')
    await Promise.allSettled(
      targets.map(async (a) => {
        if (!force && skinUrls.value[a.id]) return
        const url = await fetchOnlineSkinUrl(a.type, a.uuid, authServers.value)
        if (url) skinUrls.value = { ...skinUrls.value, [a.id]: url }
      }),
    )
  }

  /** 当前会话的皮肤地址（会话只带 uuid，按 uuid 反查账户）。 */
  const sessionSkinUrl = computed(() => {
    const uuid = session.value?.uuid
    if (!uuid) return ''
    const acc = accounts.value.find((a) => a.uuid === uuid)
    return acc ? skinUrls.value[acc.id] ?? '' : ''
  })

  /** 把账户设为当前会话（内核 accounts.session.set）。 */
  async function applyAccount(acc: StoredAccount) {
    const s: Session = {
      type: acc.type === 'microsoft' ? 'microsoft' : acc.type === 'third' ? 'third' : 'offline',
      username: acc.username,
      uuid: acc.uuid,
    }
    session.value = s
    await call('account_session_set', { session: { type: s.type, username: s.username, uuid: s.uuid } })
  }

  /** 微软账户（内核登录成功）入列并设为当前；重复登录同账户则更新。 */
  async function addMicrosoftAccount(a: Account) {
    const acc: StoredAccount = {
      id: a.msaId,
      type: 'microsoft',
      username: a.username,
      uuid: a.uuid,
      loggedInAt: a.loggedInAt,
    }
    await call('accounts_upsert', { account: acc })
    setLoginMode('official')
    await applyAccount(acc)
    await loadAccounts()
  }

  /** 切换当前账户（账户页单选）。 */
  async function switchAccount(id: string) {
    const acc = accounts.value.find((a) => a.id === id)
    if (!acc) return
    setLoginMode(acc.type === 'microsoft' ? 'official' : acc.type === 'third' ? 'third' : 'offline')
    await applyAccount(acc)
  }

  /** 移除账户（内核一并处理当前会话与微软钥匙串凭证）。 */
  async function removeAccount(id: string) {
    if (!accounts.value.some((a) => a.id === id)) return
    await call('accounts_remove', { id })
    await loadAccounts()
    await restoreSession()
  }

  /** 离线登录：内核派生 UUID、入列并设为当前（多离线账户并存）。 */
  async function loginOffline(username: string) {
    if (!username.trim()) throw new Error('用户名不能为空')
    const acc = await call<StoredAccount>('account_login_offline', { username })
    setLoginMode('offline')
    session.value = { type: 'offline', username: acc.username, uuid: acc.uuid }
    await loadAccounts()
  }

  /* --------------------------- 外置登录服务器 --------------------------- */

  /** 已添加的认证服务器（真相源在内核 authservers.list）。 */
  const authServers = ref<AuthServer[]>([])

  async function loadAuthServers() {
    const list = await call<AuthServer[]>('auth_servers_list')
    // 数据未变化就不替换引用，避免列表无意义重渲染
    if (Array.isArray(list) && JSON.stringify(list) !== JSON.stringify(authServers.value)) {
      authServers.value = list
    }
  }

  /** 应用内刷新账户相关数据；失败的段落保留旧值，不重载页面。 */
  const refreshingAccountState = ref(false)

  async function refreshAccountState(): Promise<string[]> {
    if (refreshingAccountState.value) return []
    refreshingAccountState.value = true
    try {
      const results = await Promise.allSettled([
        loadAccounts(),
        restoreSession(),
        loadAuthServers(),
        refreshInstances(),
        refreshRunningInstances(),
      ])
      return results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)))
    } finally {
      refreshingAccountState.value = false
    }
  }

  /** 添加认证服务器（内核负责地址去重与名称回退域名）。 */
  async function addAuthServer(name: string, url: string): Promise<AuthServer> {
    const srv = await call<AuthServer>('auth_server_add', { name, url })
    authServers.value = [...authServers.value, srv]
    return srv
  }

  /** 删除认证服务器（调用方负责二次确认）。 */
  async function removeAuthServer(id: string) {
    await call('auth_server_remove', { id })
    authServers.value = authServers.value.filter((s) => s.id !== id)
  }

  /* ----------------------------- 微软设备码登录 ----------------------------- */

  /** 设备码流 UI 状态机：starting → waiting →(轮询)→ success / error。 */
  const deviceFlow = ref<DeviceFlowState>({ status: 'idle', userCode: '', verificationUri: '', error: '' })

  let pollTimer: number | null = null

  function stopPolling() {
    if (pollTimer !== null) {
      window.clearTimeout(pollTimer)
      pollTimer = null
    }
  }

  /** 发起微软登录：拿设备码 → 自动打开验证页 → 按 interval 轮询。 */
  async function startMicrosoftLogin() {
    stopPolling()
    deviceFlow.value = { status: 'starting', userCode: '', verificationUri: '', error: '' }
    try {
      const s = await call<DeviceCodeSession>('auth_start_device_flow')
      deviceFlow.value = {
        status: 'waiting',
        userCode: s.userCode,
        verificationUri: s.verificationUri,
        error: '',
      }
      void call('open_external', { url: s.verificationUri }).catch(() => {})
      schedulePoll(s)
    } catch (e) {
      deviceFlow.value = { status: 'error', userCode: '', verificationUri: '', error: (e as Error).message }
    }
  }

  function schedulePoll(s: DeviceCodeSession) {
    pollTimer = window.setTimeout(() => void pollOnce(s), Math.max(1000, s.interval * 1000))
  }

  async function pollOnce(s: DeviceCodeSession) {
    try {
      const a = await call<Account>('auth_poll_device_flow', { session: s })
      await addMicrosoftAccount(a)
      deviceFlow.value = { ...deviceFlow.value, status: 'success' }
    } catch (e) {
      const msg = (e as Error).message
      if (msg.includes('等待') || msg.includes('稍候')) {
        // slow_down 按 RFC 8628 拉长轮询间隔（每次 +5 秒），避免被服务端持续限流
        const next: DeviceCodeSession = msg.includes('稍候')
          ? { ...s, interval: Math.min(60, s.interval + 5) }
          : s
        schedulePoll(next) // pending：继续按 interval 轮询
      } else {
        deviceFlow.value = { ...deviceFlow.value, status: 'error', error: msg }
      }
    }
  }

  /** 关闭登录弹窗：停止轮询并复位状态。 */
  function cancelMicrosoftLogin() {
    stopPolling()
    deviceFlow.value = { status: 'idle', userCode: '', verificationUri: '', error: '' }
  }

  /* ------------------------------- 登录方式 ------------------------------- */

  /** 登录方式偏好：启动页展示与登录按钮依据（会话存在时展示跟随会话）。 */
  const loginMode = ref<'official' | 'third' | 'offline'>('official')

  /** 更新登录方式偏好并持久化（登录动作 / 设置页调用）。 */
  function setLoginMode(m: 'official' | 'third' | 'offline') {
    loginMode.value = m
    void call('kv_set', { key: 'login-mode', value: m })
  }

  async function logout() {
    // 当前会话的真源在内核（accounts.session），只删 KV 不会真正退出
    await call('account_session_set', { session: null })
    session.value = null
    await call('kv_remove', { key: 'session' })
  }

  /* --------------------------------- 设置 --------------------------------- */

  async function loadSettings() {
    const raw = await kvGet('settings')
    settings.value = raw
      ? { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) }
      : { ...DEFAULT_SETTINGS }
    // 启动时把界面设置回写内核配置，保证内存 / Java 路径与界面一致
    await saveSettings({})
  }

  /**
   * 保存设置：界面层写 kv（供各页面读取），同时把启动相关字段同步到内核
   * `aelux/config/launcher.json` —— 启动器读取的是内核配置，不写这里会不生效。
   */
  async function saveSettings(patch: Partial<Settings>) {
    settings.value = { ...settings.value, ...patch }
    const next = settings.value
    // 缓存目录 / 窗口偏好 / 并发线程都存在界面层扩展字段里（SettingsExtras）。
    const extras = readExtras(next)
    const cacheDir =
      extras.cacheFolderMode === 'custom' ? (extras.cacheFolderPath ?? '').trim() : ''
    // 窗口大小：全屏走 gameFullscreen；「与启动器一致」取当前启动器窗口的实际尺寸；
    // 自定义取界面输入值；其余档位用默认尺寸
    const customSize = extras.windowSize === 'custom'
    const followLauncher = extras.windowSize === 'launcher'
    const gameFullscreen = extras.windowSize === 'fullscreen'
    const launcherWidth = Math.round(typeof window === 'undefined' ? 0 : window.innerWidth)
    const launcherHeight = Math.round(typeof window === 'undefined' ? 0 : window.innerHeight)
    const gameWidth = customSize
      ? (extras.windowWidth ?? 854)
      : followLauncher && launcherWidth >= 320
        ? launcherWidth
        : 854
    const gameHeight = customSize
      ? (extras.windowHeight ?? 480)
      : followLauncher && launcherHeight >= 240
        ? launcherHeight
        : 480
    // JVM / 游戏参数：一行一个参数，也允许用空格分隔（内核按数组逐条追加）
    const splitArgs = (text: string) =>
      text
        .split(/[\r\n]+/)
        .flatMap((line) => line.split(/\s+/))
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    await Promise.all([
      call('kv_set', { key: 'settings', value: JSON.stringify(next) }),
      call('save_config', {
        config: {
          theme: theme.value === 'dark' ? 'dark' : theme.value === 'light' ? 'light' : 'system',
          language: 'zh-CN',
          javaPath: next.javaPath,
          // 最小堆不超过实际分配值（原先恒等于 512，分配低于 512 时两者互相打架）
          memoryMinMb: Math.min(512, Math.max(128, next.memoryMb)),
          memoryMaxMb: Math.max(512, next.memoryMb),
          jvmArgs: splitArgs(extras.jvmArgs ?? ''),
          gameArgs: splitArgs(extras.gameArgs ?? ''),
          gameWidth,
          gameHeight,
          gameFullscreen,
          downloadConcurrency: extras.maxParallel,
          // 界面上是 MB/s（0 = 不限制），内核吃 KB/s
          downloadSpeedLimit: Math.round((extras.downloadSpeedLimit ?? 0) * 1024),
          fileSource: extras.fileSource,
          versionSource: extras.versionSource,
          launcherVisibility: extras.launcherVisibility,
          processPriority: extras.processPriority,
          gcMode: extras.gcMode,
          disableJlw: extras.disableJlw,
          disableLua: extras.disableLua,
          // 文件校验的开关在「版本设置 → 高级选项」里按版本管，全局不设
          skipFileCheck: false,
          highPerfGpu: extras.highPerfGpu,
          verifySslOnLogin: extras.verifySslOnLogin,
          memoryOptimize: extras.memoryOptimize,
          quickPlay: extras.quickPlay,
          quickPlayTarget:
            extras.quickPlay === 'none' ? '' : (quickPlayTarget.value ?? '').trim(),
          gameTitle: (extras.windowTitle ?? '').trim(),
          gameInfo: (extras.customInfo ?? '').trim(),
          preLaunchCommand: (extras.preLaunchCommand ?? '').trim(),
          cacheDir,
        },
      }).catch(() => {
        /* 预览环境没有 save_config */
      }),
    ])
  }

  /** 全局快速游玩目标值（存档名 / host:port / Realms ID），随设置落盘。 */
  const quickPlayTarget = ref('')

  /** 恢复快速游玩目标（设置页与启动链路共用）。 */
  async function loadQuickPlayTarget() {
    quickPlayTarget.value = (await kvGet('quick-play-target')) ?? ''
  }

  /** 保存快速游玩目标并同步内核配置。 */
  async function saveQuickPlayTarget(value: string) {
    quickPlayTarget.value = value.trim()
    await call('kv_set', { key: 'quick-play-target', value: quickPlayTarget.value })
    await saveSettings({})
  }

  /**
   * 启动器可见性动作：游戏启动完成后按设置隐藏 / 最小化 / 关闭窗口；
   * 游戏退出后按设置重新显示或关闭窗口。预览环境直接跳过。
   */
  async function applyLauncherVisibility(action: 'after-launch' | 'on-game-exit') {
    const visibility = readExtras(settings.value).launcherVisibility
    if (action === 'after-launch') {
      if (visibility === 'minimize') await invokeRaw('minimize_window')
      else if (visibility === 'close') await invokeRaw('close_window')
      else if (visibility === 'hide-close' || visibility === 'hide-reopen')
        await invokeRaw('set_window_visible', { visible: false })
    } else if (visibility === 'hide-close') {
      await invokeRaw('close_window')
    } else if (visibility === 'hide-reopen') {
      await invokeRaw('set_window_visible', { visible: true })
    }
  }

  /** 裸 invoke（可见性 / 窗口控制类命令，失败静默）。 */
  async function invokeRaw(command: string, args?: Record<string, unknown>) {
    if (!isTauri) return
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke(command, args)
    } catch {
      /* 预览环境 / 窗口已关闭 */
    }
  }

  /* --------------------------------- 联机 --------------------------------- */

  /** 读取本地房间记录（新字段缺失的旧条目直接丢弃，不再维护假节点/端口）。 */
  async function loadRooms() {
    const raw = await kvGet('multiplayer-rooms')
    let list: MultiplayerRoom[]
    try {
      list = raw ? (JSON.parse(raw) as MultiplayerRoom[]) : []
    } catch {
      list = []
    }
    const kept: MultiplayerRoom[] = []
    let mineSeen = false
    for (const r of list) {
      if (!r || !r.id || !r.code) continue
      // 只允许一个自己的房间
      if (r.mine) {
        if (mineSeen) continue
        mineSeen = true
      }
      kept.push(r)
    }
    rooms.value = kept
    if (kept.length !== list.length) await saveRooms()
  }

  /** 保存房间列表。 */
  async function saveRooms() {
    await call('kv_set', { key: 'multiplayer-rooms', value: JSON.stringify(rooms.value) })
  }

  /** 记录一个自己的房间（只能有一个，保存后进入列表最前面）。 */
  async function createRoom(input: { name: string; code: string }) {
    if (rooms.value.some((r) => r.mine)) throw new Error('只能创建一个房间')
    const now = Date.now()
    const room: MultiplayerRoom = {
      id: `room-${now}`,
      name: input.name,
      code: input.code,
      mine: true,
      createdAt: now,
    }
    rooms.value = [room, ...rooms.value.filter((r) => !r.mine)]
    await saveRooms()
  }

  /** 删除房间记录。 */
  async function removeRoom(id: string) {
    rooms.value = rooms.value.filter((r) => r.id !== id)
    await saveRooms()
  }

  /* ------------------------------- 社区资源 ------------------------------- */

  /** 切换资源类型：保留来源与筛选，只清空分类并回到第一页，便于命中缓存。 */
  function setResourceKind(k: ResourceKind) {
    if (resourceKind.value === k) return
    resourceKind.value = k
    resourceProjects.value = []
    resourceTotal.value = 0
    resourcePage.value = 0
    resourceError.value = null
    resourceQuery.value = { ...resourceQuery.value, category: '' }
  }

  function setResourceQuery(patch: Partial<ResourceQuery>) {
    resourceQuery.value = { ...resourceQuery.value, ...patch }
  }

  /** 重置筛选条件（不触发检索，调用方决定何时搜索）。 */
  function resetResourceFilters() {
    resourceQuery.value = { name: '', source: 'all', gameVersion: '', loader: '', category: '' }
    resourcePage.value = 0
  }

  /** 搜索社区资源（resetPage=true 时回到第一页；翻页传 false；force=true 跳过缓存）。 */
  async function searchResources(resetPage = true, force = false) {
    if (resetPage) resourcePage.value = 0
    const token = ++resourceSearchToken
    resourceError.value = null
    const source = resourceQuery.value.source
    // Modrinth 没有 world 项目类型；选择 Modrinth 时直接返回空结果。
    if (resourceKind.value === 'world' && source === 'modrinth') {
      resourceProjects.value = []
      resourceTotal.value = 0
      resourceLoading.value = false
      return
    }
    resourceLoading.value = true

    // 光影页的「原版可用 / Iris / OptiFine」属于加载器，走 loaders facet
    const categoriesOfKind = RESOURCE_CATEGORIES[resourceKind.value]
    if (!categoriesOfKind) {
      // 当前分类不属于 Java 资源（例如路由停在基岩分类上），不发起检索
      resourceProjects.value = []
      resourceTotal.value = 0
      resourceLoading.value = false
      return
    }
    const selected = categoriesOfKind.find(
      (item) => item.slug === resourceQuery.value.category,
    )
    const isLoaderCategory = selected?.facet === 'loader'
    const loaderFilter = isLoaderCategory ? selected.slug : resourceQuery.value.loader
    const categoryFilter = isLoaderCategory ? '' : resourceQuery.value.category

    // 同一组筛选条件命中缓存时直接还原，不再发起网络请求
    const cacheKey = [
      resourceKind.value,
      source,
      resourceQuery.value.name,
      resourceQuery.value.gameVersion,
      loaderFilter,
      categoryFilter,
      resourcePage.value,
    ].join('\u0001')
    if (!force) {
      const cached = resourceCache.get(cacheKey)
      if (cached) {
        resourceProjects.value = cached.projects
        resourceTotal.value = cached.total
        resourceLoading.value = false
        return
      }
    }

    /** Modrinth 单页结果。 */
    async function fetchModrinthPage(): Promise<{ total: number; projects: ResourceProject[] }> {
      if (resourceKind.value === 'world') return { total: 0, projects: [] }
      const url = buildResourceSearchUrl({
        kind: resourceKind.value,
        name: resourceQuery.value.name,
        gameVersion: resourceQuery.value.gameVersion,
        loader: loaderFilter,
        category: categoryFilter,
        page: resourcePage.value,
        pageSize: resourcePageSize,
      })
      const raw = await call<string>('fetch_json', { url })
      const data = JSON.parse(raw) as {
        total_hits: number
        hits: Array<{
          project_id: string
          slug: string
          title: string
          description: string
          categories: string[]
          display_categories: string[]
          downloads: number
          icon_url?: string
          date_modified: string
          author: string
          project_type?: string
          versions?: string[]
        }>
      }
      return {
        total: data.total_hits,
        projects: data.hits.map((h) => ({
          projectId: h.project_id,
          slug: h.slug,
          title: h.title,
          description: h.description,
          categories: h.categories,
          displayCategories: h.display_categories,
          downloads: h.downloads,
          iconUrl: h.icon_url ?? '',
          dateModified: h.date_modified,
          author: h.author,
          projectType: h.project_type,
          source: 'modrinth' as const,
          suffix: `.${resourceKind.value === 'mod' ? 'jar' : 'zip'}`,
          versions: h.versions ?? [],
        })),
      }
    }

    const cfParams = {
      kind: resourceKind.value,
      name: resourceQuery.value.name,
      gameVersion: resourceQuery.value.gameVersion,
      loader: loaderFilter,
      page: resourcePage.value,
      pageSize: resourcePageSize,
    }

    try {
      if (source === 'curseforge') {
        const result = await searchCurseForge(cfParams)
        if (token !== resourceSearchToken) return
        resourceTotal.value = result.total
        resourceProjects.value = result.projects
      } else if (source === 'all') {
        // 聚合模式：两个源并行；单源失败不影响另一个源
        const [mr, cf] = await Promise.allSettled([
          fetchModrinthPage(),
          searchCurseForge(cfParams),
        ])
        if (token !== resourceSearchToken) return
        // 「全部」是两源交替分页：每页各取 pageSize 条，所以最后一页由条数更多的那个源决定。
        // 用两源相加会让页码多出近一倍（翻到后面全是空页），这里取最大值。
        let total = 0
        if (mr.status === 'fulfilled') total = Math.max(total, mr.value.total)
        if (cf.status === 'fulfilled') total = Math.max(total, cf.value.total)
        if (mr.status === 'rejected' && cf.status === 'rejected') {
          throw mr.reason instanceof Error ? mr.reason : new Error(String(mr.reason))
        }
        // 世界只有 CurseForge 能提供，Modrinth 的空结果不能掩盖 CurseForge 的真实错误
        // （例如未配置 API Key），否则会误报「没有找到相关资源」。
        if (resourceKind.value === 'world' && cf.status === 'rejected') {
          throw cf.reason instanceof Error ? cf.reason : new Error(String(cf.reason))
        }
        // 两个源交错排列：按下载量整体排序会让下载量大的那个源整段占满，
        // 看起来像「只有 CurseForge」，与「全部」的含义不符。
        const mrList = mr.status === 'fulfilled' ? mr.value.projects : []
        const cfList = cf.status === 'fulfilled' ? cf.value.projects : []
        const merged: ResourceProject[] = []
        const longest = Math.max(mrList.length, cfList.length)
        for (let i = 0; i < longest; i += 1) {
          if (i < mrList.length) merged.push(mrList[i])
          if (i < cfList.length) merged.push(cfList[i])
        }
        resourceProjects.value = merged
        resourceTotal.value = total
      } else {
        const result = await fetchModrinthPage()
        if (token !== resourceSearchToken) return
        resourceTotal.value = result.total
        resourceProjects.value = result.projects
      }
      resourceCache.set(cacheKey, {
        projects: resourceProjects.value,
        total: resourceTotal.value,
      })
      if (resourceCache.size > RESOURCE_CACHE_LIMIT) {
        const oldest = resourceCache.keys().next().value
        if (oldest !== undefined) resourceCache.delete(oldest)
      }
    } catch (e) {
      if (token !== resourceSearchToken) return
      resourceError.value = (e as Error).message
    } finally {
      if (token === resourceSearchToken) resourceLoading.value = false
    }
  }

  /** 翻页：页码从 0 开始。 */
  function setResourcePage(page: number) {
    const next = Math.max(0, page)
    if (next === resourcePage.value) return
    resourcePage.value = next
    void searchResources(false)
  }

  async function loadResourceDetail(
    projectId: string,
    kind: ResourceKind = resourceKind.value,
  ) {
    resourceDetailLoading.value = true
    resourceDetailData.value = null
    resourceError.value = null
    try {
      // CurseForge：项目信息、描述、文件、必填依赖全部由 CurseForge 模块组装
      if (isCurseForgeProjectId(projectId)) {
        resourceDetailData.value = await loadCurseForgeDetail(projectId, kind)
        return
      }
      // 项目与版本列表并行请求（版本地址只依赖项目 id，不必等项目返回），
      // 团队成员接口依赖 project.team，稍后补发；省一次串行往返，详情页打开更快。
      const [raw, rawVersions] = await Promise.all([
        call<string>('fetch_json', { url: buildResourceDetailUrl(projectId) }),
        call<string>('fetch_json', { url: buildResourceVersionsUrl(projectId) }),
      ])
      const p = JSON.parse(raw) as {
        id: string
        slug: string
        title: string
        description: string
        categories: string[]
        display_categories: string[]
        downloads: number
        icon_url?: string
        date_modified: string
        body: string
        team?: string
        project_type?: string
        /** 预览数据 / 兼容字段（正式接口没有作者名，走团队接口） */
        author?: { username?: string }
      }
      // 团队接口失败不影响主流程（作者名可缺省）。
      const teamPromise: Promise<string | null> = p.team
        ? call<string>('fetch_json', { url: buildResourceTeamMembersUrl(p.team) }).catch(() => null)
        : Promise.resolve(null)
      let author: string | undefined
      const rawMembers = await teamPromise
      if (rawMembers) {
        try {
          const members = JSON.parse(rawMembers) as Array<{
            user?: { username?: string }
            role?: string
            accepted?: boolean
          }>
          const active = members.filter((m) => m.accepted !== false)
          const owner =
            active.find((m) => (m.role ?? '').toLowerCase() === 'owner') ?? active[0] ?? members[0]
          author = owner?.user?.username
        } catch {
          author = undefined
        }
      }
      const vs = JSON.parse(rawVersions) as Array<{
        id: string
        name: string
        version_number: string
        version_type?: string
        game_versions: string[]
        loaders: string[]
        date_published: string
        downloads: number
        files: Array<{ url: string; filename: string; primary: boolean }>
        dependencies?: Array<{
          project_id: string | null
          version_id: string | null
          dependency_type: string
        }>
      }>
      const versions: ResourceVersion[] = vs.map((v) => {
        const file = (v.files ?? []).find((f) => f.primary) ?? v.files?.[0]
        return {
          id: v.id,
          name: v.name,
          versionNumber: v.version_number,
          gameVersions: v.game_versions ?? [],
          loaders: v.loaders ?? [],
          datePublished: v.date_published,
          downloads: v.downloads ?? 0,
          fileUrl: file?.url ?? '',
          fileName: file?.filename ?? '',
          primary: file?.primary ?? false,
          releaseType: v.version_type,
          dependencies: (v.dependencies ?? []).map((d) => ({
            projectId: d.project_id,
            versionId: d.version_id,
            type: d.dependency_type,
          })),
        }
      })

      // 前置资源：只取必填依赖，排除当前项目与 Fabric API / Quilt API
      const requiredIds: string[] = []
      for (const v of vs) {
        for (const d of v.dependencies ?? []) {
          if (d.dependency_type !== 'required' || !d.project_id) continue
          if (d.project_id === projectId || IGNORED_DEPENDENCIES.has(d.project_id)) continue
          if (!requiredIds.includes(d.project_id)) requiredIds.push(d.project_id)
        }
      }
      let dependencies: ResourceProject[] = []
      if (requiredIds.length > 0) {
        try {
          const rawDeps = await call<string>('fetch_json', {
            url: buildResourceProjectsUrl(requiredIds),
          })
          const parsed = JSON.parse(rawDeps) as Array<{
            id: string
            slug: string
            title: string
            description: string
            categories: string[]
            display_categories: string[]
            downloads: number
            icon_url?: string
            date_modified: string
            project_type?: string
          }>
          const byId = new Map(parsed.map((d) => [d.id, d]))
          dependencies = requiredIds.flatMap((id) => {
            const d = byId.get(id)
            if (!d) return []
            return [
              {
                projectId: d.id,
                slug: d.slug,
                title: d.title,
                description: d.description,
                categories: d.categories,
                displayCategories: d.display_categories,
                downloads: d.downloads,
                iconUrl: d.icon_url ?? '',
                dateModified: d.date_modified,
                projectType: d.project_type,
                source: 'modrinth' as const,
              },
            ]
          })
        } catch {
          dependencies = []
        }
      }

      // 版本行只统计「已解析的必填前置」，未解析到的依赖不计数。
      const resolvedIds = new Set(dependencies.map((d) => d.projectId))
      for (const v of versions) {
        v.dependencies = (v.dependencies ?? []).filter(
          (d) => d.type === 'required' && d.projectId && resolvedIds.has(d.projectId),
        )
      }
      // 按项目 ID 排序展示前置资源。
      dependencies = [...dependencies].sort((a, b) => a.projectId.localeCompare(b.projectId))

      resourceDetailData.value = {
        project: {
          projectId: p.id,
          slug: p.slug,
          title: p.title,
          description: p.description,
          categories: p.categories ?? [],
          displayCategories: p.display_categories ?? [],
          downloads: p.downloads ?? 0,
          iconUrl: p.icon_url ?? '',
          dateModified: p.date_modified,
          author: p.author?.username ?? author,
          projectType: p.project_type,
          source: 'modrinth',
        },
        body: p.body,
        versions,
        dependencies,
      }
    } catch (e) {
      resourceError.value = (e as Error).message
    } finally {
      resourceDetailLoading.value = false
    }
  }

  /**
   * 下载资源版本文件：Tauri 下弹出保存对话框，浏览器预览落到模拟路径。
   * `defaultDir` 为预填目录（通常是当前实例的内容目录 mods 等），目录不存在时由系统兜底。
   * 取消返回 null；成功返回保存路径。下载任务在任务管理页可见。
   */
  async function saveResourceFile(
    v: ResourceVersion,
    label = '资源文件',
    defaultDir?: string | null,
  ): Promise<string | null> {
    if (!v.fileUrl) throw new Error('该版本没有可下载文件')
    const fallbackName = v.fileName || `${v.versionNumber || v.id}.jar`
    let dest: string
    if (isTauri) {
      const ext = fallbackName.includes('.') ? fallbackName.split('.').pop() ?? 'jar' : 'jar'
      const sep = defaultDir?.includes('\\') ? '\\' : '/'
      const picked = await saveDialog({
        defaultPath: defaultDir ? `${defaultDir}${sep}${fallbackName}` : fallbackName,
        filters: [{ name: label, extensions: [ext] }],
      })
      if (!picked) return null
      dest = picked
    } else {
      dest = `preview/resources/${fallbackName}`
    }

    const taskId = beginDownloadTask(fallbackName, v.fileUrl)
    try {
      await call('download_file', {
        url: v.fileUrl,
        dest,
        sha1: null,
        taskId,
        name: fallbackName,
      })
      settleDownloadTask(taskId, 'done')
      finishDownloadTasks('done', { taskIds: [taskId] })
      return dest
    } catch (e) {
      settleDownloadTask(taskId, 'failed', (e as Error).message)
      finishDownloadTasks('failed', { taskIds: [taskId] })
      throw e
    }
  }

  /* ------------------------------- 实例设置 ------------------------------- */

  async function loadInstanceSettings(instanceId: string) {
    const raw = await kvGet(`instance-settings:${instanceId}`)
    instanceSettings.value = {
      ...instanceSettings.value,
      [instanceId]: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
    }
  }

  async function updateInstanceSettings(instanceId: string, patch: Record<string, unknown>) {
    const cur = instanceSettings.value[instanceId] ?? {}
    const next = { ...cur, ...patch }
    instanceSettings.value = { ...instanceSettings.value, [instanceId]: next }
    await call('kv_set', { key: `instance-settings:${instanceId}`, value: JSON.stringify(next) })
  }

  /* --------------------------------- 公告 --------------------------------- */

  /**
   * 公告取两层：服务器（与更新源同一台主机下的 `announcements.json`）优先，
   * 随包公告兜底。两处按 id 去重（服务器版本先出），只留没读过的。
   *
   * 为什么不是纯本地：公告要能在不发版的情况下改口（停服、换镜像、发活动），
   * 所以服务器是主源；又不能让公告源故障拖死启动，所以随包那份永远在。
   */
  async function pullAnnouncements(): Promise<Announcement[]> {
    const extras = readExtras(settings.value)
    if (!extras.showAnnouncements) return []
    const parse = (raw: string, scope: Announcement['scope']): Announcement[] => {
      if (!raw.trim()) return []
      try {
        const list = JSON.parse(raw) as unknown
        if (!Array.isArray(list)) return []
        return list
          .filter((item): item is Announcement => {
            const a = item as Partial<Announcement>
            return !!a && typeof a.id === 'string' && a.id.length > 0 && typeof a.title === 'string'
          })
          .map((a) => ({ ...a, scope }))
      } catch {
        return []
      }
    }
    const bundled = parse(
      await call<string>('read_bundled_announcements').catch(() => '[]'),
      'bundled',
    )
    // 服务器公告：自建源与 R2/CDN 依次试，哪个先给内容就用哪个
    let remote: Announcement[] = []
    if (isTauri) {
      const bases = [UPDATE_NODE_BASES.self, UPDATE_NODE_BASES.r2].filter(
        (base, i, all) => base.length > 0 && all.indexOf(base) === i,
      )
      for (const base of bases) {
        remote = parse(
          await call<string>('fetch_announcements', { base }).catch(() => ''),
          'push',
        )
        if (remote.length > 0) break
      }
    }
    const merged = new Map<string, Announcement>()
    for (const a of [...remote, ...bundled]) {
      if (!merged.has(a.id)) merged.set(a.id, a)
    }
    const shown = new Set(JSON.parse((await kvGet('shown-announcements')) ?? '[]') as string[])
    // 平台定向的公告只在该平台弹（如「基岩版还在预览测试阶段」，Java 用户不必被它打扰）
    const here = platform.value
    return [...merged.values()].filter(
      (a) => !shown.has(a.id) && (!a.platform || a.platform === here),
    )
  }

  async function markAnnouncementShown(id: string) {
    const raw = await kvGet('shown-announcements')
    const shown = JSON.parse(raw ?? '[]') as string[]
    shown.push(id)
    await call('kv_set', { key: 'shown-announcements', value: JSON.stringify(shown) })
    pendingAnnouncements.value = pendingAnnouncements.value.filter((a) => a.id !== id)
  }

  return {
    /* state */
    ready,
    initError,
    browserMode,
    session,
    settings,
    instances,
    instanceUiMap,
    instanceUiOf,
    updateInstanceUi,
    theme,
    pendingAnnouncements,
    updateAvailable,
    updateState,
    updateInfo,
    updateError,
    stagedVersion,
    updatePrompt,
    installedChannel,
    updateChannelPref,
    effectiveUpdateChannel,
    checkForUpdates,
    downloadUpdate,
    applyUpdateRestart,
    downloadUpdateNow,
    updatePromptPrimaryAction,
    dismissUpdatePrompt,
    versions,
    versionsLoading,
    versionsError,
    installing,
    installError,
    installFailure,
    dismissInstallFailure,
    cancelRequested,
    launchProgress,
    launchActive,
    launchStateOf,
    dismissLaunch,
    downloadState,
    parallelWindow,
    downloadSpeed,
    downloadActive,
    rooms,
    resourceKind,
    resourceQuery,
    resourceTotal,
    resourcePage,
    resourcePageSize,
    resourceProjects,
    resourceLoading,
    resourceError,
    resourceDetailData,
    resourceDetailLoading,
    instanceSettings,
    instanceReloads,
    navState,
    pageStack,
    stageNonce,
    launchLogs,
    crashInfo,
    errorDialog,
    /* computed */
    view,
    sideModule,
    showBack,
    subPage,
    route,
    appVersion,
    coreVersion,
    /* actions */
    init,
    setView,
    routerPush,
    setNav,
    remountStage,
    openSubPage,
    openTasksPage,
    closeSubPage,
    pageBack,
    setInnerBack,
    setInstanceTab,
    reloadInstanceTab,
    setTheme,
    pushLaunchLog,
    clearLaunchLogs,
    loadCrashReport,
    dismissCrash,
    showErrorDialog,
    dismissErrorDialog,
    refreshInstances,
    createInstance,
    deleteInstance,
    renameInstance,
    selectedInstanceId,
    selectedInstance,
    selectInstance,
    launchInstance,
    killInstance,
    stopInstance,
    runningInstances,
    platform,
    setPlatform,
    switchPlatform,
    platformSwapping,
    bedrockPackages,
    bedrockLoading,
    refreshBedrock,
    refreshBedrockCommunity,
    bedrockCommunityNonce,
    launchBedrock,
    bedrockLaunching,
    bedrockInstances,
    bedrockInstancesLoading,
    bedrockMounts,
    bedrockMountErrors,
    bedrockInstallerDir,
    refreshBedrockInstances,
    createBedrockInstance,
    importBedrockPortable,
    launchBedrockInstance,
    cancelBedrockLaunch,
    deleteBedrockInstance,
    forgetBedrockInstance,
    refreshBedrockMount,
    bedrockContent,
    bedrockContentLoading,
    bedrockContentOf,
    refreshBedrockContent,
    refreshBedrockContentAll,
    importBedrockContent,
    installBedrockContent,
    deleteBedrockContent,
    setBedrockContentEnabled,
    openBedrockContentDir,
    bedrockVersions,
    bedrockVersionsLoading,
    refreshBedrockVersions,
    bedrockInstalling,
    bedrockActive,
    bedrockQueued,
    installBedrockVersion,
    bedrockAccount,
    refreshRunningInstances,
    loadVersions,
    enqueueInstall,
    installQueue,
    installQueueLength,
    queuedVersionIds,
    runningJob,
    cancelQueuedInstall,
    cancelDownload,
    cancelTask,
    dropAllDownloadTasks,
    clearDownloadResult,
    saveVersionClient,
    downloadVersionServer,
    loaderVersions,
    loadLoaderVersions,
    modApiVersions,
    loadModApiVersions,
    minecraftDir,
    gameFolders,
    selectedFolderId,
    selectFolder,
    folderDisplayName,
    folderScans,
    folderVersionCount,
    renameGameFolder,
    scanFolder,
    refreshGameFolder,
    clearGameFolder,
    addGameFolder,
    removeGameFolder,
    importModpack,
    installModpackFromUrl,
    runInstanceInstall,
    installResource,
    checkModUpdates,
    applyModUpdate,
    exportLaunchScript,
    exportModpack,
    installJava,
    restoreSession,
    accounts,
    loadAccounts,
    skinUrls,
    loadAccountSkins,
    sessionSkinUrl,
    authServers,
    loadAuthServers,
    refreshingAccountState,
    refreshAccountState,
    addAuthServer,
    removeAuthServer,
    deviceFlow,
    startMicrosoftLogin,
    cancelMicrosoftLogin,
    switchAccount,
    removeAccount,
    loginMode,
    setLoginMode,
    loginOffline,
    logout,
    loadSettings,
    saveSettings,
    quickPlayTarget,
    saveQuickPlayTarget,
    loadRooms,
    createRoom,
    refreshEasyTier,
    installEasyTier,
    loadRoomServer,
    saveRoomServer,
    easyTier,
    roomServer,
    removeRoom,
    setResourceKind,
    setResourceQuery,
    resetResourceFilters,
    searchResources,
    setResourcePage,
    loadResourceDetail,
    saveResourceFile,
    loadInstanceSettings,
    updateInstanceSettings,
    markAnnouncementShown,
  }
})

/* ------------------------------- 帮助函数 ------------------------------- */

/** 副页面 → 路由路径。 */
function subPath(p: SubPage): string {
  switch (p.kind) {
    case 'select':
      return '/select'
    case 'tasks':
      return '/tasks'
    case 'instance':
      return `/instance/${p.instanceId}/${p.tab}`
    case 'bedrock':
      return `/bedrock/${p.instanceId}/${p.tab}`
    case 'bedrockSelect':
      return '/bedrock-select'
    case 'bedrockSetup':
      return '/bedrock-setup'
    case 'resource': {
      const query = new URLSearchParams({ title: p.title })
      if (p.gameVersion) query.set('version', p.gameVersion)
      if (p.loader) query.set('loader', p.loader)
      return `/resource/${p.resourceKind}/${p.projectId}?${query.toString()}`
    }
    case 'help':
      return `/help/${p.entryId}?title=${encodeURIComponent(p.title)}`
    case 'version':
      return `/version/${p.versionId}`
    case 'accounts':
      return '/accounts'
  }
}

/** MC os rules 求值（仅当前平台是否允许）。 */

