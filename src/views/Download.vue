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
  searchBedrockContent,
  type BedrockCat,
  type BedrockProject,
} from '../lib/curseforgeBedrock'
import AlxIcon from '../components/AlxIcon.vue'
import AlxLoading from '../components/AlxLoading.vue'
import AlxSelect from '../components/AlxSelect.vue'
import VersionRowActions from '../components/VersionRowActions.vue'
import { versionIconKey, versionRowIcon } from '../lib/versionIcons'
import { bedrockRowIcon } from '../lib/bedrockIcons'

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
    // 基岩版分类（bc-all / bc-*）走基岩自己的检索，不能触发 Java 资源的搜索
    if (c === 'original' || c.startsWith('bc-')) return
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

/** 通道：正式 / Beta / 预览（和 Java 版一样按通道分组折叠，不再用一个下拉切通道）。 */
const BEDROCK_CHANNELS: Array<{ key: BedrockChannel; label: string }> = [
  { key: 'release', label: '正式版' },
  { key: 'beta', label: 'Beta 版' },
  { key: 'preview', label: '预览版' },
]

/** 包类型：老版本是 UWP（appx），1.21.120 起换成 GDK（MSIXVC）——同一通道里两者都有。 */
type BedrockPackKind = 'all' | 'uwp' | 'gdk'
const bedrockPackKind = ref<BedrockPackKind>('all')

/** 包类型下拉项：默认「全部」。 */
const BEDROCK_PACK_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'uwp', label: 'UWP（appx）' },
  { value: 'gdk', label: 'GDK（MSIXVC）' },
]

/** 一次最多渲染多少条：基岩版有 400+ 版本，全量渲染会卡列表。 */
const BEDROCK_PAGE_STEP = 20

/** 每个通道展开后先给 20 条，「显示更多」一次再加 20。 */
const bedrockLimits = ref<Record<string, number>>({})

/** 包类型过滤后的全部版本（版本库本身已按版本号降序）。 */
const bedrockFiltered = computed(() =>
  store.bedrockVersions.filter(
    (v) => bedrockPackKind.value === 'all' || (bedrockPackKind.value === 'gdk' ? v.gdk : !v.gdk),
  ),
)

/** 按通道分组的折叠卡：组头带计数，展开才是版本行（与 Java 版游戏下载同一结构）。 */
const bedrockGroups = computed(() =>
  BEDROCK_CHANNELS.map((c) => ({
    key: c.key,
    title: c.label,
    items: bedrockFiltered.value.filter((v) => v.channel === c.key),
  })),
)

/** 每个通道的最新一条：放「最新版本」卡里，一眼就能装。 */
const bedrockLatest = computed(() =>
  bedrockGroups.value
    .map((g) => ({ group: g, item: g.items[0] }))
    .filter((x): x is { group: (typeof bedrockGroups.value)[number]; item: (typeof store.bedrockVersions)[number] } =>
      Boolean(x.item),
    ),
)

/** 默认展开哪个通道：跟随设置里的「默认通道」，用户手动开合后不再干预。 */
const bedrockOpenGroups = ref<string[]>([])
let bedrockGroupTouched = false
watch(
  () => readExtras(store.settings).bedrockChannel,
  (ch) => {
    if (!bedrockGroupTouched && ch) bedrockOpenGroups.value = [ch]
  },
  { immediate: true },
)

function isBedrockGroupOpen(key: string): boolean {
  return bedrockOpenGroups.value.includes(key)
}

function toggleBedrockGroup(key: string) {
  bedrockGroupTouched = true
  bedrockOpenGroups.value = isBedrockGroupOpen(key)
    ? bedrockOpenGroups.value.filter((k) => k !== key)
    : [...bedrockOpenGroups.value, key]
}

function bedrockVisible(key: string, items: BedrockVersion[]): BedrockVersion[] {
  return items.slice(0, bedrockLimits.value[key] ?? BEDROCK_PAGE_STEP)
}

