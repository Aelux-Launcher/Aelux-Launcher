<script setup lang="ts">
/**
 * 左侧导航栏（220px）：
 *   导航按模块分组切换 —— 启动页显示「基础」组，进入下载 / 设置 / 更多后
 *   侧栏切换为对应模块的分类菜单；底部固定账户区。
 *   视觉与交互 1:1 对应设计稿（nav-group / nav-item / account-card）。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppStore } from '../stores/app'
import { toast } from '../lib/toast'
import { confirmDialog, promptDialog } from '../lib/dialog'
import { extrasPatch, readExtras } from '../views/SettingsModel'
import { call } from '../lib/bridge'
import AlxIcon from './AlxIcon.vue'
import AccountAvatar from './AccountAvatar.vue'
import AuthServerModal from './AuthServerModal.vue'
import AuthLoginModal from './AuthLoginModal.vue'
import MicrosoftLoginModal from './MicrosoftLoginModal.vue'
import type { AuthServer, BedrockContentKind, StoredAccount, StoredFolder } from '../lib/types'
import { t } from '../lib/i18n'

interface NavEntry {
  key: string
  label: string
  icon: string
  /** 条目名后面的小标签（Beta 等），不参与点击。 */
  badge?: string
}

const store = useAppStore()

/** 账户卡副文本：微软 = 正版账户，外置 = 外置登录，离线 = 离线账户。 */
const ACCOUNT_TYPE_LABEL: Record<string, string> = {
  microsoft: '正版账户',
  third: '外置登录',
  offline: '离线账户',
}

/** 账户卡 → 账户管理页（多账户列表）。 */
function openAccounts() {
  store.openSubPage({ kind: 'accounts' })
}

/**
 * 账户区刷新：页面 + 数据同时刷新。
 * 页面重挂 = 递增 stageNonce，舞台 :key 变化让当前页瞬时重渲染，
 * 把卡顿 / 错位的界面状态整体归位；不经过 location.reload
 * （整窗重启、白屏，头像与列表闪没），所以没有整页闪烁。
 * 数据（账户 / 会话 / 认证服务器 / 实例）与页面重挂并行进行，
 * 完成后统一反馈；store 内的「数据未变化就不替换」短路仍在，
 * 头像皮肤由 AccountAvatar 预加载完成后才切换。
 */
const refreshingAccount = ref(false)

/** 转圈最短展示时长（ms）：刷新太快时动画不至一闪而过。 */
const REFRESH_SPIN_MIN_MS = 700

/** 平台切换：侧栏账户行的 Java 版 / 基岩版开关。 */
async function togglePlatform() {
  await store.setPlatform(store.platform === 'bedrock' ? 'java' : 'bedrock')
}

/* 基岩版只认微软账户：Java 侧登录过的微软账户直接共用，不需要再登一次。 */
const isBedrock = computed(() => store.platform === 'bedrock')

/** 账户卡上要显示的那个账户：Java 用当前游戏账户，基岩用已存的微软账户。 */
const shownAccount = computed(() => {
  if (isBedrock.value) {
    const msa = store.bedrockAccount
    return msa ? { username: msa.username, uuid: msa.uuid, type: msa.type } : null
  }
  const s = store.session
  return s ? { username: s.username, uuid: s.uuid, type: s.type } : null
})

const accountSubLabel = computed(() =>
  isBedrock.value ? 'Microsoft 账户' : ACCOUNT_TYPE_LABEL[store.session?.type ?? ''] ?? '正版账户',
)

const accountEmptyTitle = computed(() => (isBedrock.value ? '未登录微软账户' : '没有游戏账户'))

const accountEmptyHint = computed(() =>
  isBedrock.value ? '点此登录微软账户' : '点击此处添加账户',
)

/** 点账户卡：基岩版没微软账户就直接走微软登录，有就进账户管理页。 */
function openAccountEntry() {
  if (isBedrock.value && !store.bedrockAccount) {
    microsoftModalOpen.value = true
    return
  }
  openAccounts()
}
async function refreshAccountView() {
  if (refreshingAccount.value) return
  refreshingAccount.value = true
  // 页面先瞬时重挂归位（防卡顿），数据重拉在后台并行，互不阻塞
  store.remountStage()
  const started = performance.now()
  try {
    const results = await Promise.allSettled([
      store.loadAccounts(),
      store.restoreSession(),
      store.loadAuthServers(),
      store.refreshInstances(),
    ])
    // 补足最短旋转时长，让刷新有可感知的回馈
    const remain = REFRESH_SPIN_MIN_MS - (performance.now() - started)
    if (remain > 0) await new Promise((resolve) => setTimeout(resolve, remain))
    // 成功不打扰（图标旋转本身就是回馈），只在有失败时带出第一条原因
    const failures = results.filter((r) => r.status === 'rejected')
    if (failures.length > 0) {
      const first = failures[0].reason
      const reason = first instanceof Error ? first.message : String(first)
      toast.warning(`刷新完成，${failures.length} 项失败：${reason}`)
    }
  } finally {
    refreshingAccount.value = false
  }
}

