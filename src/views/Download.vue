<script setup lang="ts">
/**
 * 下载页（极简黑白主题）：
 *   cat 由外壳路由参数传入（original / modpack / mod / world / resourcepack / datapack / shader）。
 *     · original：版本清单列表（分组折叠 + 一键进入版本详情）。
 *     · 其余六类：Modrinth 社区资源检索（筛选卡片 + 分页 + 详情副页面）。
 * 布局与交互参考同类启动器的下载页：
 *   名称 / 来源 / 游戏版本 / 加载器 / 类型 → 检索 → 结果列表 → 翻页。
 */
import { computed, ref, watch } from 'vue'
import type { ResourceKind, ResourceQuery, ResourceProject, ResourceSource, VersionEntry } from '../lib/types'
import type { BedrockVersion } from '../lib/bindings'
import { useAppStore } from '../stores/app'
import { categoryLabel, formatDownloads, formatRelativeTime, RESOURCE_CATEGORIES } from '../lib/modrinth'
import { oldestMcVersion } from '../lib/mcVersion'
import { call } from '../lib/bridge'
import { toast } from '../lib/toast'
import { ensureMcmod, mcmodInfo } from '../lib/mcmod'
import type { McmodInfo } from '../lib/mcmod'
import { readExtras } from './SettingsModel'
import type { BedrockChannel } from './SettingsModel'
import {
  BEDROCK_CATS,
  bedrockProjectUrl,
  loadBedrockFiles,
  pickInstallable,
  searchBedrockContent,
  type BedrockCat,
  type BedrockProject,
} from '../lib/curseforgeBedrock'
import AlxIcon from '../components/AlxIcon.vue'
import AlxLoading from '../components/AlxLoading.vue'
import AlxSelect from '../components/AlxSelect.vue'
import VersionRowActions from '../components/VersionRowActions.vue'
import { versionIconKey, versionRowIcon } from '../lib/versionIcons'

/** 分类 → 页头标题（与侧栏文案一致） */
const CAT_TITLE: Record<string, string> = {
  original: '原版游戏下载',
  modpack: '整合包',
  mod: '模组',
  world: '世界',
  resourcepack: '资源包',
  datapack: '数据包',
  shader: '光影包',
}

/** 社区资源分类 → 列表图标（与侧栏一致，见 icons.ts） */
const CAT_ICON: Record<string, string> = {
  original: 'package',
  modpack: 'minecraft',
  mod: 'puzzle',
  world: 'globe',
  resourcepack: 'image',
  datapack: 'grid',
  shader: 'sun',
}

/** 加载器筛选选项（只在 Mod 页、且选了具体游戏版本时显示该行）。 */
const LOADER_OPTIONS: Partial<Record<ResourceKind, string[]>> = {
  mod: ['forge', 'neoforge', 'fabric', 'quilt'],
}

const LOADER_LABELS: Record<string, string> = {
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
}

/** 下载源选项：全部 / Modrinth / CurseForge。 */
const SOURCE_OPTIONS: Array<{ value: ResourceSource; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'modrinth', label: 'Modrinth' },
  { value: 'curseforge', label: 'CurseForge' },
]

const SOURCE_LABELS: Record<string, string> = {
  all: '全部',
  modrinth: 'Modrinth',
  curseforge: 'CurseForge',
}

const props = defineProps<{ cat: string }>()

const store = useAppStore()

/* ------------------------------- 原版游戏 ------------------------------- */

/** ISO 时间 → `2026/09/15 19:23` */
function formatDateTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '未知'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 最新正式版 / 最新预览版（清单按时间倒序，取同类第一个） */
const latestRelease = computed(() => store.versions.find((v) => v.kind === 'release'))
const latestSnapshot = computed(() => store.versions.find((v) => v.kind === 'snapshot'))

/** 分类折叠组定义（key → 归组规则） */
const GROUP_DEFS: Array<{ key: string; title: string; match: (v: { id: string; kind: string }) => boolean }> = [
  {
    key: 'release',
    title: '正式版',
    match: (v) => versionIconKey(v.id, v.kind) === 'release',
  },
  {
    key: 'snapshot',
    title: '快照版',
    match: (v) => versionIconKey(v.id, v.kind) === 'snapshot',
  },
  {
    key: 'legacy',
    title: '远古版',
    match: (v) => versionIconKey(v.id, v.kind) === 'legacy',
  },
  {
    key: 'april',
    title: '愚人节版',
    match: (v) => versionIconKey(v.id, v.kind) === 'april',
  },
]

/** 折叠组展开状态（默认全部折叠，点击分组标题再展开） */
const expandedGroups = ref(new Set<string>())

function isGroupOpen(key: string): boolean {
  return expandedGroups.value.has(key)
}