function bedrockHidden(key: string, total: number): number {
  return Math.max(0, total - (bedrockLimits.value[key] ?? BEDROCK_PAGE_STEP))
}

function showMoreBedrock(key: string) {
  bedrockLimits.value = { ...bedrockLimits.value, [key]: (bedrockLimits.value[key] ?? BEDROCK_PAGE_STEP) + BEDROCK_PAGE_STEP }
}

/** 本机已装的版本号集合：列表上直接标「已安装」，不用点进去才知道。 */
const bedrockInstalled = computed(() => new Set(store.bedrockPackages.map((p) => p.version)))

/** 行内包类型：每条都标出来，不用靠猜哪一版开始换格式。 */
const PACK_KIND_LABEL: Record<BedrockPackKind, string> = {
  all: '',
  uwp: 'UWP（appx）',
  gdk: 'GDK（MSIXVC）',
}

/** 行内安装按钮文字：下载 / 排队 / 商店授权，同一个按钮换三种说法。 */
function bedrockRowLabel(v: BedrockVersion): string {
  if (store.bedrockActive.includes(v.version)) return '安装中…'
  if (store.bedrockQueued.includes(v.version)) return '排队中…'
  if (v.gdk) return store.bedrockStoreWaiting ? '等待商店授权…' : '商店安装'
  return '下载并安装'
}

/** 安装按钮的 hover 说明：为什么有的版本只能走商店。 */
function bedrockRowTitle(v: BedrockVersion): string {
  if (!v.gdk) return '下载 appx 安装包并直接安装'
  const name = v.channel === 'preview' ? '预览版' : v.channel === 'beta' ? 'Beta 版' : '正式版'
  return `1.21.120 起${name}只发 GDK（MSIXVC）包，装包许可要由 Microsoft Store 登记，这里会拉起对应商店页并等你装完`
}

/** 同一条正在装或等着商店授权时按钮置灰，避免重复点。 */
function bedrockRowDisabled(v: BedrockVersion): boolean {
  if (v.gdk) return store.bedrockStoreWaiting
  return store.bedrockActive.includes(v.version) || store.bedrockQueued.includes(v.version)
}

/* ------------------- 基岩版社区内容（CurseForge 基岩版游戏 78022） -------------------
 * 基岩版内容不是 Java 那套加载器 + classId，走独立的 CurseForge 分类：
 * 世界 6913 / 资源包 6929 / 行为包 4984 / 皮肤包 6925。
 * 文件是 .mcworld / .mcpack / .mcaddon，下载后直接导入当前选中实例的内容目录。 */