/** 各模块的侧栏分组（key 与路由参数一致；title / label 存语言包键，渲染时经 t() 取当前语言）。 */
const GROUPS: Record<string, Array<{ title: string; items: NavEntry[] }>> = {
  download: [
    {
      title: 'nav.game',
      items: [
        { key: 'original', label: 'nav.original', icon: 'package' },
        { key: 'modpack', label: 'nav.modpack', icon: 'minecraft' },
      ],
    },
    {
      title: 'nav.resource',
      items: [
        { key: 'mod', label: 'nav.mod', icon: 'puzzle' },
        { key: 'world', label: 'nav.world', icon: 'globe' },
        { key: 'resourcepack', label: 'nav.resourcepack', icon: 'image' },
        { key: 'datapack', label: 'nav.datapack', icon: 'grid' },
        { key: 'shader', label: 'nav.shader', icon: 'sun' },
      ],
    },
  ],
  settings: [
    {
      title: 'nav.javaEdition',
      items: [
        { key: 'global', label: 'nav.launchSettings', icon: 'play' },
        { key: 'java', label: 'nav.javaManager', icon: 'coffee' },
      ],
    },
    {
      title: 'nav.bedrock',
      items: [{ key: 'bedrock', label: 'nav.bedrockInstall', icon: 'grid' }],
    },
    {
      title: 'nav.launcher',
      items: [
        { key: 'general', label: 'nav.general', icon: 'layout' },
        { key: 'appearance', label: 'nav.appearance', icon: 'shirt' },
        { key: 'download', label: 'nav.downloadSettings', icon: 'download' },
      ],
    },
  ],
  more: [
    {
      title: 'nav.support',
      items: [
        { key: 'help', label: 'nav.help', icon: 'help-circle' },
        { key: 'about', label: 'nav.about', icon: 'info' },
        { key: 'feedback', label: 'nav.feedback', icon: 'message-square' },
        { key: 'logs', label: 'nav.logs', icon: 'file-text' },
      ],
    },
    {
      title: 'nav.community',
      items: [
        { key: 'online', label: 'nav.online', icon: 'globe', badge: 'BETA' },
        { key: 'rooms', label: 'nav.rooms', icon: 'user', badge: 'BETA' },
      ],
    },
  ],
}

/** 基础组（启动页态）：进入各模块的入口。 */
const BASE_GROUP: Array<{ title: string; items: NavEntry[] }> = [
  {
    title: 'nav.basic',
    items: [
      { key: 'download', label: 'nav.download', icon: 'download' },
      { key: 'settings', label: 'nav.settings', icon: 'settings' },
      { key: 'more', label: 'nav.more', icon: 'apps' },
    ],
  },
]

/** 当前侧栏应显示的模块：详情页保持来源模块，否则跟随路由。 */
const sideModule = computed(() => store.sideModule)

/** 当前是否在基岩版：侧栏内容要跟着平台换，不能留 Java 才有的入口。 */
const groups = computed(() => {
  if (sideModule.value === 'home') return BASE_GROUP
  const base = GROUPS[sideModule.value] ?? []
  if (!isBedrock.value) return base
  // 基岩版：和 Java 版一样分「游戏 / 资源」，游戏只有商店包清单，资源走 CurseForge 四类
  if (sideModule.value === 'download') {
    return [
      { title: 'nav.game', items: [{ key: 'original', label: 'nav.bedrock', icon: 'minecraft' }] },
      {
        title: 'nav.resource',
        items: [
          { key: 'bc-world', label: 'nav.world', icon: 'globe' },
          { key: 'bc-resourcepack', label: 'nav.resourcepack', icon: 'image' },
          { key: 'bc-behaviorpack', label: 'nav.behaviorpack', icon: 'puzzle' },
          { key: 'bc-skin', label: 'nav.skin', icon: 'shirt' },
        ],
      },
    ]
  }
  // 基岩版：设置按「基岩版 / 启动器」两组给，Java 运行时那组收起来
  if (sideModule.value === 'settings') {
    return base.filter((g) => g.title !== 'nav.javaEdition')
  }
  // 基岩版：联机 / 房间走的是 Java 实例的隧道，先收起
  if (sideModule.value === 'more') {
    return base
      .map((g) => (g.title === 'nav.community' ? { title: g.title, items: [] } : g))
      .filter((g) => g.items.length > 0)
  }
  return base
})

/** 当前高亮的分类 key（下载 / 设置 / 更多各自的子项）。 */
const activeKey = computed(() => {
  const m = sideModule.value
  if (m === 'download') {
    // 基岩版下载也按路由分类高亮（original = 版本清单，bc-* = 四类社区资源）
    if (isBedrock.value) return String(store.route.params.cat ?? 'original')
    return String(store.route.params.cat ?? store.navState.download)
  }
  if (m === 'settings') return String(store.route.params.sec ?? store.navState.settings)
  if (m === 'more') return String(store.route.params.sec ?? store.navState.more)
  return ''
})

function onNav(key: string) {
  const m = sideModule.value
  if (m === 'home') {
    store.setView(key as 'download' | 'settings' | 'more')
    return
  }
  store.setNav(m, key)
  void store.routerPush(`/${m}/${key}`)
}

/* ----- 下载分类刷新（侧栏项末尾的「刷新」按钮） ----- */

/** 正在刷新的分类 key：null = 空闲（同时防止重复点击）。 */
const refreshingKey = ref<string | null>(null)

/** 刷新图标至少旋转这么久，避免瞬时完成时动画一闪而过。 */
const MIN_REFRESH_SPIN_MS = 700

/** 版本设置页的「刷新」：游戏设置是初始化，其余面板重新加载数据。 */
async function refreshInstanceTab(key: string) {
  if (refreshingKey.value) return
  refreshingKey.value = key
  const started = performance.now()
  try {
    store.reloadInstanceTab(key)
    // 面板自己的 toast 会立即给出结果，这里只保证旋转动画有可感知的时长。
    const remain = MIN_REFRESH_SPIN_MS - (performance.now() - started)
    if (remain > 0) await new Promise((resolve) => setTimeout(resolve, remain))
  } finally {
    refreshingKey.value = null
  }
}