function toggleGroup(key: string) {
  const next = new Set(expandedGroups.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  expandedGroups.value = next
}

/** 按版本类型分组（正式版 / 预览版 / 远古版 / 愚人节版） */
const versionGroups = computed(() =>
  GROUP_DEFS.map((g) => ({
    key: g.key,
    title: g.title,
    items: store.versions.filter((v) => g.match(v)),
  })),
)

/* ------------------------------ 分组分批渲染 ------------------------------
 * 快照版一组就有 700+ 行，一次全部建节点会让展开首帧明显卡顿。
 * 每组先渲染 GROUP_PAGE 条，点「显示更多」再追加一批。 */
const GROUP_PAGE = 40

const groupLimit = ref<Record<string, number>>({})

/** 分组当前应渲染的版本（未展开过多时就是全部）。 */
function visibleVersions(key: string, items: VersionEntry[]): VersionEntry[] {
  const limit = groupLimit.value[key] ?? GROUP_PAGE
  return items.length > limit ? items.slice(0, limit) : items
}

/** 该组还剩多少条没渲染。 */
function hiddenCount(key: string, total: number): number {
  return Math.max(0, total - (groupLimit.value[key] ?? GROUP_PAGE))
}

function showMore(key: string) {
  const next = (groupLimit.value[key] ?? GROUP_PAGE) + GROUP_PAGE * 3
  groupLimit.value = { ...groupLimit.value, [key]: next }
}

/** 点击版本行 → 进入版本详情页（加载器选择 + 开始下载）。 */
function openVersionPage(id: string) {
  store.openSubPage({ kind: 'version', versionId: id })
}

/* ------------------------------ 社区资源 ------------------------------ */

/** 当前分类是否为社区资源（原版之外全部走 Modrinth 检索，按 cat 切换内容） */
const isResource = computed(() => props.cat !== 'original')

const currentKind = computed(() => props.cat as ResourceKind)

/** 名称筛选：转发 store 查询（getter/setter 计算属性） */
const keyword = computed({
  get: () => store.resourceQuery.name,
  set: (v) => store.setResourceQuery({ name: v }),
})

/** 游戏版本筛选 */
const gameVersion = computed({
  get: () => store.resourceQuery.gameVersion,
  set: (v) => store.setResourceQuery({ gameVersion: v }),
})

/** 加载器筛选 */
const loader = computed({
  get: () => store.resourceQuery.loader,
  set: (v) => store.setResourceQuery({ loader: v }),
})

/** 类型（分类标签）筛选 */
const category = computed({
  get: () => store.resourceQuery.category,
  set: (v) => store.setResourceQuery({ category: v }),
})

/** 当前下载源（全部 / Modrinth / CurseForge）。 */
const source = computed(() => store.resourceQuery.source)

/** 下拉选项（首项为「不过滤」的空值）。 */
const versionChoices = computed(() => {
  const choices = versionOptions.value.map((id) => ({ value: id, label: id }))
  // 当前筛选 / 实例预填的版本可能不在正式版清单里（快照、加载器组合版本），补进选项避免显示空白
  const picked = store.resourceQuery.gameVersion.trim()
  if (picked && !versionOptions.value.includes(picked)) {
    choices.unshift({ value: picked, label: picked })
  }
  return [{ value: '', label: '全部版本' }, ...choices]
})

const loaderChoices = computed(() => [
  { value: '', label: '任意 Mod 加载器' },
  ...loaderOptions.value.map((l) => ({ value: l, label: LOADER_LABELS[l] ?? l })),
])

const categoryChoices = computed(() => [
  { value: '', label: '全部类型' },
  ...categoryOptions.value.map((c) => ({ value: c.slug, label: c.label })),
])

/** 列表项来源标签。 */
function sourceLabel(p: ResourceProject): string {
  return SOURCE_LABELS[p.source ?? 'modrinth'] ?? 'Modrinth'
}

/** 当前类型可用的加载器选项 */
const loaderOptions = computed(() => LOADER_OPTIONS[currentKind.value] ?? [])

/** 加载器只在 Mod 页、且已选择具体游戏版本时显示 */
const showLoaderFilter = computed(
  () => currentKind.value === 'mod' && Boolean(store.resourceQuery.gameVersion),
)

/** 当前类型可用的分类标签（静态列表，中文文案 + Modrinth slug） */
const categoryOptions = computed(() => RESOURCE_CATEGORIES[currentKind.value] ?? [])

/** 游戏版本下拉选项（正式版清单，最新在前；首项是「全部版本」） */
const versionOptions = computed(() =>
  store.versions.filter((v) => v.kind === 'release').map((v) => v.id),
)

/** 世界分类：Modrinth 没有 world 类型，仅 CurseForge 提供（classId 17）。 */
const isWorld = computed(() => currentKind.value === 'world')

/** 世界分类下隐藏 Modrinth 来源，避免选到必然为空的数据源。 */
const sourceOptions = computed(() =>
  isWorld.value ? SOURCE_OPTIONS.filter((o) => o.value !== 'modrinth') : SOURCE_OPTIONS,
)

/** 是否有筛选条件（用于重置按钮与空状态） */
const hasActiveFilters = computed(
  () =>
    Boolean(store.resourceQuery.name.trim()) ||
    Boolean(store.resourceQuery.gameVersion.trim()) ||
    Boolean(store.resourceQuery.loader) ||
    Boolean(store.resourceQuery.category) ||
    store.resourceQuery.source !== 'all',
)

/** 切换来源：立即按新来源重新检索（切换回已看过的来源会命中缓存）。 */
function setSource(v: string) {
  store.setResourceQuery({ source: v as ResourceSource })
  void store.searchResources()
}

/** 执行检索（点击「搜索」或名称框回车，输入变化不自动检索） */
function applyFilters() {
  void store.searchResources(true, true)
}

/** 重置条件：清空输入并重新检索，避免界面条件已清空、列表还停在旧结果。 */
function resetFilters() {
  store.resetResourceFilters()
  void store.searchResources(false, true)
}

/** 空状态里的「清除筛选」：清空并重新检索，避免列表停在旧条件 */
function clearFiltersAndSearch() {
  store.resetResourceFilters()
  void store.searchResources(true, true)
}

/* --------------------- 按当前实例自动筛选（下载设置开关） --------------------- */

/** 「按当前实例自动筛选」开关：读取界面层偏好，随设置页改动实时生效。 */
const autoFilterEnabled = computed(() => readExtras(store.settings).autoFilterDownload)

/** Mod 筛选可用的加载器集合（vanilla / optifine 等不参与搜索筛选）。 */
const MOD_LOADER_FILTERS = LOADER_OPTIONS.mod ?? []

/**
 * 开关开启时，进入资源分类页默认按当前选中实例预填：
 *   游戏版本一律带上；Mod 页再带上实例的加载器（仅限可筛选的四种）。
 * 预填后由分类 watch 统一触发检索，手动改筛选不受影响。
 */
function applyInstancePrefill(kind: string) {
  if (!autoFilterEnabled.value) return
  const inst = store.selectedInstance
  if (!inst) return
  const patch: Partial<ResourceQuery> = { gameVersion: inst.version }
  if (kind === 'mod' && MOD_LOADER_FILTERS.includes(inst.loader)) {
    patch.loader = inst.loader
  }
  store.setResourceQuery(patch)
}

/** 进入分类时同步资源类型与结果（setResourceKind 会清空旧结果，避免串类）。 */
watch(
  () => props.cat,
  (c) => {
    if (c === 'original') return
    store.setResourceKind(c as ResourceKind)
    // 世界只有 CurseForge 提供，若当前停在 Modrinth 则自动切回全部
    if (c === 'world' && store.resourceQuery.source === 'modrinth') {
      store.setResourceQuery({ source: 'all' })
    }
    applyInstancePrefill(c)
    void store.searchResources()
  },
  { immediate: true },
)

/** 清空游戏版本时同步清空隐藏的加载器条件，避免「看不见但生效」。 */
watch(
  () => store.resourceQuery.gameVersion,
  (v) => {
    if (!v && store.resourceQuery.loader) store.setResourceQuery({ loader: '' })
  },
)

/** 进入分类 / 换页后，为列表项按需补齐 MC百科中文名（不阻塞检索）。 */
watch(
  () => store.resourceProjects,
  (list) => {
    for (const p of list) ensureMcmod(p.title)
  },
  { immediate: true },
)

/** 加载器顺序：运行环境摘要取第一个命中的加载器。 */
const LOADER_ORDER = ['forge', 'neoforge', 'fabric', 'quilt'] as const

/** 运行环境摘要：加载器 + 支持的最低游戏版本（如 `Fabric 1.13+`）。 */
function projectRuntime(p: ResourceProject): string {
  const loader = LOADER_ORDER.find((key) => p.categories.includes(key))
  const oldest = oldestMcVersion(p.versions ?? [])
  return [loader ? (LOADER_LABELS[loader] ?? loader) : '', oldest ? `${oldest}+` : '']
    .filter(Boolean)
    .join(' ')
}

/** 列表显示名：MC百科有中文时「中文 | 英文」，否则保持原名。 */
function projectName(p: ResourceProject): Pick<McmodInfo, 'primary' | 'secondary'> {
  const info = mcmodInfo(p.title)
  return info ?? { primary: p.title }
}

/** 「转到 MC百科」：仅在该项目被 MC百科收录时出现。 */
function openMcmod(p: ResourceProject) {
  const info = mcmodInfo(p.title)
  if (!info?.url) return
  void call('open_external', { url: info.url }).catch(() => toast.error('无法打开 MC百科'))
}

/** 条目标签：取分类 slug 的前三个（中文文案） */
function projectTags(p: ResourceProject): string[] {
  const unique: string[] = []
  for (const c of p.categories) {
    if (!unique.includes(c)) unique.push(c)
  }
  return unique.slice(0, 3)
}

/** 点击条目上的标签 → 直接按该类型筛选 */
function filterByCategory(slug: string) {
  category.value = slug
  applyFilters()
}

/** 图标加载失败的条目（回退为分类图标，避免破图） */
const failedIcons = ref(new Set<string>())

function markIconFailed(id: string) {
  const next = new Set(failedIcons.value)
  next.add(id)
  failedIcons.value = next
}

/** 点击条目 → 资源详情副页面（把当前筛选条件带过去） */
function openResource(p: ResourceProject) {
  store.openSubPage({
    kind: 'resource',
    resourceKind: currentKind.value,
    projectId: p.projectId,
    title: p.title,
    gameVersion: store.resourceQuery.gameVersion.trim() || undefined,
    loader: store.resourceQuery.loader || undefined,
  })
}

/** 翻页（首页 / 上一页 / 页码 / 下一页 / 末页）。 */
const canPrev = computed(() => store.resourcePage > 0)
const totalPages = computed(() =>
  Math.max(1, Math.ceil(store.resourceTotal / store.resourcePageSize)),
)
const canNext = computed(() => store.resourcePage + 1 < totalPages.value)

function goPage(page: number) {
  store.setResourcePage(page)
}

/** 检索失败重试 */
function retrySearch() {
  void store.searchResources(true, true)
}

/* --------------------------- 基岩版（商店包） --------------------------- */

/** 当前看哪个通道：正式 / Beta / 预览（面板参考 Java 页的分组，不混在一起）。 */
const bedrockChannel = ref<BedrockChannel>(readExtras(store.settings).bedrockChannel)

/** 通道按钮：版本库里的通道标记 0 / 1 / 2 一一对应。 */
const BEDROCK_CHANNELS: Array<{ key: BedrockChannel; label: string }> = [
  { key: 'release', label: '正式版' },
  { key: 'beta', label: 'Beta 版' },
  { key: 'preview', label: '预览版' },
]

/** 包类型：老版本是 UWP（appx），1.21.120 起换成 GDK（MSIXVC）——同一通道里两者都有。 */
type BedrockPackKind = 'all' | 'uwp' | 'gdk'
const bedrockPackKind = ref<BedrockPackKind>('all')

// 设置是异步加载的：拿不到落盘偏好前先按正式版，拿到后再对齐一次默认通道。
let bedrockChannelTouched = false
watch(
  () => readExtras(store.settings).bedrockChannel,
  (ch) => {
    if (!bedrockChannelTouched && ch !== bedrockChannel.value) {
      bedrockChannel.value = ch
      bedrockLimit.value = 20
    }
  },
)

/** 一次最多渲染多少条：基岩版有 400+ 版本，全量渲染会卡列表。 */
const bedrockLimit = ref(20)

const bedrockList = computed(() =>
  store.bedrockVersions.filter(
    (v) =>
      v.channel === bedrockChannel.value &&
      (bedrockPackKind.value === 'all' ||
        (bedrockPackKind.value === 'gdk' ? v.gdk : !v.gdk)),
  ),
)

const bedrockVisible = computed(() => bedrockList.value.slice(0, bedrockLimit.value))

const bedrockHidden = computed(() => Math.max(0, bedrockList.value.length - bedrockLimit.value))

/** 本机已装的版本号集合：列表上直接标「已安装」，不用点进去才知道。 */
const bedrockInstalled = computed(() => new Set(store.bedrockPackages.map((p) => p.version)))

function switchBedrockChannel(next: BedrockChannel) {
  bedrockChannelTouched = true
  bedrockChannel.value = next
  bedrockLimit.value = 20
}

function switchBedrockPackKind(next: BedrockPackKind) {
  bedrockPackKind.value = next
  bedrockLimit.value = 20
}

/** 行内包类型：每条都标出来，不用靠猜哪一版开始换格式。 */
const PACK_KIND_LABEL: Record<BedrockPackKind, string> = {
  all: '',
  uwp: 'UWP（appx）',
  gdk: 'GDK（MSIXVC）',
}

const CHANNEL_LABEL: Record<string, string> = {
  release: '正式版',
  beta: 'Beta 版',
  preview: '预览版',
}

function showMoreBedrock() {
  bedrockLimit.value += 40
}

/* ------------------- 基岩版社区内容（CurseForge 基岩版游戏 78022） -------------------
 * 基岩版内容不是 Java 那套加载器 + classId，走独立的 CurseForge 分类：
 * 世界 6913 / 资源包 6929 / 行为包 4984 / 皮肤包 6925。
 * 文件是 .mcworld / .mcpack / .mcaddon，下载后直接导入当前选中实例的内容目录。 */

/** 路由分类 → 内容类型：侧栏「资源」下的四个入口各落一类，类型不在页内重复切换。 */
const BC_ROUTE_CAT: Record<string, BedrockCat> = {
  'bc-world': 'world',
  'bc-resourcepack': 'resourcepack',
  'bc-behaviorpack': 'behavior',
  'bc-skin': 'skin',
}

const bcCat = ref<BedrockCat>('world')
const bcKeyword = ref('')
const bcItems = ref<BedrockProject[]>([])
const bcTotal = ref(0)
const bcPage = ref(0)
/** 一页 20 条：与 Java 资源列表同一密度。 */
const BC_PAGE_SIZE = 20
const bcLoading = ref(false)
const bcError = ref('')
/** 正在安装的项目 id（同一时刻只装一个）。 */
const bcInstalling = ref('')
const failedBcIcons = ref(new Set<string>())

const bcMeta = computed(() => BEDROCK_CATS.find((c) => c.key === bcCat.value) ?? BEDROCK_CATS[0])

/** 分类 → 行内图标（世界用地球，资源包用图片，行为包用拼图，皮肤用衣服）。 */
const BC_ICON: Record<BedrockCat, string> = {
  world: 'globe',
  resourcepack: 'image',
  behavior: 'puzzle',
  skin: 'shirt',
}
const bcPages = computed(() => Math.max(1, Math.ceil(bcTotal.value / BC_PAGE_SIZE)))
const bcCanPrev = computed(() => bcPage.value > 0 && !bcLoading.value)
const bcCanNext = computed(() => bcPage.value + 1 < bcPages.value && !bcLoading.value)

/** 当前分类路由：original 只放商店包版本清单，bc-* 各放一类社区内容。 */
const bcRoute = computed(() => String(store.route.params.cat ?? 'original'))
const bcShowResources = computed(() => bcRoute.value in BC_ROUTE_CAT)
const bcShowVersions = computed(() => !bcShowResources.value)

/** 内容装进谁：必须是已经选中的基岩版实例（本机版本没有独立内容目录）。 */
const bedrockContentInstance = computed(() => {
  const id = readExtras(store.settings).bedrockInstanceId
  return id ? store.bedrockInstances.find((i) => i.id === id) ?? null : null
})

async function loadBedrockContent() {
  if (bcLoading.value) return
  bcLoading.value = true
  bcError.value = ''
  try {
    const result = await searchBedrockContent({
      cat: bcCat.value,
      name: bcKeyword.value,
      page: bcPage.value,
      pageSize: BC_PAGE_SIZE,
    })
    bcItems.value = result.projects
    bcTotal.value = result.total
  } catch (e) {
    bcItems.value = []
    bcTotal.value = 0
    bcError.value = (e as Error).message || '读取失败'
  } finally {
    bcLoading.value = false
  }
}

/** 路由分类 → 当前内容类型（进入 /download/bc-skin 这类地址时同步一次）。 */
function syncBcCatFromRoute() {
  const hit = BC_ROUTE_CAT[bcRoute.value]
  if (!hit || hit === bcCat.value) return
  bcCat.value = hit
  bcPage.value = 0
}

watch(bcRoute, (cat) => {
  if (!(cat in BC_ROUTE_CAT)) return
  syncBcCatFromRoute()
  void loadBedrockContent()
})

function bcSearch() {
  bcPage.value = 0
  void loadBedrockContent()
}

/** 侧栏 / 头部的「刷新」只递信号，这里把当前这类资源重读一次（回到第一页）。 */
watch(
  () => store.bedrockCommunityNonce,
  () => {
    if (!bcShowResources.value) return
    bcPage.value = 0
    void loadBedrockContent()
  },
)

function bcGoPage(page: number) {
  if (page < 0 || page >= bcPages.value) return
  bcPage.value = page
  void loadBedrockContent()
}

function bcMarkIconFailed(id: string) {
  const next = new Set(failedBcIcons.value)
  next.add(id)
  failedBcIcons.value = next
}

/** 下载并导入到当前实例（下载走内核任务，进度在任务页看得到）。 */
async function installBedrockProject(p: BedrockProject) {
  const inst = bedrockContentInstance.value
  if (!inst) {
    toast.error('先在「实例选择」里建一个实例，社区内容要装进实例目录')
    return
  }
  if (bcInstalling.value) return
  bcInstalling.value = String(p.id)
  try {
    const files = await loadBedrockFiles(p.id)
    const file = pickInstallable(files, bcCat.value)
    if (!file) throw new Error('这个项目没有可直接下载的内容包')
    const path = await call<string>('download_file', {
      url: file.downloadUrl,
      dest: `cache/bedrock/${file.fileName}`,
      sha1: null,
      taskId: null,
      name: `${p.title} · ${file.name}`,
      versionId: null,
    })
    const imported = await store.importBedrockContent(inst.id, path)
    toast.success(`已导入 ${imported.length} 项到「${inst.name}」`)
  } catch (e) {
    toast.error(`安装失败：${(e as Error).message}`)
  } finally {
    bcInstalling.value = ''
  }
}

/** 筛选卡下方那行说明：说明内容从哪来、装到哪去，不弹提示。 */
const bcNote = computed(() =>
  bedrockContentInstance.value
    ? `内容来自 CurseForge 基岩版，下载后直接导入「${bedrockContentInstance.value.name}」`
    : '内容来自 CurseForge 基岩版，先在「实例选择」里建实例才能导入',
)

/** 在浏览器打开 CurseForge 项目页（没有站内详情页时给个真出口）。 */
async function openBedrockProject(p: BedrockProject) {
  try {
    await call('open_external', { url: bedrockProjectUrl(bcCat.value, p.slug) })
  } catch (e) {
    toast.error(`打开失败：${(e as Error).message}`)
  }
}

/** 基岩资源：点击整行进详情页（与 Java 版模组同一个页面，只是类型用 bc* 区分）。 */
const BC_DETAIL_KIND: Record<BedrockCat, string> = {
  world: 'bcworld',
  resourcepack: 'bcresourcepack',
  behavior: 'bcbehaviorpack',
  skin: 'bcskin',
}

function openBedrockDetail(p: BedrockProject) {
  store.openSubPage({
    kind: 'resource',
    resourceKind: BC_DETAIL_KIND[bcCat.value] as ResourceKind,
    projectId: `cf:${p.id}`,
    title: p.title,
  })
}

/** 列表里的安装按钮：UWP 走直链装包，GDK 走商店（点了拉起产品页并盯装完）。 */
async function installBedrockRow(v: BedrockVersion) {
  if (v.gdk) await store.installBedrockFromStore(v)
  else await store.installBedrockVersion(v)
}

/** 切到基岩版且清单还没读过时自动拉一次（切回来不重复请求，内核有缓存）。 */
watch(
  () => store.platform,
  (p) => {
    if (p !== 'bedrock') {
      // 切回 Java 版时别把 bc-* 这类基岩专用分类带回去（Java 那边没有这些页）
      if (bcRoute.value in BC_ROUTE_CAT) void store.routerPush('/download/original')
      return
    }
    syncBcCatFromRoute()
    if (store.bedrockVersions.length === 0) void store.refreshBedrockVersions()
    // 实例清单是「装到哪」的依据，进页面就要有，否则说明行会误报没实例
    if (store.bedrockInstances.length === 0) void store.refreshBedrockInstances()
    if (bcShowResources.value && bcItems.value.length === 0) void loadBedrockContent()
  },
  { immediate: true },
)
</script>

<template>
  <div class="page-view active sub-page download-page">
    <!-- ============ 基岩版（商店包，与 Java 页面同构但只做基岩版的事） ============ -->
    <template v-if="store.platform === 'bedrock'">
      <!-- 游戏：商店包版本清单（侧栏「基岩版」） -->
      <template v-if="bcShowVersions">
      <div class="version-card bedrock-download-card">
        <div class="bedrock-download-head">
          <div>
            <div class="version-card-title">基岩版</div>
            <div class="bedrock-download-desc">
              老 UWP 版本直接下商店包装进本机（同时最多两个，其余排队）；1.21.120 起的 GDK（MSIXVC）包要在 Microsoft Store 里由已购买基岩版的账户完成授权安装，这里点了会拉起商店产品页，装完自动检测接管。
            </div>
          </div>
          <button
            type="button"
            class="btn-download btn-ghost"
            :disabled="store.bedrockVersionsLoading"
            @click="store.refreshBedrockVersions(true)"
          >
            {{ store.bedrockVersionsLoading ? '正在读取…' : '刷新清单' }}
          </button>
        </div>

        <div class="bedrock-channel-row">
          <button
            v-for="c in BEDROCK_CHANNELS"
            :key="c.key"
            type="button"
            class="bedrock-channel"
            :class="{ active: bedrockChannel === c.key }"
            @click="switchBedrockChannel(c.key)"
          >
            {{ c.label }}
          </button>
          <span class="bedrock-count">共 {{ bedrockList.length }} 个</span>
        </div>

        <!-- 包类型：同一通道里既有老 UWP 也有新 GDK，分开筛才看得清 -->
        <div class="bedrock-pack-row">
          <span class="bedrock-pack-label">包类型</span>
          <div class="bedrock-channel-row">
            <button
              type="button"
              class="bedrock-channel"
              :class="{ active: bedrockPackKind === 'all' }"
              @click="switchBedrockPackKind('all')"
            >
              全部
            </button>
            <button
              type="button"
              class="bedrock-channel"
              :class="{ active: bedrockPackKind === 'uwp' }"
              @click="switchBedrockPackKind('uwp')"
            >
              UWP
            </button>
            <button
              type="button"
              class="bedrock-channel"
              :class="{ active: bedrockPackKind === 'gdk' }"
              @click="switchBedrockPackKind('gdk')"
            >
              GDK
            </button>
          </div>
        </div>
      </div>

      <div v-if="store.bedrockVersionsLoading && store.bedrockVersions.length === 0" class="download-page-loading">
        <AlxLoading text="正在读取基岩版版本清单…" />
      </div>

      <div v-else-if="store.bedrockVersions.length === 0" class="empty-state">
        <AlxIcon name="alert-circle" :size="32" />
        <div>没有读到基岩版版本清单</div>
        <button type="button" class="btn-download btn-ghost" @click="store.refreshBedrockVersions(true)">重试</button>
      </div>

      <div v-else-if="bedrockList.length === 0" class="empty-state">
        <AlxIcon name="info" :size="32" />
        <div>
          这一组合下还没有版本（{{ CHANNEL_LABEL[bedrockChannel] }} ·
          {{ bedrockPackKind === 'all' ? '全部包类型' : PACK_KIND_LABEL[bedrockPackKind] }}）
        </div>
        <div class="bedrock-empty-hint">换个通道或包类型看看，点「刷新清单」也能重新读一次</div>
      </div>

      <div v-else class="version-card">
        <div
          v-for="v in bedrockVisible"
          :key="`${v.version}-${v.channel}`"
          class="list-item version-row bedrock-version-row"
        >
          <div class="item-left">
            <div class="item-icon">
              <img :src="versionRowIcon(v.channel === 'release' ? 'release' : 'snapshot')" width="20" height="20" alt="" />
            </div>
            <div class="item-info">
              <div class="item-title">{{ v.version }}</div>
              <div class="item-desc">
                {{ CHANNEL_LABEL[v.channel] ?? '正式版' }} · {{ v.gdk ? PACK_KIND_LABEL.gdk : PACK_KIND_LABEL.uwp }}
                <template v-if="bedrockInstalled.has(v.version)"> · 本机已安装</template>
                <template v-else-if="v.gdk"> · 走 Microsoft Store 安装</template>
              </div>
            </div>
          </div>
          <button
            v-if="!bedrockInstalled.has(v.version)"
            type="button"
            class="btn-download"
            :disabled="
              (!v.gdk && (store.bedrockActive.includes(v.version) || store.bedrockQueued.includes(v.version))) ||
              (v.gdk && store.bedrockStoreWaiting)
            "
            @click="installBedrockRow(v)"
          >
            {{
              store.bedrockActive.includes(v.version)
                ? '安装中…'
                : store.bedrockQueued.includes(v.version)
                  ? '排队中…'
                  : v.gdk
                    ? store.bedrockStoreWaiting
                      ? '等待商店安装…'
                      : '通过商店安装'
                    : '下载并安装'
            }}
          </button>
          <span v-else class="bedrock-installed-tag">已安装</span>
        </div>

        <button
          v-if="bedrockHidden > 0"
          type="button"
          class="version-group-more"
          @click="showMoreBedrock"
        >
          显示更多（还剩 {{ bedrockHidden }} 个）
        </button>
      </div>
      </template>

      <!-- 资源：世界 / 资源包 / 行为包 / 皮肤包（CurseForge 基岩版游戏 78022，侧栏各给一个入口） -->
      <template v-else>
      <section class="resource-search-card">
        <div class="resource-filter-row">
          <div class="filter-field filter-field-name">
            <span class="filter-label">名称</span>
            <div class="filter-input-wrap">
              <AlxIcon name="search" :size="15" />
              <input
                v-model="bcKeyword"
                type="text"
                :placeholder="`搜索${bcMeta.label}...`"
                @keydown.enter="bcSearch"
              />
            </div>
          </div>
          <div class="filter-field filter-field-type">
            <span class="filter-label">类型</span>
            <span class="filter-static">{{ bcMeta.label }}</span>
          </div>
        </div>

        <div class="resource-filter-actions">
          <button type="button" class="btn-download search-submit" :disabled="bcLoading" @click="bcSearch">
            搜索
          </button>
          <span class="filter-note">{{ bcNote }}</span>
        </div>
      </section>

      <div v-if="bcLoading && bcItems.length === 0" class="download-page-loading">
        <AlxLoading :text="`正在读取${bcMeta.label}…`" />
      </div>

      <div v-else-if="bcError" class="resource-state-card">
        <AlxIcon name="alert-circle" :size="28" />
        <div class="resource-state-title">读取失败</div>
        <div class="resource-state-desc">{{ bcError }}</div>
        <button type="button" class="btn-download btn-ghost" @click="loadBedrockContent">重试</button>
      </div>

      <div v-else-if="bcItems.length === 0" class="resource-state-card">
        <AlxIcon :name="BC_ICON[bcCat]" :size="28" />
        <div class="resource-state-title">没有找到{{ bcMeta.label }}</div>
        <div class="resource-state-desc">{{ bcMeta.empty }}</div>
      </div>

      <template v-else>
        <div class="resource-results-card">
          <article
            v-for="p in bcItems"
            :key="p.id"
            class="resource-item"
            @click="openBedrockDetail(p)"
          >
            <div class="resource-item-icon">
              <img
                v-if="p.iconUrl && !failedBcIcons.has(String(p.id))"
                :src="p.iconUrl"
                :alt="p.title"
                @error="bcMarkIconFailed(String(p.id))"
              />
              <AlxIcon v-else name="minecraft" :size="22" />
            </div>
            <div class="resource-item-main">
              <span class="resource-item-title">
                <span class="resource-title-primary">{{ p.title }}</span>
              </span>
              <div class="resource-item-sub">
                <span class="resource-item-desc">{{ p.summary }}</span>
              </div>
              <div class="resource-item-meta">
                <span v-if="p.author" class="resource-meta-item">
                  <AlxIcon name="user" :size="12" />{{ p.author }}
                </span>
                <span class="resource-meta-item">
                  <AlxIcon name="download" :size="12" />{{ formatDownloads(p.downloads) }}
                </span>
                <span class="resource-meta-item">
                  <AlxIcon name="clock" :size="12" />{{ formatRelativeTime(p.dateModified) }}
                </span>
              </div>
            </div>
            <div class="bc-row-actions">
              <button
                type="button"
                class="icon-btn"
                title="在浏览器打开 CurseForge 项目页"
                @click.stop="openBedrockProject(p)"
              >
                <AlxIcon name="external" :size="15" />
              </button>
              <button
                type="button"
                class="btn-sub"
                :disabled="!!bcInstalling || !bedrockContentInstance"
                :title="
                  bedrockContentInstance
                    ? `下载并导入到「${bedrockContentInstance.name}」`
                    : '先建一个基岩版实例，内容才有地方放'
                "
                @click.stop="installBedrockProject(p)"
              >
                {{ bcInstalling === String(p.id) ? '安装中…' : '安装到实例' }}
              </button>
            </div>
          </article>
        </div>

        <div v-if="bcTotal > BC_PAGE_SIZE" class="resource-pager">
          <button type="button" class="icon-btn" title="第一页" :disabled="!bcCanPrev" @click="bcGoPage(0)">
            <AlxIcon name="chevrons-left" :size="16" />
          </button>
          <button
            type="button"
            class="icon-btn"
            title="上一页"
            :disabled="!bcCanPrev"
            @click="bcGoPage(bcPage - 1)"
          >
            <AlxIcon name="chevron-left" :size="16" />
          </button>
          <span class="resource-page-number">{{ bcPage + 1 }} / {{ bcPages }}</span>
          <button
            type="button"
            class="icon-btn"
            title="下一页"
            :disabled="!bcCanNext"
            @click="bcGoPage(bcPage + 1)"
          >
            <AlxIcon name="chevron-right" :size="16" />
          </button>
          <button
            type="button"
            class="icon-btn"
            title="最后一页"
            :disabled="!bcCanNext"
            @click="bcGoPage(bcPages - 1)"
          >
            <AlxIcon name="chevrons-right" :size="16" />
          </button>
        </div>
      </template>
      </template>
    </template>

    <!-- ============ 原版游戏下载 ============ -->
    <template v-else-if="!isResource">
      <!-- 版本清单加载中：占满整页并居中 -->
      <div v-if="store.versionsLoading" class="download-page-loading">
        <AlxLoading text="正在从版本清单源拉取可下载版本…" />
      </div>

      <!-- 版本清单加载失败（浏览器预览没有内核，不展示误导性报错） -->
      <div v-else-if="store.versionsError && !store.browserMode" class="empty-state">
        <AlxIcon name="alert-circle" :size="32" />
        <div>版本清单加载失败：{{ store.versionsError }}</div>
        <button type="button" class="btn-download btn-ghost" @click="store.loadVersions(true)">重试</button>
      </div>

      <!-- 没有版本数据时不渲染任何占位，避免空状态干扰 -->
      <template v-else-if="store.versions.length > 0">
        <!-- 最新版本卡片 -->
        <div v-if="latestRelease || latestSnapshot" class="version-card">
          <div class="version-card-title">最新版本</div>
          <div
            v-if="latestRelease"
            class="list-item list-clickable version-row"
            @click="openVersionPage(latestRelease.id)"
          >
            <div class="item-left">
              <div class="item-icon">
                <img :src="versionRowIcon('release')" width="20" height="20" alt="" />
              </div>
              <div class="item-info">
                <div class="item-title">{{ latestRelease.id }}</div>
                <div class="item-desc">最新正式版，发布于 {{ formatDateTime(latestRelease.releaseTime) }}</div>
              </div>
            </div>
            <VersionRowActions :version-id="latestRelease.id" />
          </div>
          <div
            v-if="latestSnapshot"
            class="list-item list-clickable version-row"
            @click="openVersionPage(latestSnapshot.id)"
          >
            <div class="item-left">
              <div class="item-icon">
                <img :src="versionRowIcon('snapshot')" width="20" height="20" alt="" />
              </div>
              <div class="item-info">
                <div class="item-title">{{ latestSnapshot.id }}</div>
                <div class="item-desc">最新快照版，发布于 {{ formatDateTime(latestSnapshot.releaseTime) }}</div>
              </div>
            </div>
            <VersionRowActions :version-id="latestSnapshot.id" />
          </div>
        </div>

        <!-- 分类折叠卡片 -->
        <div
          v-for="g in versionGroups"
          :key="g.key"
          class="version-card version-group"
          :class="{ open: isGroupOpen(g.key) }"
        >
          <button type="button" class="version-group-header" @click="toggleGroup(g.key)">
            <span class="version-group-title">
              {{ g.title }}
              <span class="version-group-count">{{ g.items.length }}</span>
            </span>
            <AlxIcon name="chevron-down" :size="18" class="version-group-chevron" />
          </button>
          <div class="version-group-body">
            <div class="version-group-inner" :inert="isGroupOpen(g.key) ? undefined : true">
              <div
                v-for="v in visibleVersions(g.key, g.items)"
                :key="v.id"
                class="list-item list-clickable version-row"
                @click="openVersionPage(v.id)"
              >
                <div class="item-left">
                  <div class="item-icon">
                    <img :src="versionRowIcon(g.key)" width="20" height="20" alt="" />
                  </div>
                  <div class="item-info">
                    <div class="item-title">{{ v.id }}</div>
                    <div class="item-desc">发布于 {{ formatDateTime(v.releaseTime) }}</div>
                  </div>
                </div>
                <VersionRowActions :version-id="v.id" />
              </div>
              <div v-if="g.items.length === 0" class="version-group-empty">暂无版本</div>
              <button
                v-else-if="hiddenCount(g.key, g.items.length) > 0"
                type="button"
                class="version-group-more"
                @click.stop="showMore(g.key)"
              >
                显示更多（还剩 {{ hiddenCount(g.key, g.items.length) }} 个）
              </button>
            </div>
          </div>
        </div>

      </template>
    </template>

    <!-- ============ 社区资源（整合包 / 模组 / 世界 / 资源包 / 数据包 / 光影包） ============ -->
    <template v-else>
      <!-- 筛选卡片：名称 + 来源 / 游戏版本 + 加载器 + 类型 / 按钮行 -->
        <section class="resource-search-card">
          <div class="resource-filter-row">
            <div class="filter-field filter-field-name">
              <span class="filter-label">名称</span>
              <div class="filter-input-wrap">
                <AlxIcon name="search" :size="15" />
                <input
                  v-model="keyword"
                  type="text"
                  :placeholder="`搜索${CAT_TITLE[cat] ?? '资源'}...`"
                  @keydown.enter="applyFilters"
                />
              </div>
            </div>
            <div class="filter-field filter-field-source">
              <span class="filter-label">来源</span>
              <AlxSelect
                :model-value="source"
                :options="sourceOptions"
                @update:model-value="setSource"
              />
            </div>
          </div>

          <div class="resource-filter-row">
            <div class="filter-field filter-field-version">
              <span class="filter-label">游戏版本</span>
              <AlxSelect
                :model-value="gameVersion"
                :options="versionChoices"
                @update:model-value="(v: string) => (gameVersion = v)"
              />
            </div>
            <div v-if="showLoaderFilter" class="filter-field">
              <span class="filter-label">加载器</span>
              <AlxSelect
                :model-value="loader"
                :options="loaderChoices"
                @update:model-value="(v: string) => (loader = v)"
              />
            </div>
            <div v-if="categoryOptions.length && source !== 'curseforge'" class="filter-field">
              <span class="filter-label">类型</span>
              <AlxSelect
                :model-value="category"
                :options="categoryChoices"
                @update:model-value="(v: string) => (category = v)"
              />
            </div>
          </div>

          <div class="resource-filter-actions">
            <button
              type="button"
              class="btn-download search-submit"
              :disabled="store.resourceLoading"
              @click="applyFilters"
            >
              搜索
            </button>
            <button type="button" class="btn-download btn-ghost" @click="resetFilters">重置条件</button>
            <button
              v-if="cat === 'modpack'"
              type="button"
              class="btn-download btn-ghost with-icon"
              @click="store.importModpack()"
            >
              <AlxIcon name="folder" :size="14" />
              <span>安装已有整合包</span>
            </button>
          </div>
        </section>

      <!-- 检索中：加载动画 -->
      <div v-if="store.resourceLoading" class="resource-results-card">
        <AlxLoading text="正在加载资源列表…" />
      </div>

      <!-- 检索失败（浏览器预览没有内核，不展示误导性的连接错误） -->
      <div v-else-if="store.resourceError && !store.browserMode" class="resource-state-card">
        <AlxIcon :name="isWorld ? 'clock' : 'alert-circle'" :size="28" />
        <div class="resource-state-title">
          {{ isWorld ? '世界资源暂不支持' : '暂时无法连接到社区资源源' }}
        </div>
        <div v-if="isWorld" class="resource-state-desc">
          CurseForge 服务正在审核中，世界资源暂时无法获取，请稍后再试。
        </div>
        <div v-else class="resource-state-desc">请检查网络后重试。错误详情：{{ store.resourceError }}</div>
        <button v-if="!isWorld" type="button" class="btn-download btn-ghost" @click="retrySearch">
          重试
        </button>
      </div>

      <!-- 无结果 -->
        <div v-else-if="store.resourceProjects.length === 0 && !store.browserMode" class="resource-state-card">
          <AlxIcon name="search" :size="28" />
          <div class="resource-state-title">没有找到相关资源</div>
          <div class="resource-state-desc">试试更换关键词，或放宽版本 / 加载器 / 类型筛选。</div>
          <button v-if="hasActiveFilters" type="button" class="btn-download btn-ghost" @click="clearFiltersAndSearch">
            清除筛选
          </button>
        </div>

        <!-- 资源结果列表（标题 + 标签 + 描述 / 版本范围 / 下载量 / 时间 / 来源） -->
        <template v-else>
          <div class="resource-results-card">
            <article
              v-for="p in store.resourceProjects"
              :key="p.projectId"
              class="resource-item"
              @click="openResource(p)"
            >
              <div class="resource-item-icon">
                <img
                  v-if="p.iconUrl && !failedIcons.has(p.projectId)"
                  :src="p.iconUrl"
                  :alt="p.title"
                  @error="markIconFailed(p.projectId)"
                />
                <AlxIcon v-else :name="CAT_ICON[cat] ?? 'package'" :size="22" />
              </div>

              <div class="resource-item-main">
                <span class="resource-item-title">
                  <span class="resource-title-primary">{{ projectName(p).primary }}</span>
                  <template v-if="projectName(p).secondary">
                    <span class="resource-title-sep">|</span>
                    <span class="resource-title-secondary">{{ projectName(p).secondary }}</span>
                  </template>
                </span>
                <div class="resource-item-sub">
                  <span v-if="projectTags(p).length" class="resource-item-tags">
                    <button
                      v-for="c in projectTags(p)"
                      :key="c"
                      type="button"
                      class="resource-tag"
                      :title="`按类型「${categoryLabel(c)}」筛选`"
                      @click.stop="filterByCategory(c)"
                    >
                      {{ categoryLabel(c) }}
                    </button>
                  </span>
                  <span class="resource-item-desc">{{ p.description }}</span>
                </div>
                <div class="resource-item-meta">
                  <span v-if="projectRuntime(p)" class="resource-meta-item">
                    <AlxIcon name="settings" :size="12" />
                    {{ projectRuntime(p) }}
                  </span>
                  <span class="resource-meta-item">
                    <AlxIcon name="download" :size="12" />
                    {{ formatDownloads(p.downloads) }}
                  </span>
                  <span class="resource-meta-item">
                    <AlxIcon name="clock" :size="12" />
                    {{ formatRelativeTime(p.dateModified) }}
                  </span>
                  <span class="resource-meta-item">
                    <AlxIcon name="globe" :size="12" />
                    {{ sourceLabel(p) }}
                  </span>
                  <button
                    v-if="mcmodInfo(p.title)?.url"
                    type="button"
                    class="resource-meta-link"
                    title="转到 MC百科"
                    @click.stop="openMcmod(p)"
                  >
                    <AlxIcon name="external" :size="12" />
                    MC百科
                  </button>
                </div>
              </div>

              <AlxIcon name="chevron-right" :size="18" class="resource-item-chevron" />
            </article>
          </div>

          <!-- 翻页（首页 / 上一页 / 页码 / 下一页） -->
          <div v-if="store.resourceTotal > store.resourcePageSize" class="resource-pager">
            <button
              type="button"
              class="icon-btn"
              title="第一页"
              :disabled="!canPrev"
              @click="goPage(0)"
            >
              <AlxIcon name="chevrons-left" :size="16" />
            </button>
            <button
              type="button"
              class="icon-btn"
              title="上一页"
              :disabled="!canPrev"
              @click="goPage(store.resourcePage - 1)"
            >
              <AlxIcon name="chevron-left" :size="16" />
            </button>
            <span class="resource-page-number">{{ store.resourcePage + 1 }} / {{ totalPages }}</span>
            <button
              type="button"
              class="icon-btn"
              title="下一页"
              :disabled="!canNext"
              @click="goPage(store.resourcePage + 1)"
            >
              <AlxIcon name="chevron-right" :size="16" />
            </button>
            <button
              type="button"
              class="icon-btn"
              title="最后一页"
              :disabled="!canNext"
              @click="goPage(totalPages - 1)"
            >
              <AlxIcon name="chevrons-right" :size="16" />
            </button>
          </div>
        </template>
      </template>
  </div>
</template>

<style scoped>
/* 基岩版社区内容：右侧两个动作（外链 + 安装到实例）同一行，不抢主体宽度 */
.bc-row-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
/* 筛选卡片里的说明文字：跟在按钮后面，弱于按钮 */
.filter-note {
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-sub);
}
</style>