/** 路由分类 → 内容类型：侧栏「资源」下的入口各落一类，另给一个「全部资源」跨类合并。 */
const BC_ROUTE_CAT: Record<string, BedrockCat> = {
  'bc-world': 'world',
  'bc-resourcepack': 'resourcepack',
  'bc-behaviorpack': 'behavior',
  'bc-skin': 'skin',
}
/** 「全部资源」页：四类各拉一页合并（CurseForge 只能按 classId 查，没法一次查全）。 */
const BC_ALL_ROUTE = 'bc-all'
const BC_CAT_ROUTE: Record<BedrockCat, string> = {
  world: 'bc-world',
  resourcepack: 'bc-resourcepack',
  behavior: 'bc-behaviorpack',
  skin: 'bc-skin',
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
const failedBcIcons = ref(new Set<string>())
/** 合并列表里每一条来自哪一类（进详情页时要用对的 kind）。 */
const bcItemCat = ref(new Map<number, BedrockCat>())

/** 当前分类路由：original 只放商店包版本清单，bc-* 各放一类社区内容，bc-all 是合并页。 */
const bcRoute = computed(() => String(store.route.params.cat ?? 'original'))
const bcShowResources = computed(
  () => bcRoute.value === BC_ALL_ROUTE || bcRoute.value in BC_ROUTE_CAT,
)
const bcShowVersions = computed(() => !bcShowResources.value)

/** 当前筛选的类型：跟随路由；「全部资源」页为 all。 */
const bcType = computed<BedrockCat | 'all'>(() => {
  if (bcRoute.value === BC_ALL_ROUTE) return 'all'
  return BC_ROUTE_CAT[bcRoute.value] ?? bcCat.value
})

/** 类型下拉：始终带「全部」，默认按当前路由落一项。 */
const bcTypeOptions = computed(() => [
  { value: 'all', label: '全部' },
  ...BEDROCK_CATS.map((c) => ({ value: c.key, label: c.label })),
])

const bcMeta = computed(() => BEDROCK_CATS.find((c) => c.key === bcCat.value) ?? BEDROCK_CATS[0])

/** 类型显示名：全部模式下不落具体某一类。 */
const bcTypeLabel = computed(() => (bcType.value === 'all' ? '全部资源' : bcMeta.value.label))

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

/** 内容装进谁：必须是已经选中的基岩版实例（本机版本没有独立内容目录）。 */
const bedrockContentInstance = computed(() => {
  const id = readExtras(store.settings).bedrockInstanceId
  return id ? store.bedrockInstances.find((i) => i.id === id) ?? null : null
})

/** 类型下拉切换：具体类型直接换路由（侧栏高亮跟着走），全部走 bc-all。 */
function pickBcType(value: string) {
  if (value !== 'all' && value === bcType.value) return
  bcPage.value = 0
  bcItems.value = []
  void store.routerPush(`/download/${value === 'all' ? BC_ALL_ROUTE : BC_CAT_ROUTE[value as BedrockCat]}`)
}

async function loadBedrockContent() {
  if (bcLoading.value) return
  bcLoading.value = true
  bcError.value = ''
  try {
    if (bcType.value === 'all') {
      // 四类各拉一页，按下载量合并排序（只给第一页，分页器在这种情况下不出现）
      const pages = await Promise.all(
        BEDROCK_CATS.map((c) =>
          searchBedrockContent({
            cat: c.key,
            name: bcKeyword.value,
            page: 0,
            pageSize: BC_PAGE_SIZE,
          }).catch(() => ({ total: 0, projects: [] as BedrockProject[] })),
        ),
      )
      const catMap = new Map<number, BedrockCat>()
      const merged: BedrockProject[] = []
      pages.forEach((res, i) => {
        for (const p of res.projects) {
          catMap.set(p.id, BEDROCK_CATS[i].key)
          merged.push(p)
        }
      })
      merged.sort((a, b) => b.downloads - a.downloads)
      bcItems.value = merged.slice(0, BC_PAGE_SIZE)
      bcItemCat.value = catMap
      bcTotal.value = pages.reduce((sum, r) => sum + r.total, 0)
      return
    }
    const result = await searchBedrockContent({
      cat: bcCat.value,
      name: bcKeyword.value,
      page: bcPage.value,
      pageSize: BC_PAGE_SIZE,
    })
    bcItems.value = result.projects
    bcItemCat.value = new Map(result.projects.map((p) => [p.id, bcCat.value]))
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
  if (cat !== BC_ALL_ROUTE && !(cat in BC_ROUTE_CAT)) return
  syncBcCatFromRoute()
  bcPage.value = 0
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

/** 基岩资源：点击整行进详情页（与 Java 版模组同一个页面，只是类型用 bc* 区分）。 */
const BC_DETAIL_KIND: Record<BedrockCat, string> = {
  world: 'bcworld',
  resourcepack: 'bcresourcepack',
  behavior: 'bcbehaviorpack',
  skin: 'bcskin',
}

function openBedrockDetail(p: BedrockProject) {
  const cat = bcItemCat.value.get(p.id) ?? bcCat.value
  store.openSubPage({
    kind: 'resource',
    resourceKind: BC_DETAIL_KIND[cat] as ResourceKind,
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
      if (bcRoute.value === BC_ALL_ROUTE || bcRoute.value in BC_ROUTE_CAT) {
        void store.routerPush('/download/original')
      }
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
      <!-- 包类型筛选 + 刷新：通道改成折叠组，这里只留必要的一项（老 UWP / 新 GDK） -->
      <section class="resource-search-card">
        <div class="resource-filter-row">
          <div class="filter-field filter-field-type">
            <span class="filter-label">包类型</span>
            <AlxSelect
              :model-value="bedrockPackKind"
              :options="BEDROCK_PACK_OPTIONS"
              @update:model-value="(v: string) => (bedrockPackKind = v as BedrockPackKind)"
            />
          </div>
          <button
            type="button"
            class="btn-download search-submit"
            :disabled="store.bedrockVersionsLoading"
            @click="store.refreshBedrockVersions(true)"
          >
            {{ store.bedrockVersionsLoading ? '正在读取…' : '刷新清单' }}
          </button>
        </div>
      </section>

      <div v-if="store.bedrockVersionsLoading && store.bedrockVersions.length === 0" class="download-page-loading">
        <AlxLoading text="正在读取基岩版版本清单…" />
      </div>

      <div v-else-if="store.bedrockVersions.length === 0" class="empty-state">
        <AlxIcon name="alert-circle" :size="32" />
        <div>没有读到基岩版版本清单</div>
        <button type="button" class="btn-download btn-ghost" @click="store.refreshBedrockVersions(true)">重试</button>
      </div>

      <div v-else-if="bedrockFiltered.length === 0" class="empty-state">
        <AlxIcon name="info" :size="32" />
        <div>这个包类型下还没有版本</div>
      </div>

      <template v-else>
        <!-- 最新版本：每个通道最新的一条，一眼能装（与 Java 版游戏下载首卡一致） -->
        <div v-if="bedrockLatest.length" class="version-card">
          <div class="version-card-title">最新版本</div>
          <div
            v-for="x in bedrockLatest"
            :key="`latest-${x.group.key}`"
            class="list-item version-row bedrock-version-row"
          >
            <div class="item-left">
              <div class="item-icon">
                <img :src="bedrockRowIcon(x.item.channel)" width="20" height="20" alt="" />
              </div>
              <div class="item-info">
                <div class="item-title">{{ x.item.version }}</div>
                <div class="item-desc">
                  {{ x.group.title }} · {{ x.item.gdk ? PACK_KIND_LABEL.gdk : PACK_KIND_LABEL.uwp }}
                  <template v-if="bedrockInstalled.has(x.item.version)"> · 本机已安装</template>
                </div>
              </div>
            </div>
            <button
              v-if="!bedrockInstalled.has(x.item.version)"
              type="button"
              class="btn-sub"
              :disabled="bedrockRowDisabled(x.item)"
              :title="bedrockRowTitle(x.item)"
              @click="installBedrockRow(x.item)"
            >
              {{ bedrockRowLabel(x.item) }}
            </button>
            <span v-else class="bedrock-installed-tag">已安装</span>
          </div>
        </div>

        <!-- 按通道折叠的完整清单：正式版 / Beta 版 / 预览版 -->
        <div
          v-for="g in bedrockGroups"
          :key="g.key"
          class="version-card version-group"
          :class="{ open: isBedrockGroupOpen(g.key) }"
        >
          <button type="button" class="version-group-header" @click="toggleBedrockGroup(g.key)">
            <span class="version-group-title">
              {{ g.title }}
              <span class="version-group-count">{{ g.items.length }}</span>
            </span>
            <AlxIcon name="chevron-down" :size="18" class="version-group-chevron" />
          </button>
          <div class="version-group-body">
            <div class="version-group-inner" :inert="isBedrockGroupOpen(g.key) ? undefined : true">
              <div
                v-for="v in bedrockVisible(g.key, g.items)"
                :key="`${v.version}-${v.channel}`"
                class="list-item version-row bedrock-version-row"
              >
                <div class="item-left">
                  <div class="item-icon">
                    <img :src="bedrockRowIcon(v.channel)" width="20" height="20" alt="" />
                  </div>
                  <div class="item-info">
                    <div class="item-title">{{ v.version }}</div>
                    <div class="item-desc">
                      {{ v.gdk ? PACK_KIND_LABEL.gdk : PACK_KIND_LABEL.uwp }}
                      <template v-if="bedrockInstalled.has(v.version)"> · 本机已安装</template>
                    </div>
                  </div>
                </div>
                <button
                  v-if="!bedrockInstalled.has(v.version)"
                  type="button"
                  class="btn-sub"
                  :disabled="bedrockRowDisabled(v)"
                  :title="bedrockRowTitle(v)"
                  @click="installBedrockRow(v)"
                >
                  {{ bedrockRowLabel(v) }}
                </button>
                <span v-else class="bedrock-installed-tag">已安装</span>
              </div>
              <div v-if="g.items.length === 0" class="version-group-empty">这个包类型下还没有版本</div>
              <button
                v-else-if="bedrockHidden(g.key, g.items.length) > 0"
                type="button"
                class="version-group-more"
                @click.stop="showMoreBedrock(g.key)"
              >
                显示更多（还剩 {{ bedrockHidden(g.key, g.items.length) }} 个）
              </button>
            </div>
          </div>
        </div>
      </template>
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
                :placeholder="`搜索${bcTypeLabel}...`"
                @keydown.enter="bcSearch"
              />
            </div>
          </div>
          <div class="filter-field filter-field-type">
            <span class="filter-label">类型</span>
            <AlxSelect
              :model-value="bcType"
              :options="bcTypeOptions"
              @update:model-value="pickBcType"
            />
          </div>
        </div>

        <div class="resource-filter-actions">
          <button type="button" class="btn-download search-submit" :disabled="bcLoading" @click="bcSearch">
            搜索
          </button>
          <span v-if="!bedrockContentInstance" class="filter-note">先在「实例选择」里建实例，内容才有地方放</span>
        </div>
      </section>

      <div v-if="bcLoading && bcItems.length === 0" class="download-page-loading">
        <AlxLoading :text="`正在读取${bcTypeLabel}…`" />
      </div>

      <div v-else-if="bcError" class="resource-state-card">
        <AlxIcon name="alert-circle" :size="28" />
        <div class="resource-state-title">读取失败</div>
        <div class="resource-state-desc">{{ bcError }}</div>
        <button type="button" class="btn-download btn-ghost" @click="loadBedrockContent">重试</button>
      </div>

      <div v-else-if="bcItems.length === 0" class="resource-state-card">
        <AlxIcon :name="bcType === 'all' ? 'grid' : BC_ICON[bcCat]" :size="28" />
        <div class="resource-state-title">没有找到{{ bcTypeLabel }}</div>
        <div class="resource-state-desc">换个关键词再搜一次。</div>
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
            <AlxIcon name="chevron-right" :size="18" class="resource-item-chevron" />
          </article>
        </div>

        <div v-if="bcTotal > BC_PAGE_SIZE && bcType !== 'all'" class="resource-pager">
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
/* 筛选卡片里的说明文字：跟在按钮后面，弱于按钮 */
.filter-note {
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-sub);
}

/* 版本行右侧的安装按钮：只占内容宽，别被 .btn-sub 的 flex:1 拉满整行 */
.bedrock-version-row .btn-sub {
  flex: 0 0 auto;
  min-width: 92px;
  padding: 0 16px;
  white-space: nowrap;
}

/* 基岩版本行图标：线性岩块和实例列表一致，不用 Java 版草方块贴图 */
.bedrock-version-row .item-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-sub);
}
</style>