async function refreshCategory(key: string) {
  if (refreshingKey.value) return
  refreshingKey.value = key
  const started = performance.now()
  try {
    if (isBedrock.value) {
      // 版本页刷商店清单；资源页刷当前那类社区内容（列表状态在下载页，靠 nonce 通知它重读）
      if (key === 'original') await store.refreshBedrockVersions(true)
      else store.refreshBedrockCommunity()
    } else if (key === 'original') {
      // 用户主动点刷新：跳过 5 分钟缓存新鲜度，直接拉网络。
      await store.loadVersions(true)
      if (store.versionsError) toast.error(`版本列表刷新失败：${store.versionsError}`)
    } else {
      // 社区资源：按当前筛选条件重查，并重置到第一页（跳过缓存强制拉新）
      await store.searchResources(true, true)
      if (store.resourceError) toast.error(`资源列表刷新失败：${store.resourceError}`)
    }
  } finally {
    // 缓存命中时请求会瞬间返回；补足最短旋转时长，让刷新有可感知的回馈。
    const remain = MIN_REFRESH_SPIN_MS - (performance.now() - started)
    if (remain > 0) await new Promise((resolve) => setTimeout(resolve, remain))
    refreshingKey.value = null
  }
}

/* ------------------- 子页侧栏面板（子页替换导航区） ------------------- */

/** 当前是否处于带侧栏面板的子页（版本选择 / 账户管理 / 版本设置 / 基岩版各页）。 */
const sidePanelKind = computed(() => {
  const kind = store.subPage?.kind
  if (kind === 'select' || kind === 'accounts' || kind === 'instance') return kind
  // 基岩版三页各自一套侧栏：实例内容页（nav 组）/ 版本设置（nav 组）/ 实例选择（文件夹列表）
  if (kind === 'bedrock') return 'bedrock'
  if (kind === 'bedrockSetup') return 'bedrockSetup'
  if (kind === 'bedrockSelect') return 'bedrockSelect'
  return null
})

/* ----- 版本设置页：左栏切换 版本概览 / 游戏设置 / 自动安装 / 模组 / 资源包 / 世界 / 原理图 / 导出 ----- */

const INSTANCE_TABS = [
  { key: 'overall', label: 'nav.tabOverview', icon: 'layout' },
  { key: 'setup', label: 'nav.tabGameSettings', icon: 'settings' },
  { key: 'install', label: 'nav.tabAutoInstall', icon: 'package' },
  { key: 'mod', label: 'nav.tabMods', icon: 'puzzle' },
  { key: 'resourcepack', label: 'nav.tabResourcepacks', icon: 'shirt' },
  { key: 'world', label: 'nav.tabWorlds', icon: 'globe' },
  { key: 'schematic', label: 'nav.tabSchematics', icon: 'grid' },
  { key: 'export', label: 'nav.tabExport', icon: 'download' },
] as const

/** 当前版本设置标签（非该子页时回落「概览」）。 */
const instanceTab = computed(() => {
  const page = store.subPage
  return page && page.kind === 'instance' ? page.tab : 'overall'
})

/* ----- 基岩版：左栏切换 世界 / 资源包 / 行为包 / 模组，另给实例选择与版本设置入口 ----- */

const BEDROCK_TABS = [
  { key: 'worlds', label: 'nav.world', icon: 'globe' },
  { key: 'resourcepacks', label: 'nav.resourcepack', icon: 'image' },
  { key: 'behaviorpacks', label: 'nav.behaviorpack', icon: 'puzzle' },
  { key: 'mods', label: 'nav.mod', icon: 'package' },
] as const

/** 当前处在哪个基岩版页（内容页 / 实例选择 / 版本设置）。 */
const bedrockPanel = computed(() => {
  const page = store.subPage
  if (!page) return null
  return page.kind === 'bedrock' || page.kind === 'bedrockSelect' || page.kind === 'bedrockSetup'
    ? page.kind
    : null
})

const bedrockInstanceId = computed(() => {
  const page = store.subPage
  if (page && page.kind === 'bedrock') return page.instanceId
  // 版本设置页没带实例 id：回退到偏好里「当前实例」，这样在设置页也能直接切实例内容
  if (page && page.kind === 'bedrockSetup') return readExtras(store.settings).bedrockInstanceId
  return ''
})

const bedrockTab = computed(() => {
  const page = store.subPage
  return page && page.kind === 'bedrock' ? page.tab : 'worlds'
})

function gotoBedrockTab(tab: string) {
  const id = bedrockInstanceId.value
  if (!id) return
  void store.routerPush(`/bedrock/${id}/${tab}`)
}

/** 内容页的重新加载（只刷当前这一类，别把四类一起重读）。 */
const refreshingBedrockTab = ref<string | null>(null)
async function refreshBedrockTab(tab: string) {
  const id = bedrockInstanceId.value
  if (!id || refreshingBedrockTab.value) return
  refreshingBedrockTab.value = tab
  try {
    await store.refreshBedrockContent(id, tab as BedrockContentKind, true)
  } catch (e) {
    toast.warning(`重新加载失败：${(e as Error).message}`)
  } finally {
    refreshingBedrockTab.value = null
  }
}

/* ----- 基岩版实例选择页：侧栏是「文件夹列表」（每个实例 = 一个独立目录） ----- */

/** 当前选中的实例 id（写进界面偏好，和启动页共用）。 */
const activeBedrockInstanceId = computed(() => readExtras(store.settings).bedrockInstanceId)

/** 实例卡：名字 + 目录（读不到目录时退回提示，不显示空行）。 */
const bedrockInstanceCards = computed(() =>
  store.bedrockInstances.map((inst) => ({
    inst,
    dir: store.bedrockMounts[inst.id]?.instanceDir ?? '',
    active: activeBedrockInstanceId.value === inst.id,
  })),
)

/** 本机版本按版本号降序，第一项就是「用最新版本建实例」的目标。 */
const latestBedrockPackage = computed(() => {
  const list = [...store.bedrockPackages].sort((a, b) => {
    const pa = a.version.split('.').map((n) => Number(n) || 0)
    const pb = b.version.split('.').map((n) => Number(n) || 0)
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pb[i] ?? 0) - (pa[i] ?? 0)
      if (d !== 0) return d
    }
    return 0
  })
  return list[0] ?? null
})

/** 建实例按钮的忙碌标记（同一时刻只建一个）。 */
const creatingBedrockInstance = ref(false)

async function saveBedrockChoice(patch: { bedrockInstanceId?: string; bedrockInstance?: string }) {
  const extras = readExtras(store.settings)
  try {
    await store.saveSettings(extrasPatch({ ...extras, ...patch }))
  } catch (e) {
    toast.error(`保存选择失败：${(e as Error).message}`)
  }
}

/** 点实例卡：选中它并回到启动页（与实例选择页的行点击同一个动作）。 */
async function pickBedrockInstance(id: string) {
  if (activeBedrockInstanceId.value !== id) {
    await saveBedrockChoice({ bedrockInstanceId: id, bedrockInstance: '' })
    void store.refreshBedrockMount(id)
  }
  store.setView('home')
}

/** 从最新本机版本建一个实例并选中（基岩版没有整合包，这里只建独立存档实例）。 */
async function createBedrockInstanceFromLatest() {
  const pkg = latestBedrockPackage.value
  if (!pkg || creatingBedrockInstance.value) return
  creatingBedrockInstance.value = true
  try {
    const label = pkg.channel === 'preview' ? '预览版' : pkg.channel === 'beta' ? 'Beta 版' : '正式版'
    const inst = await store.createBedrockInstance(`${label} ${pkg.version}`, pkg.packageFamily)
    if (!inst) return
    await saveBedrockChoice({ bedrockInstanceId: inst.id, bedrockInstance: '' })
    void store.refreshBedrockMount(inst.id)
  } finally {
    creatingBedrockInstance.value = false
  }
}

async function openBedrockDir(path: string) {
  if (!path) return
  try {
    await call('open_folder_in_explorer', { path })
  } catch (e) {
    toast.error(`打开目录失败：${(e as Error).message}`)
  }
}

/** 删除实例（二级确认；存档与资源包目录一起删）。 */
async function removeBedrockInstance(id: string, name: string) {
  const ok = await confirmDialog({
    title: '删除基岩版实例',
    message: `「${name}」的实例目录（存档 / 资源包）会一起删除，删掉无法恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  await store.deleteBedrockInstance(id)
  if (activeBedrockInstanceId.value === id) await saveBedrockChoice({ bedrockInstanceId: '' })
}

/** 从侧栏进版本设置：先把目标实例选上，设置页才是对着它的。 */
async function openBedrockSetupFor(id: string) {
  if (activeBedrockInstanceId.value !== id) {
    await saveBedrockChoice({ bedrockInstanceId: id, bedrockInstance: '' })
    void store.refreshBedrockMount(id)
  }
  store.openSubPage({ kind: 'bedrockSetup' })
}

/* 菜单动作：先收起菜单再执行，避免菜单浮在已经切换的页面上 */
function openBedrockDirMenu(path: string) {
  folderMenuId.value = null
  void openBedrockDir(path)
}
function openBedrockSetupMenu(id: string) {
  folderMenuId.value = null
  void openBedrockSetupFor(id)
}
function removeBedrockInstanceMenu(id: string, name: string) {
  folderMenuId.value = null
  void removeBedrockInstance(id, name)
}

/* 进基岩实例选择页时，为每张实例卡读一次目录（只读状态查询，读完就缓存）。 */
watch(
  () => [sidePanelKind.value, store.bedrockInstances.length] as const,
  () => {
    if (sidePanelKind.value !== 'bedrockSelect') return
    for (const inst of store.bedrockInstances) {
      if (!store.bedrockMounts[inst.id]) void store.refreshBedrockMount(inst.id)
    }
  },
  { immediate: true },
)

/* ----- 版本选择页：文件夹列表 ----- */
/** 当前展开设置菜单的文件夹 id（null = 未展开）。 */
const folderMenuId = ref<string | null>(null)

function toggleFolderMenu(id: string) {
  folderMenuId.value = folderMenuId.value === id ? null : id
}

/** 点击菜单以外的地方收起菜单。 */
function closeFolderMenu() {
  folderMenuId.value = null
}

onMounted(() => document.addEventListener('click', closeFolderMenu))
onBeforeUnmount(() => document.removeEventListener('click', closeFolderMenu))

/** 正在刷新的文件夹 id（null = 空闲，同时防止重复点击）。 */
const refreshingFolderId = ref<string | null>(null)

/** 文件夹动作：重命名 / 打开 / 刷新 / 清空。 */
async function folderAction(action: 'rename' | 'open' | 'refresh' | 'clear', folderId: string) {
  folderMenuId.value = null
  const folder = store.gameFolders.find((f) => f.id === folderId)
  if (!folder) return

  if (action === 'open') {
    if (!folder.path) {
      toast.warning('该文件夹路径不可用')
      return
    }
    try {
      await call('open_folder_in_explorer', { path: folder.path })
    } catch (e) {
      toast.error(`打开失败：${(e as Error).message}`)
    }
    return
  }

  if (action === 'rename') {
    const r = await promptDialog({
      title: '重命名文件夹',
      message: '只修改启动器里显示的名称，不会改动磁盘目录。',
      fields: [
        {
          key: 'name',
          label: '文件夹名称',
          value: store.folderDisplayName(folder),
          placeholder: '例如 我的生存',
        },
      ],
      confirmText: '保存',
    })
    if (!r) return
    try {
      await store.renameGameFolder(folder.id, r.name ?? '')
    } catch (e) {
      toast.error(`重命名失败：${(e as Error).message}`)
    }
    return
  }

  if (action === 'refresh') {
    if (refreshingFolderId.value) return
    refreshingFolderId.value = folder.id
    const started = performance.now()
    try {
      await store.refreshGameFolder(folder.id)
    } catch (e) {
      toast.error(`刷新失败：${(e as Error).message}`)
    } finally {
      const remain = 600 - (performance.now() - started)
      if (remain > 0) await new Promise((resolve) => setTimeout(resolve, remain))
      refreshingFolderId.value = null
    }
    return
  }

  // 清空：危险操作，要求输入确认词后再执行
  const isCurrent = folder.type === 'current'
  const warning = isCurrent
    ? '\n这是启动器当前使用的游戏目录，清空后需要重新下载游戏本体。'
    : folder.type === 'official'
      ? '\n这是官方启动器的数据目录，清空会影响官方启动器中的游戏与存档。'
      : ''
  const r = await promptDialog({
    title: '清空文件夹',
    message:
      `将删除「${store.folderDisplayName(folder)}」内的全部文件（版本、存档、配置等），且无法恢复。` +
      warning +
      `\n\n路径：${folder.path}\n\n请输入「清空」以确认。`,
    fields: [{ key: 'confirm', label: '确认词', placeholder: '清空' }],
    confirmText: '清空',
    danger: true,
  })
  if (!r) return
  if ((r.confirm ?? '').trim() !== '清空') {
    toast.warning('确认词不正确，已取消')
    return
  }
  try {
    const result = await store.clearGameFolder(folder.id)
    const extra = result.instancesRemoved > 0 ? `，清理 ${result.instancesRemoved} 个实例` : ''
    toast.success(`文件夹已清空（删除 ${result.removed} 项${extra}）`)
  } catch (e) {
    toast.error(`清空失败：${(e as Error).message}`)
  }
}

/** 文件夹卡片副文本：当前文件夹显示实例数，外部文件夹显示扫描到的版本数。 */
function folderCountLabel(f: StoredFolder): string {
  if (f.type === 'current') return `${store.instances.length} 个实例`
  const count = store.folderVersionCount(f.id)
  return count === null ? '' : `${count} 个版本`
}

/** 删除已添加的文件夹。 */
async function deleteFolder(id: string) {
  const folder = store.gameFolders.find((f) => f.id === id)
  if (!folder) return
  const ok = await confirmDialog({
    title: '移除文件夹',
    message: `确定将文件夹「${store.folderDisplayName(folder)}」从列表中移除？不会删除磁盘上的任何文件。`,
    confirmText: '移除',
    danger: true,
  })
  if (!ok) return
  await store.removeGameFolder(id)
  if (store.selectedFolderId === id) store.selectFolder('current')
  toast.success('文件夹已从列表移除')
}

/* ----- 账户管理页：添加账户 ----- */

/** 微软账户：先弹窗确认，避免一点就跳转浏览器。 */
const microsoftModalOpen = ref(false)

function addMicrosoft() {
  microsoftModalOpen.value = true
}

async function startMicrosoftLogin() {
  microsoftModalOpen.value = false
  await store.startMicrosoftLogin()
}

async function addOffline() {
  const r = await promptDialog({
    title: '添加离线账户',
    message: '输入游戏用户名，将以本地身份加入游戏。',
    fields: [{ key: 'username', label: '用户名', placeholder: '例如 Steve' }],
    confirmText: '添加',
  })
  if (!r) return
  const name = r.username.trim()
  if (!name) {
    toast.warning('用户名不能为空')
    return
  }
  try {
    await store.loginOffline(name)
  } catch (e) {
    toast.error((e as Error).message)
  }
}

/** 添加外置登录认证服务器（两步弹窗）。 */
function addAuthServer() {
  authServerModalOpen.value = true
}

const authServerModalOpen = ref(false)

async function submitAuthServer(server: { name: string; url: string }) {
  try {
    await store.addAuthServer(server.name, server.url)
    authServerModalOpen.value = false
  } catch (e) {
    toast.error((e as Error).message)
  }
}

/** 服务器地址 → 域名（列表里作为描述显示，完整地址只放 hover title）。 */
function serverHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** 认证服务器行点击 → 添加该服务器的外置登录账户。 */
const authLoginOpen = ref(false)
const authLoginServer = ref<AuthServer | null>(null)

function openAuthLogin(server: AuthServer) {
  authLoginServer.value = server
  authLoginOpen.value = true
}

/** 外置登录：内核鉴权（authlib-injector / Yggdrasil），成功后落账户并切换会话。 */
async function submitAuthLogin(payload: { username: string; password: string }) {
  const server = authLoginServer.value
  if (!server) return
  authLoginOpen.value = false
  try {
    await call<StoredAccount>('authlib_login', {
      serverId: server.id,
      username: payload.username,
      password: payload.password,
    })
    await store.loadAccounts()
    await store.restoreSession()
  } catch (e) {
    toast.error(`外置登录失败：${(e as Error).message}`)
  }
}

/** 删除认证服务器（二级锁：弹窗确认）。 */
async function deleteAuthServer(id: string) {
  const srv = store.authServers.find((s) => s.id === id)
  if (!srv) return
  const ok = await confirmDialog({
    title: '删除认证服务器',
    message: `确定删除认证服务器「${srv.name}」？该操作不可撤销。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  await store.removeAuthServer(id)
  toast.success('认证服务器已删除')
}

/** 文件夹选中态（侧栏与内容区共享 store 状态）。 */
function selectFolder(f: StoredFolder) {
  folderMenuId.value = null
  store.selectFolder(f.id)
}
</script>

<template>
  <aside class="sidebar">
    <!-- 导航区：可滚动；账户区在滚动容器之外，固定于底部 -->
    <div class="sidebar-scroll">
      <!-- 版本选择页：侧栏切换为文件夹列表（子页侧栏） -->
      <div v-if="sidePanelKind === 'select'" class="folder-panel">
        <div class="folder-section-title">文件夹列表</div>

        <div
          v-for="f in store.gameFolders"
          :key="f.id"
          class="folder-card"
          :class="{ selected: store.selectedFolderId === f.id }"
          @click="selectFolder(f)"
        >
          <div class="folder-head">
            <span class="folder-name">{{ store.folderDisplayName(f) }}</span>
            <AlxIcon
              v-if="refreshingFolderId === f.id"
              name="refresh"
              :size="14"
              class="spinning"
            />
            <!-- 每个文件夹都有设置菜单（重命名 / 打开 / 刷新 / 清空） -->
            <button
              type="button"
              class="icon-btn"
              title="文件夹设置"
              @click.stop="toggleFolderMenu(f.id)"
            >
              <AlxIcon name="settings" :size="15" />
            </button>
            <!-- 添加的文件夹额外提供删除 -->
            <button
              v-if="f.type === 'added'"
              type="button"
              class="icon-btn account-remove"
              title="删除文件夹"
              @click.stop="deleteFolder(f.id)"
            >
              <AlxIcon name="trash" :size="15" />
            </button>
          </div>
          <div class="folder-path">
            {{ f.path || (f.type === 'current' ? '启动器数据目录' : '路径不可用') }}
            <template v-if="folderCountLabel(f)"> · {{ folderCountLabel(f) }}</template>
          </div>

          <!-- 设置菜单（点击别处自动收起） -->
          <div v-if="folderMenuId === f.id" class="folder-menu" @click.stop>
            <button type="button" @click="folderAction('rename', f.id)">重命名</button>
            <button type="button" @click="folderAction('open', f.id)">打开</button>
            <button type="button" @click="folderAction('refresh', f.id)">刷新</button>
            <button type="button" @click="folderAction('clear', f.id)">清空</button>
            <!-- 添加的文件夹可从设置菜单删除（二级锁确认） -->
            <button
              v-if="f.type === 'added'"
              type="button"
              class="danger"
              @click="deleteFolder(f.id)"
            >
              删除文件夹
            </button>
          </div>
        </div>

        <div class="folder-section-title">添加和导入</div>
        <button type="button" class="add-account-item" @click="store.addGameFolder">
          <AlxIcon name="plus" :size="18" />
          <span>
            <span class="main">添加已有文件夹</span>
            <span class="sub">扫描已有游戏目录</span>
          </span>
        </button>
        <button type="button" class="add-account-item" @click="store.importModpack">
          <AlxIcon name="package" :size="18" />
          <span>
            <span class="main">导入整合包</span>
            <span class="sub">支持 .mrpack</span>
          </span>
        </button>
      </div>

      <!-- 账户管理页：侧栏切换为添加账户 + 外置登录服务器（子页侧栏） -->
      <div v-else-if="sidePanelKind === 'accounts'" class="folder-panel">
        <div class="folder-section-title">添加账户</div>
        <button type="button" class="add-account-item" @click="addMicrosoft">
          <AlxIcon name="grid" :size="18" />
          <span>
            <span class="main">微软账户</span>
            <span class="sub">正版验证</span>
          </span>
        </button>
        <button type="button" class="add-account-item" @click="addOffline">
          <AlxIcon name="user" :size="18" />
          <span>
            <span class="main">离线模式</span>
            <span class="sub">本地身份</span>
          </span>
        </button>

        <!-- 已添加的外置登录服务器：依次显示在离线模式下方（完整地址仅 hover 显示） -->
        <div
          v-for="s in store.authServers"
          :key="s.id"
          class="auth-server-row clickable"
          :title="s.url"
          @click="openAuthLogin(s)"
        >
          <div class="auth-server-info">
            <div class="auth-server-name">{{ s.name }}</div>
            <div v-if="serverHost(s.url) !== s.name" class="auth-server-desc">
              {{ serverHost(s.url) }}
            </div>
          </div>
          <button
            type="button"
            class="icon-btn account-remove"
            title="删除认证服务器"
            @click.stop="deleteAuthServer(s.id)"
          >
            <AlxIcon name="x" :size="15" />
          </button>
        </div>
      </div>

      <!-- 版本设置页：侧栏切换为六个版本管理面板（子页侧栏） -->
      <div v-else-if="sidePanelKind === 'instance'">
        <div class="nav-group active">
          <div class="nav-title">{{ t('nav.instanceSetup') }}</div>
          <div
            v-for="item in INSTANCE_TABS"
            :key="item.key"
            role="button"
            tabindex="0"
            :class="['nav-item', instanceTab === item.key ? 'active' : '']"
            @click="store.setInstanceTab(item.key)"
            @keydown.enter.prevent="store.setInstanceTab(item.key)"
            @keydown.space.prevent="store.setInstanceTab(item.key)"
          >
            <AlxIcon :name="item.icon" :size="20" class="nav-icon" />
            {{ t(item.label) }}
            <!-- 游戏设置 = 初始化；其余管理页 = 重新加载数据（只在当前页显示） -->
            <button
              v-if="
                instanceTab === item.key &&
                item.key !== 'overall' &&
                item.key !== 'install' &&
                item.key !== 'export'
              "
              type="button"
              class="nav-item-action"
              :title="item.key === 'setup' ? t('nav.tabSetupInit') : `${t('common.reload')} ${t(item.label)}`"
              :disabled="refreshingKey !== null"
              @click.stop="refreshInstanceTab(item.key)"
            >
              <AlxIcon
                name="refresh"
                :size="15"
                :class="{ spinning: refreshingKey === item.key }"
              />
            </button>
          </div>
        </div>
      </div>

      <!-- 基岩版：实例内容四类 + 实例选择 / 版本设置入口（Java 版同一套 nav-group 版式；
           实例内容页与版本设置页共用这一套，选中的实例在哪个页都能直接切内容） -->
      <div v-else-if="sidePanelKind === 'bedrock' || sidePanelKind === 'bedrockSetup'">
        <div v-if="bedrockInstanceId" class="nav-group active">
          <div class="nav-title">{{ t('nav.instanceContent') }}</div>
          <div
            v-for="item in BEDROCK_TABS"
            :key="item.key"
            role="button"
            tabindex="0"
            :class="['nav-item', bedrockTab === item.key ? 'active' : '']"
            @click="gotoBedrockTab(item.key)"
            @keydown.enter.prevent="gotoBedrockTab(item.key)"
            @keydown.space.prevent="gotoBedrockTab(item.key)"
          >
            <AlxIcon :name="item.icon" :size="20" class="nav-icon" />
            {{ t(item.label) }}
            <button
              v-if="bedrockTab === item.key"
              type="button"
              class="nav-item-action"
              :title="`${t('common.reload')} ${t(item.label)}`"
              :disabled="refreshingBedrockTab !== null"
              @click.stop="refreshBedrockTab(item.key)"
            >
              <AlxIcon
                name="refresh"
                :size="15"
                :class="{ spinning: refreshingBedrockTab === item.key }"
              />
            </button>
          </div>
        </div>
        <div class="nav-group active">
          <div class="nav-title">{{ t('nav.bedrock') }}</div>
          <div
            role="button"
            tabindex="0"
            :class="['nav-item', bedrockPanel === 'bedrockSelect' ? 'active' : '']"
            @click="store.openSubPage({ kind: 'bedrockSelect' })"
            @keydown.enter.prevent="store.openSubPage({ kind: 'bedrockSelect' })"
            @keydown.space.prevent="store.openSubPage({ kind: 'bedrockSelect' })"
          >
            <AlxIcon name="grid" :size="20" class="nav-icon" />
            {{ t('bedrock.instanceSelect') }}
          </div>
          <div
            role="button"
            tabindex="0"
            :class="['nav-item', bedrockPanel === 'bedrockSetup' ? 'active' : '']"
            @click="store.openSubPage({ kind: 'bedrockSetup' })"
            @keydown.enter.prevent="store.openSubPage({ kind: 'bedrockSetup' })"
            @keydown.space.prevent="store.openSubPage({ kind: 'bedrockSetup' })"
          >
            <AlxIcon name="settings" :size="20" class="nav-icon" />
            {{ t('bedrock.instanceSetup') }}
          </div>
        </div>
      </div>

      <!-- 基岩版实例选择页：侧栏换成文件夹列表（每个实例 = 一个独立目录 + 新建入口） -->
      <div v-else-if="sidePanelKind === 'bedrockSelect'" class="folder-panel">
        <div class="folder-section-title">{{ t('bedrock.folderList') }}</div>

        <div
          v-for="c in bedrockInstanceCards"
          :key="c.inst.id"
          class="folder-card"
          :class="{ selected: c.active }"
          @click="pickBedrockInstance(c.inst.id)"
        >
          <div class="folder-head">
            <span class="folder-name">{{ c.inst.name }}</span>
            <!-- 与 Java 版一致：一张卡只留齿轮，其余动作（打开目录 / 版本设置 / 删除）进菜单 -->
            <button
              type="button"
              class="icon-btn"
              :title="t('bedrock.instanceMenu')"
              @click.stop="toggleFolderMenu(`bc:${c.inst.id}`)"
            >
              <AlxIcon name="settings" :size="15" />
            </button>
          </div>
          <div class="folder-path">
            {{ c.dir || t('bedrock.dirLoading') }}
            <template v-if="c.active"> · {{ t('bedrock.inUse') }}</template>
          </div>

          <!-- 设置菜单（点击别处自动收起） -->
          <div v-if="folderMenuId === `bc:${c.inst.id}`" class="folder-menu" @click.stop>
            <button type="button" @click="openBedrockDirMenu(c.dir)">{{ t('bedrock.openDir') }}</button>
            <button type="button" @click="openBedrockSetupMenu(c.inst.id)">
              {{ t('bedrock.instanceSetup') }}
            </button>
            <button type="button" class="danger" @click="removeBedrockInstanceMenu(c.inst.id, c.inst.name)">
              {{ t('bedrock.deleteInstance') }}
            </button>
          </div>
        </div>

        <div v-if="!bedrockInstanceCards.length" class="folder-empty">
          {{ t('bedrock.noInstanceYet') }}
        </div>

        <div class="folder-section-title">{{ t('bedrock.addAndImport') }}</div>
        <button
          type="button"
          class="add-account-item"
          :disabled="!latestBedrockPackage || creatingBedrockInstance"
          @click="createBedrockInstanceFromLatest"
        >
          <AlxIcon name="plus" :size="18" />
          <span>
            <span class="main">{{ t('bedrock.createInstance') }}</span>
            <span class="sub">
              {{
                latestBedrockPackage
                  ? t('bedrock.createInstanceSub', { version: latestBedrockPackage.version })
                  : t('bedrock.createInstanceNoPackage')
              }}
            </span>
          </span>
        </button>
        <button type="button" class="add-account-item" @click="store.setView('download')">
          <AlxIcon name="download" :size="18" />
          <span>
            <span class="main">{{ t('bedrock.downloadBedrock') }}</span>
            <span class="sub">{{ t('bedrock.downloadBedrockSub') }}</span>
          </span>
        </button>
      </div>

      <!-- 常规导航 -->
      <template v-else>
        <template v-for="group in groups" :key="group.title">
          <div class="nav-group active">
            <div class="nav-title">{{ t(group.title) }}</div>
            <div
              v-for="item in group.items"
              :key="item.key"
              role="button"
              tabindex="0"
              :class="['nav-item', activeKey === item.key ? 'active' : '']"
              @click="onNav(item.key)"
              @keydown.enter.prevent="onNav(item.key)"
              @keydown.space.prevent="onNav(item.key)"
            >
              <AlxIcon :name="item.icon" :size="20" class="nav-icon" />
              {{ t(item.label) }}
              <span v-if="item.badge" class="nav-badge">{{ item.badge }}</span>
              <button
                v-if="sideModule === 'download' && activeKey === item.key"
                type="button"
                class="nav-item-action"
                :title="`${t('common.refresh')} ${t(item.label)}`"
                :disabled="
                  refreshingKey !== null ||
                  (item.key === 'original' ? store.versionsLoading : store.resourceLoading)
                "
                @click.stop="refreshCategory(item.key)"
              >
                <AlxIcon
                  name="refresh"
                  :size="15"
                  :class="{ spinning: refreshingKey === item.key }"
                />
              </button>
            </div>
          </div>
        </template>
      </template>
    </div>

    <!-- 账户管理页：底部固定「添加认证服务器」 -->
    <div v-if="sidePanelKind === 'accounts'" class="account-section">
      <button type="button" class="add-account-item auth-server-add" @click="addAuthServer">
        <AlxIcon name="globe" :size="18" />
        <span>
          <span class="main">添加认证服务器</span>
          <span class="sub">外置登录 · authlib-injector</span>
        </span>
      </button>
    </div>

    <!-- 底部账户区：只在启动页（无子页）显示；子页与其它模块的侧栏不占这块高度。 -->
    <div v-else-if="sideModule === 'home' && !store.subPage" class="account-section">
      <div class="account-title">
        <span>账户</span>
        <!-- 平台切换：Java 版 ↔ 基岩版，和刷新按钮同一套图标按钮（hover 才显形） -->
        <button
          type="button"
          class="account-title-platform"
          :class="{ 'is-bedrock': store.platform === 'bedrock' }"
          :aria-label="store.platform === 'bedrock' ? '当前基岩版，点击切换到 Java 版' : '当前 Java 版，点击切换到基岩版'"
          :title="store.platform === 'bedrock' ? '当前：基岩版（点击切回 Java 版）' : '当前：Java 版（点击切换到基岩版）'"
          @click="togglePlatform"
        >
          <AlxIcon name="minecraft" :size="14" />
        </button>
        <button
          type="button"
          class="account-title-refresh"
          aria-label="刷新账户信息"
          title="刷新账户信息"
          :disabled="refreshingAccount"
          @click="refreshAccountView"
        >
          <AlxIcon name="refresh" :size="14" :class="{ spinning: refreshingAccount }" />
        </button>
      </div>
      <!-- 账户卡：Java 显示当前游戏账户；基岩版只认微软账户（Java 里登录过的直接共用） -->
      <button type="button" class="account-card" @click="openAccountEntry">
        <AccountAvatar
          v-if="shownAccount"
          class="account-avatar"
          :name="shownAccount.username"
          :type="shownAccount.type"
          :uuid="shownAccount.uuid"
          :skin-url="store.sessionSkinUrl"
          :size="32"
        />
        <div v-else class="account-avatar">
          <AlxIcon name="user" :size="18" />
        </div>
        <div class="account-info">
          <div class="main">{{ shownAccount ? shownAccount.username : accountEmptyTitle }}</div>
          <div class="sub">{{ shownAccount ? accountSubLabel : accountEmptyHint }}</div>
        </div>
      </button>
    </div>
    <!-- 添加认证服务器弹窗（两步；账户管理页底部按钮触发） -->
    <AuthServerModal
      :open="authServerModalOpen"
      @close="authServerModalOpen = false"
      @submit="submitAuthServer"
    />

    <!-- 外置登录账户弹窗（点击认证服务器条目触发） -->
    <AuthLoginModal
      :open="authLoginOpen"
      :server="authLoginServer"
      @close="authLoginOpen = false"
      @submit="submitAuthLogin"
    />

    <!-- 微软账户弹窗（确认后才跳转浏览器登录） -->
    <MicrosoftLoginModal
      :open="microsoftModalOpen"
      @close="microsoftModalOpen = false"
      @submit="startMicrosoftLogin"
    />
  </aside>
</template>
