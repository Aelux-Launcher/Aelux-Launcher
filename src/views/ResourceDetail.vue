<script setup lang="ts">
/**
 * 社区资源详情页（副页面，极简黑白主题）。
 *
 * 布局参考同类启动器的资源详情页：
 *   信息卡（资源条目 + 下方按钮行）
 *   → 版本筛选 chip 卡（≥2 个版本才显示）
 *   → 版本卡（整行竖向堆叠、可折叠）：
 *       卡内先前置资源（必填依赖），再版本列表。
 *
 * 分组规则：
 *   - 按文件的「每一个游戏版本」建卡（不是只取第一个版本）；
 *   - 项目有多个加载器且是 Mod、版本号为标准格式时，按「加载器 + 版本」拆卡；
 *   - 从列表页带版本 / 加载器进入时，置顶一张「…（所选版本）」卡。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useAppStore } from '../stores/app'
import { call } from '../lib/bridge'
import { toast } from '../lib/toast'
import { confirmDialog } from '../lib/dialog'
import { ensureMcmod, mcmodInfo } from '../lib/mcmod'
import { resolveInstanceDir } from './instanceMeta'
import { readExtras } from './SettingsModel'
import { loadBedrockFiles, pickInstallable, type BedrockCat } from '../lib/curseforgeBedrock'
import type { ResourceKind, ResourceProject, ResourceVersion } from '../lib/types'
import {
  curseForgeBedrockProjectUrl,
  curseForgeProjectUrl,
  curseForgeRawId,
  isCurseForgeProjectId,
} from '../lib/curseforge'
import {
  categoryLabel,
  formatDownloads,
  formatRelativeTime,
  resourceKindForProjectType,
} from '../lib/modrinth'
import {
  compareMcVersions,
  groupVersionName,
  resolveVersionGrouping,
  sortVersionNamesDesc,
  uniqueVersionNames,
  versionRangeSummary,
} from '../lib/mcVersion'
import AlxIcon from '../components/AlxIcon.vue'
import AlxLoading from '../components/AlxLoading.vue'
import AlxModal from '../components/AlxModal.vue'
import AlxSelect from '../components/AlxSelect.vue'
import { copyText } from '../lib/clipboard'
/* 版本发布类型图标（Alpha / Beta / Release）。 */
import ALPHA_ICON from '../assets/release-types/alpha.png'
import BETA_ICON from '../assets/release-types/beta.png'
import RELEASE_ICON from '../assets/release-types/release.png'

const props = defineProps<{
  resourceKind: string
  projectId: string
  title: string
  gameVersion?: string
  loader?: string
}>()

const store = useAppStore()

/** 资源类型 → 中文名。 */
const KIND_TITLE: Record<string, string> = {
  mod: 'Mod',
  modpack: '整合包',
  datapack: '数据包',
  resourcepack: '资源包',
  shader: '光影包',
  world: '世界',
  /* 基岩版四类：与 Java 版同一套详情页，只是名字与来源站分区不同 */
  bcworld: '世界',
  bcresourcepack: '资源包',
  bcbehaviorpack: '行为包',
  bcskin: '皮肤包',
}

/** 基岩版资源：详情页只读展示（安装入口留在下载页，避免塞进 Java 实例）。 */
const isBedrockResource = computed(() => props.resourceKind.startsWith('bc'))

/** 资源类型 → 占位图标（见 icons.ts）。 */
const KIND_ICON: Record<string, string> = {
  mod: 'puzzle',
  modpack: 'minecraft',
  datapack: 'grid',
  resourcepack: 'image',
  shader: 'sun',
  world: 'globe',
  bcworld: 'globe',
  bcresourcepack: 'image',
  bcbehaviorpack: 'puzzle',
  bcskin: 'user',
}

/** 加载器 → 展示名（与加载器文案一致）。 */
const LOADER_LABELS: Record<string, string> = {
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
  iris: 'Iris',
  optifine: 'OptiFine',
  canvas: 'Canvas',
  datapack: '数据包',
  minecraft: '原版',
  paper: 'Paper',
  spigot: 'Spigot',
  bukkit: 'Bukkit',
  velocity: 'Velocity',
  waterfall: 'Waterfall',
}

/** 这些「标签」其实是加载器，不放进信息卡的分类标签里。 */
const LOADER_TAGS = new Set([
  'fabric',
  'forge',
  'neoforge',
  'quilt',
  'iris',
  'optifine',
  'canvas',
  'vanilla',
  'minecraft',
  'datapack',
  'paper',
  'spigot',
  'bukkit',
  'velocity',
  'waterfall',
])

/** 特殊版本分组（排序时排在所有正式版本之后）。 */
const SPECIAL_VERSION_NAMES = new Set(['快照版', '远古版', '未知版本'])

/* ------------------------------ 详情数据 ------------------------------ */

const project = computed(() => store.resourceDetailData?.project ?? null)
const versions = computed(() => store.resourceDetailData?.versions ?? [])
const dependencies = computed(() => store.resourceDetailData?.dependencies ?? [])

/** 项目名：优先取详情里的标题，路由参数兜底（复制名称用）。 */
const pageTitle = computed(() => project.value?.title || props.title || '资源详情')

/**
 * 是否 CurseForge 项目：详情还没回来时按路由里的 `cf:` 前缀判断，
 * 避免「转到来源站」按钮和来源标签在加载期间误显示 Modrinth。
 */
const isCurseForgeProject = computed(
  () => project.value?.source === 'curseforge' || isCurseForgeProjectId(props.projectId),
)

/** 来源站名称（列表标签与跳转按钮共用）。 */
const sourceSiteName = computed(() => (isCurseForgeProject.value ? 'CurseForge' : 'Modrinth'))

/** MC百科信息（中文名 + 条目地址）；未收录为 undefined。 */
const mcInfo = computed(() => (project.value ? mcmodInfo(project.value.title) : undefined))

/** 展示名：MC百科有中文时「中文 | 英文」，否则退回「标题 | slug」。 */
const displayName = computed(() => {
  const info = mcInfo.value
  if (info) return { primary: info.primary, secondary: info.secondary }
  return { primary: project.value?.title || props.title || '', secondary: project.value?.slug }
})

/** 项目就绪 / 切换时补齐 MC百科信息（后台请求，不阻塞详情加载）。 */
watch(
  () => project.value?.title,
  (title) => {
    if (title) ensureMcmod(title)
  },
  { immediate: true },
)

/** 版本按发布时间倒序（分组与筛选都基于该顺序，最新在前）。 */
const sortedVersions = computed(() =>
  [...versions.value].sort((a, b) => {
    const at = new Date(a.datePublished).getTime()
    const bt = new Date(b.datePublished).getTime()
    return (Number.isNaN(bt) ? 0 : bt) - (Number.isNaN(at) ? 0 : at)
  }),
)

/**
 * 更新时间文案：优先项目自带的 dateModified；
 * 上游缺这个字段时退到「最新一个版本的发布时间」；两者都没有才显示「—」。
 */
const updatedLabel = computed(() => {
  const direct = formatRelativeTime(project.value?.dateModified ?? '')
  if (direct !== '未知') return direct
  const newest = sortedVersions.value[0]?.datePublished
  if (newest) {
    const fallback = formatRelativeTime(newest)
    if (fallback !== '未知') return `${fallback}（最新版本）`
  }
  return '—'
})

/** 该项目涉及的全部游戏版本（去重）。 */
const allGameVersions = computed(() => {
  const out: string[] = []
  for (const v of sortedVersions.value) {
    for (const g of v.gameVersions) {
      if (!out.includes(g)) out.push(g)
    }
  }
  return out
})

/** 四种分组组合：不分组 → drop 分组 → 折叠旧版 → drop + 折叠旧版。 */
const grouping = computed(() => resolveVersionGrouping(allGameVersions.value))

/** 版本筛选 chip（全部 / 1.21 / 26.1 / 快照版 / 远古版 …，最新在前）。 */
const versionFilterNames = computed(() =>
  sortVersionNamesDesc(
    uniqueVersionNames(allGameVersions.value, grouping.value.grouped, grouping.value.foldOld),
  ),
)

/** 只有一个版本时不显示筛选卡。 */
const showVersionFilter = computed(() => versionFilterNames.value.length >= 2)

/** 项目级加载器集合（用项目级加载器数量决定卡片是否带加载器前缀）。 */
const projectLoaders = computed(() => {
  const out = new Set<string>()
  for (const v of versions.value) {
    for (const l of v.loaders) {
      if (l) out.add(l)
    }
  }
  return [...out]
})

/** 最新正式版 id（版本范围摘要的「+」判定）。 */
const latestReleaseId = computed(
  () => store.versions.find((v) => v.kind === 'release')?.id ?? '',
)

/** 信息卡的版本范围摘要：1.21+, 1.12-。 */
const rangeSummary = computed(() =>
  versionRangeSummary(allGameVersions.value, latestReleaseId.value),
)

/** 信息卡分类标签：最多 4 个，过滤掉加载器名。 */
const introTags = computed(() =>
  (project.value?.displayCategories ?? [])
    .filter((c) => !LOADER_TAGS.has(c.toLowerCase()))
    .slice(0, 4),
)

/* ------------------------------ 版本卡片 ------------------------------ */

interface VersionCard {
  /** 唯一键（加载器 + 游戏版本）。 */
  key: string
  /** 卡片标题（加载器 + 版本，或仅版本）。 */
  name: string
  /** 该卡对应的完整游戏版本。 */
  gameVersion: string
  /** 卡片标题里的加载器（空串 = 无前缀）。 */
  loader: string
  /** 是否是「（所选版本）」置顶卡。 */
  targeted: boolean
  versions: ResourceVersion[]
  /** 该卡涉及的前置资源（必填依赖）。 */
  dependencies: ResourceProject[]
}

/** 标准版本号（1.21.4 / 26.1）。 */
function isStandardVersion(name: string): boolean {
  return /^\d+(?:\.\d+)+$/.test(name)
}

/** 特殊版本（快照版 / 远古版 / 未知版本）。 */
function isSpecialVersion(name: string): boolean {
  return SPECIAL_VERSION_NAMES.has(groupVersionName(name, false, false))
}

/** 项目级前置资源索引。 */
const dependencyById = computed(
  () => new Map(dependencies.value.map((d) => [d.projectId, d])),
)

/** 单张卡的前置资源（整合包不显示；其余按项目 ID 排序）。 */
function cardDependencies(card: VersionCard): ResourceProject[] {
  if (props.resourceKind === 'modpack') return []
  const ids = new Set<string>()
  for (const v of card.versions) {
    for (const d of v.dependencies ?? []) {
      if (d.projectId) ids.add(d.projectId)
    }
  }
  return [...ids]
    .sort((a, b) => a.localeCompare(b))
    .map((id) => dependencyById.value.get(id))
    .filter((d): d is ResourceProject => Boolean(d))
}

/** 卡片排序（正式版降序，特殊版最后，再按标题）。 */
function compareCards(a: VersionCard, b: VersionCard): number {
  if (a.targeted !== b.targeted) return a.targeted ? -1 : 1
  const aSpecial = isSpecialVersion(a.gameVersion)
  const bSpecial = isSpecialVersion(b.gameVersion)
  if (aSpecial !== bSpecial) return aSpecial ? 1 : -1
  if (!aSpecial) {
    const byVersion = compareMcVersions(b.gameVersion, a.gameVersion)
    if (byVersion !== 0) return byVersion
  }
  return a.name.localeCompare(b.name)
}

/** 全部版本卡：按文件的每一个游戏版本建卡，多加载器 Mod 再按加载器拆分。 */
const baseCards = computed<VersionCard[]>(() => {
  const splitByLoader = props.resourceKind === 'mod' && projectLoaders.value.length > 1
  const map = new Map<string, VersionCard>()
  for (const v of sortedVersions.value) {
    const gameVersions = v.gameVersions.length ? v.gameVersions : ['未知版本']
    for (const gameVersion of gameVersions) {
      const loaders =
        splitByLoader && isStandardVersion(gameVersion) && v.loaders.length > 0
          ? v.loaders.map((l) => LOADER_LABELS[l] ?? l)
          : ['']
      for (const loader of loaders) {
        const key = `${loader}|${gameVersion}`
        let card = map.get(key)
        if (!card) {
          card = {
            key,
            name: loader ? `${loader} ${gameVersion}` : gameVersion,
            gameVersion,
            loader,
            targeted: false,
            versions: [],
            dependencies: [],
          }
          map.set(key, card)
        }
        if (!card.versions.some((x) => x.id === v.id)) card.versions.push(v)
      }
    }
  }
  return [...map.values()]
    .map((card) => ({ ...card, dependencies: cardDependencies(card) }))
    .sort(compareCards)
})

/* ------------------------------ 筛选与展开 ------------------------------ */

/** 选中的游戏版本 chip（空串 = 全部）。 */
const selectedVersion = ref('')

/** 已展开的版本卡片 key。 */
const openCards = ref(new Set<string>())

/** 从列表页带来的「所选版本」卡片标题。 */
const targetCardName = computed(() => {
  if (!props.gameVersion && !props.loader) return ''
  const loader = props.loader ? LOADER_LABELS[props.loader] ?? props.loader : ''
  return `${loader ? `${loader} ` : ''}${props.gameVersion ?? ''}（所选版本）`
})

/** 置顶卡包含的版本（版本与加载器同时匹配）。 */
const targetedVersions = computed(() => {
  if (!targetCardName.value) return []
  return sortedVersions.value.filter((v) => {
    if (props.gameVersion && !v.gameVersions.includes(props.gameVersion)) return false
    if (props.loader && !v.loaders.includes(props.loader)) return false
    return true
  })
})

/** 置顶卡是否可见（所选版本的分组必须命中当前筛选）。 */
const showTargeted = computed(() => {
  if (!targetCardName.value || targetedVersions.value.length === 0) return false
  if (!selectedVersion.value) return true
  if (!props.gameVersion) return false
  const group = groupVersionName(props.gameVersion, grouping.value.grouped, grouping.value.foldOld)
  return group.startsWith(selectedVersion.value)
})

/** 普通版本卡（按 chip 筛选；隐藏与置顶卡同名的普通卡）。 */
const normalCards = computed(() => {
  let cards = baseCards.value
  if (selectedVersion.value) {
    cards = cards.filter(
      (card) =>
        groupVersionName(card.gameVersion, grouping.value.grouped, grouping.value.foldOld) ===
        selectedVersion.value,
    )
  }
  if (targetCardName.value) {
    const skipName = targetCardName.value.replace('（所选版本）', '')
    cards = cards.filter((card) => card.name !== skipName)
  }
  return cards
})

/** 最终展示的卡片：置顶卡 + 普通卡。 */
const visibleCards = computed<VersionCard[]>(() => {
  const cards: VersionCard[] = []
  if (showTargeted.value) {
    const targeted: VersionCard = {
      key: 'targeted',
      name: targetCardName.value,
      gameVersion: props.gameVersion ?? '',
      loader: props.loader ? LOADER_LABELS[props.loader] ?? props.loader : '',
      targeted: true,
      versions: targetedVersions.value,
      dependencies: [],
    }
    targeted.dependencies = cardDependencies(targeted)
    cards.push(targeted)
  }
  cards.push(...normalCards.value)
  return cards
})

/** 是否已应用路由带来的预设筛选（每个项目只应用一次）。 */
let preselectApplied = false

/** 进入页面（或切换项目）时重置筛选并拉取资源详情。 */
watch(
  () => props.projectId,
  (id) => {
    preselectApplied = false
    selectedVersion.value = ''
    openCards.value = new Set()
    void store.loadResourceDetail(id, props.resourceKind as ResourceKind)
  },
  { immediate: true },
)

/** 详情加载完成后：自动选中目标版本 chip，并按约定决定默认展开的卡片。 */
watch(
  [sortedVersions, visibleCards],
  () => {
    if (preselectApplied || versions.value.length === 0) return
    preselectApplied = true
    if (
      props.gameVersion &&
      versions.value.some((v) => v.gameVersions.includes(props.gameVersion!))
    ) {
      const name = groupVersionName(
        props.gameVersion,
        grouping.value.grouped,
        grouping.value.foldOld,
      )
      if (versionFilterNames.value.includes(name)) selectedVersion.value = name
    }
    const cards = visibleCards.value
    if (showTargeted.value) openCards.value = new Set(['targeted'])
    else if (cards.length === 1) openCards.value = new Set([cards[0].key])
  },
)

/** 切换版本筛选（重建卡片列表，全部折叠）。 */
function selectVersion(name: string) {
  selectedVersion.value = name
  openCards.value = new Set()
  const cards = visibleCards.value
  if (showTargeted.value) openCards.value = new Set(['targeted'])
  else if (cards.length === 1) openCards.value = new Set([cards[0].key])
}

function isCardOpen(key: string): boolean {
  return openCards.value.has(key)
}

function toggleCard(key: string) {
  const next = new Set(openCards.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  openCards.value = next
}

/* ------------------------------ 版本行文案 ------------------------------ */

/** 去掉资源文件后缀（标题使用的展示名）。 */
function stripExtension(name: string): string {
  return name.replace(/\.(jar|zip|mrpack|litemod)$/i, '')
}

/** 项目内重复的展示名（同名版本改用文件名）。 */
const duplicatedDisplays = computed(() => {
  const counts = new Map<string, number>()
  for (const v of versions.value) {
    const display = stripExtension(v.name || v.versionNumber || v.fileName)
    counts.set(display, (counts.get(display) ?? 0) + 1)
  }
  return new Set([...counts].filter(([, n]) => n > 1).map(([display]) => display))
})

/** 版本主标题（版本 name 字段去扩展名）。 */
function versionTitle(v: ResourceVersion): string {
  const display = stripExtension(v.name || v.versionNumber || v.fileName)
  return duplicatedDisplays.value.has(display) ? stripExtension(v.fileName) : display
}

/** 测试版 / 早期测试版标识（正式版不显示）。 */
function releaseLabel(v: ResourceVersion): string {
  if (v.releaseType === 'beta') return '测试版'
  if (v.releaseType === 'alpha') return '早期测试版'
  return ''
}

/** 版本发布类型图标（Alpha / Beta / Release 各一种）。 */
function releaseIcon(v: ResourceVersion): string {
  if (v.releaseType === 'beta') return BETA_ICON
  if (v.releaseType === 'alpha') return ALPHA_ICON
  return RELEASE_ICON
}

/** 非标准游戏版本判定（快照 / pre / rc 等）。 */
function isNonStandardGameVersion(version: string): boolean {
  if (!version.includes('.')) return true
  const lower = version.toLowerCase()
  return ['w', 'snapshot', 'rc', 'pre', 'experimental', '-'].some((s) => lower.includes(s))
}

/** 下载次数文案（大于 10 万时按万取整）。 */
function downloadCount(n: number): string {
  return n > 100000 ? `${Math.round(n / 10000)} 万` : String(n)
}

/** 版本行信息（顺序与版本行一致）。 */
function versionInfo(v: ResourceVersion): string {
  const parts: string[] = []
  if (v.loaders.length > 0) {
    parts.push(v.loaders.map((l) => LOADER_LABELS[l] ?? l).join('、'))
  }
  const title = versionTitle(v)
  const fileBase = stripExtension(v.fileName)
  if (v.fileName && title !== fileBase) parts.push(fileBase)
  const required = v.dependencies?.length ?? 0
  if (required > 0) parts.push(`${required} 项前置`)
  if (v.gameVersions.length > 0 && v.gameVersions.every(isNonStandardGameVersion)) {
    parts.push(`游戏版本 ${v.gameVersions.join('、')}`)
  }
  if (v.downloads > 0) parts.push(`下载 ${downloadCount(v.downloads)}次`)
  parts.push(`更新于 ${formatRelativeTime(v.datePublished)}`)
  const release = releaseLabel(v)
  if (release) parts.push(release)
  return parts.join('，')
}

/** 依赖条目的类型标签（只显示一个分类标签）。 */
function dependencyTag(dep: ResourceProject): string {
  const raw = dep.displayCategories?.[0] ?? dep.categories?.[0] ?? ''
  return raw ? categoryLabel(raw) : ''
}

/* ------------------------------ 操作 ------------------------------ */

/** 打开资源项目页（Modrinth 或 CurseForge；基岩版走 CurseForge 基岩分区）。 */
async function openWebsite() {
  const slug = project.value?.slug ?? curseForgeRawId(props.projectId)
  const url = isBedrockResource.value
    ? curseForgeBedrockProjectUrl(props.resourceKind, slug)
    : isCurseForgeProject.value
      ? curseForgeProjectUrl(props.resourceKind as ResourceKind, slug)
      : `https://modrinth.com/${props.resourceKind}/${encodeURIComponent(slug)}`
  try {
    await call('open_external', { url })
  } catch (e) {
    toast.error(`无法打开网页：${(e as Error).message}`)
  }
}

/** 打开 MC百科条目页（仅项目被收录时可用）。 */
async function openMcmodPage() {
  const url = mcInfo.value?.url
  if (!url) return
  try {
    await call('open_external', { url })
  } catch (e) {
    toast.error(`无法打开网页：${(e as Error).message}`)
  }
}

/* ---------------------------- 基岩版：导入到实例 ---------------------------- */

/** 详情页类型 → 基岩版分类（决定从文件列表里挑哪种包）。 */
const BC_CAT_BY_KIND: Record<string, BedrockCat> = {
  bcworld: 'world',
  bcresourcepack: 'resourcepack',
  bcbehaviorpack: 'behavior',
  bcskin: 'skin',
}

/** 当前基岩实例（导入目标，与下载页同一份偏好）。 */
const bedrockTarget = computed(() => {
  const id = readExtras(store.settings).bedrockInstanceId
  return id ? store.bedrockInstances.find((i) => i.id === id) ?? null : null
})

const bcInstalling = ref(false)
const bedrockInstallLabel = computed(() =>
  bedrockTarget.value ? `导入到「${bedrockTarget.value.name}」` : '导入到实例',
)

/** 下载这个项目的包并按包内容自动归类进当前实例（与下载页同一个做法）。 */
async function installBedrockToInstance() {
  if (bcInstalling.value) return
  const inst = bedrockTarget.value
  if (!inst) {
    toast.error('先在「实例选择」里建一个基岩版实例')
    return
  }
  const idNum = Number(curseForgeRawId(props.projectId))
  if (!Number.isFinite(idNum)) {
    toast.error('项目 id 无法识别')
    return
  }
  bcInstalling.value = true
  try {
    const files = await loadBedrockFiles(idNum)
    const file = pickInstallable(files, BC_CAT_BY_KIND[props.resourceKind] ?? 'world')
    if (!file) throw new Error('这个项目没有可直接下载的内容包')
    const imported = await store.installBedrockContent(
      inst.id,
      file,
      `${project.value?.title ?? ''} · ${file.name}`,
    )
    toast.success(`已导入 ${imported.length} 项到「${inst.name}」`)
    // 直接跳到对应内容页：导完能看见落到了哪一类，不用自己再找
    if (imported.length > 0) void store.routerPush(`/bedrock/${inst.id}/${imported[0].kind}`)
  } catch (e) {
    toast.error(`导入失败：${(e as Error).message}`)
  } finally {
    bcInstalling.value = false
  }
}

/** 复制项目名（非安全上下文下统一走 lib/clipboard 的回退链）。 */async function copyName() {
  try {
    await copyText(pageTitle.value)
    toast.success('已复制名称')
  } catch (e) {
    toast.error(`复制失败：${(e as Error).message}`)
  }
}

/** 点击前置资源 → 打开对应资源详情页（依赖条目可交互）。 */
function openDependency(dep: ResourceProject) {
  const kind = resourceKindForProjectType(dep.projectType ?? 'mod', dep.categories)
  store.openSubPage({
    kind: 'resource',
    resourceKind: kind,
    projectId: dep.projectId,
    title: dep.title,
  })
}

/** 正在下载的版本 id。 */
const downloadingIds = ref(new Set<string>())

/** 资源类型 → 可安装的内核内容目录（不含整合包 / 数据包）。 */
const INSTALL_KIND: Record<string, string> = {
  mod: 'mods',
  resourcepack: 'resourcepacks',
  shader: 'shaderpacks',
  world: 'saves',
}

/** 待安装版本 + 目标实例选择弹窗。 */
const installTarget = ref<ResourceVersion | null>(null)
const installing = ref(false)

/** 安装弹窗：下拉选中的目标实例 id。 */
const installToId = ref('')

/** 实例下拉选项（名称 + 版本 · 加载器）。 */
const instanceOptions = computed(() =>
  store.instances.map((i) => ({ value: i.id, label: `${i.name}（${i.version} · ${i.loader}）` })),
)

// 打开弹窗时默认选中当前启动实例（失效时回落第一个）。
watch(installTarget, (v) => {
  if (!v) return
  const cur = store.selectedInstance
  const fallback = store.instances[0]?.id ?? ''
  installToId.value = cur && store.instances.some((i) => i.id === cur.id) ? cur.id : fallback
})

/** 是否支持一键安装进实例。 */
function canInstall(): boolean {
  return isBedrockResource.value || props.resourceKind === 'modpack' || !!INSTALL_KIND[props.resourceKind]
}

/** 把某个具体版本的基岩内容包导入当前选中的基岩版实例。 */
async function installBedrockVersionFile(v: ResourceVersion) {
  if (!v.fileUrl || bcInstalling.value) return
  const inst = bedrockTarget.value
  if (!inst) {
    toast.error('先在「实例选择」里建一个基岩版实例')
    return
  }
  bcInstalling.value = true
  try {
    const imported = await store.installBedrockContent(
      inst.id,
      { downloadUrl: v.fileUrl, fileName: v.fileName },
      `${pageTitle.value} · ${v.name}`,
    )
    toast.success(`已导入 ${imported.length} 项到「${inst.name}」`)
  } catch (e) {
    toast.error(`导入失败：${(e as Error).message}`)
  } finally {
    bcInstalling.value = false
  }
}

/** 整合包安装中（新建实例，不需要选目标实例）。 */
const installingModpack = ref(false)

function requestInstall(v: ResourceVersion) {
  if (!v.fileUrl) return
  if (isBedrockResource.value) {
    void installBedrockVersionFile(v)
    return
  }
  if (props.resourceKind === 'modpack') {
    void installModpack(v)
    return
  }
  installTarget.value = v
}

/** 整合包：确认后下载并按清单新建实例。 */
async function installModpack(v: ResourceVersion) {
  if (!v.fileUrl || installingModpack.value) return
  const name = project.value?.title ?? ''
  const ok = await confirmDialog({
    title: '安装整合包',
    message: `将下载整合包「${name}」并新建一个实例，随后可在大厅中启动。确定继续？`,
    confirmText: '安装',
  })
  if (!ok) return
  installingModpack.value = true
  try {
    await store.installModpackFromUrl(v.fileUrl, name || null)
  } finally {
    installingModpack.value = false
  }
}

/** 安装到所选实例（内核下载并落盘到对应目录）。 */
async function installTo(instanceId: string) {
  const version = installTarget.value
  if (!version || !instanceId) return
  installing.value = true
  try {
    await store.installResource(
      instanceId,
      INSTALL_KIND[props.resourceKind],
      version.fileUrl,
      version.fileName,
      null,
    )
    installTarget.value = null
  } finally {
    installing.value = false
  }
}

/** 保存版本文件（原生「另存为」，默认目录 = 当前启动实例的内容目录 mods 等）。 */
async function downloadVersion(v: ResourceVersion) {
  if (!v.fileUrl || downloadingIds.value.has(v.id)) return
  downloadingIds.value = new Set(downloadingIds.value).add(v.id)
  try {
    const kind = INSTALL_KIND[props.resourceKind]
    let defaultDir: string | null = null
    const inst = store.selectedInstance
    if (kind && inst) {
      try {
        const root = await resolveInstanceDir(inst.id)
        defaultDir = `${root}${root.includes('\\') ? '\\' : '/'}${kind}`
      } catch {
        /* 目录解析失败时由系统记住的上次位置兜底 */
      }
    }
    const path = await store.saveResourceFile(v, KIND_TITLE[props.resourceKind] ?? '资源文件', defaultDir)
    if (path) toast.success(`已保存到 ${path}`)
  } catch (e) {
    toast.error(`下载失败：${(e as Error).message}`)
  } finally {
    const next = new Set(downloadingIds.value)
    next.delete(v.id)
    downloadingIds.value = next
  }
}

/** 加载失败后重试。 */
function retry() {
  void store.loadResourceDetail(props.projectId, props.resourceKind as ResourceKind)
}

/** 封面加载失败时回退到占位图标。 */
const failedIcon = ref(false)
watch(
  () => props.projectId,
  () => {
    failedIcon.value = false
  },
)

// 基岩版详情页要往实例里导入，先把实例列表读齐（否则只能显示「导入到实例」）
onMounted(() => {
  if (isBedrockResource.value) void store.refreshBedrockInstances()
})
</script>

<template>
  <div class="page-view active sub-page">
    <!-- 加载中：整页居中动画 -->
    <div v-if="store.resourceDetailLoading" class="resource-detail-loading">
      <AlxLoading text="正在加载资源详情…" />
    </div>

    <!-- 加载失败 -->
    <div v-else-if="!project" class="resource-state-card">
      <AlxIcon name="alert-circle" :size="28" />
      <div class="resource-state-title">无法加载资源详情</div>
      <div class="resource-state-desc">请检查网络后重试，或返回列表选择其他资源。</div>
      <button type="button" class="btn-download btn-ghost" @click="retry">重试</button>
    </div>

    <template v-else>
      <!-- 信息卡（资源条目 + 按钮行） -->
      <section class="resource-intro">
        <div class="resource-intro-body">
          <div class="resource-intro-icon">
            <img
              v-if="project.iconUrl && !failedIcon"
              :src="project.iconUrl"
              :alt="project.title"
              @error="failedIcon = true"
            />
            <AlxIcon v-else :name="KIND_ICON[props.resourceKind] ?? 'package'" :size="30" />
          </div>

          <div class="resource-intro-info">
            <div class="resource-intro-head">
              <span class="resource-intro-title">{{ displayName.primary }}</span>
              <template v-if="displayName.secondary">
                <span class="resource-intro-divider">|</span>
                <span class="resource-intro-slug">{{ displayName.secondary }}</span>
              </template>
            </div>

            <div class="resource-intro-line">
              <span v-for="tag in introTags" :key="tag" class="resource-tag">
                {{ categoryLabel(tag) }}
              </span>
              <span class="resource-intro-desc">{{ project.description }}</span>
            </div>

            <div class="resource-intro-meta">
              <span v-if="rangeSummary" class="resource-meta-item">
                <AlxIcon name="columns" :size="12" />
                {{ rangeSummary }}
              </span>
              <span class="resource-meta-item">
                <AlxIcon name="download" :size="12" />
                {{ formatDownloads(project.downloads) }}
              </span>
              <span class="resource-meta-item" :title="`更新时间：${updatedLabel}`">
                <AlxIcon name="clock" :size="12" />
                {{ updatedLabel }}
              </span>
              <span class="resource-meta-item">
                <AlxIcon name="globe" :size="12" />
                {{ sourceSiteName }}
              </span>
            </div>
          </div>
        </div>

        <div class="resource-intro-actions">
          <button
            v-if="isBedrockResource"
            type="button"
            class="btn-download search-submit"
            :disabled="bcInstalling"
            @click="installBedrockToInstance"
          >
            {{ bcInstalling ? '导入中…' : bedrockInstallLabel }}
          </button>
          <button
            v-if="mcInfo?.url"
            type="button"
            class="btn-download btn-ghost with-icon"
            @click="openMcmodPage"
          >
            <AlxIcon name="external" :size="14" />
            <span>转到 MC百科</span>
          </button>
          <button type="button" class="btn-download search-submit" @click="openWebsite">
            转到 {{ sourceSiteName }}
          </button>
          <button type="button" class="btn-download btn-ghost with-icon" @click="copyName">
            <AlxIcon name="copy" :size="14" />
            <span>复制名称</span>
          </button>
        </div>
      </section>

      <!-- 版本筛选卡：只有游戏版本一行 -->
      <section v-if="showVersionFilter" class="resource-section-card resource-filter-card">
        <div class="filter-chip-row">
          <button
            type="button"
            class="filter-chip"
            :class="{ active: selectedVersion === '' }"
            @click="selectVersion('')"
          >
            全部
          </button>
          <button
            v-for="name in versionFilterNames"
            :key="name"
            type="button"
            class="filter-chip"
            :class="{ active: selectedVersion === name }"
            @click="selectVersion(name)"
          >
            {{ name }}
          </button>
        </div>
      </section>

      <!-- 无匹配版本 -->
      <div v-if="visibleCards.length === 0" class="resource-state-card">
        <AlxIcon name="alert-circle" :size="28" />
        <div class="resource-state-title">没有符合筛选的版本</div>
        <div class="resource-state-desc">试试选择其他游戏版本。</div>
      </div>

      <!-- 版本卡 -->
      <section
        v-for="card in visibleCards"
        :key="card.key"
        class="resource-section-card version-card"
      >
        <button
          type="button"
          class="version-card-head"
          :aria-expanded="isCardOpen(card.key)"
          @click="toggleCard(card.key)"
        >
          <span class="version-card-title">{{ card.name }}</span>
          <AlxIcon
            name="chevron-down"
            :size="16"
            class="version-card-chevron"
            :class="{ open: isCardOpen(card.key) }"
          />
        </button>

        <div v-show="isCardOpen(card.key)" class="version-card-body">
          <!-- 前置资源 -->
          <div v-if="card.dependencies.length" class="version-card-section">
            <div class="section-label">前置资源</div>
            <div class="dependency-list">
              <article
                v-for="dep in card.dependencies"
                :key="dep.projectId"
                class="dependency-item"
                @click="openDependency(dep)"
              >
                <div class="dependency-icon">
                  <img v-if="dep.iconUrl" :src="dep.iconUrl" :alt="dep.title" loading="lazy" />
                  <AlxIcon v-else name="package" :size="22" />
                </div>
                <div class="dependency-main">
                  <div class="dependency-head">
                    <span class="dependency-title">{{ dep.title }}</span>
                    <span v-if="dependencyTag(dep)" class="resource-tag">{{ dependencyTag(dep) }}</span>
                    <span class="dependency-desc">{{ dep.description }}</span>
                  </div>
                  <div class="dependency-meta">
                    <span class="resource-meta-item">
                      <AlxIcon name="download" :size="12" />
                      {{ formatDownloads(dep.downloads) }}
                    </span>
                    <span class="resource-meta-item">
                      <AlxIcon name="clock" :size="12" />
                      {{ formatRelativeTime(dep.dateModified) === '未知' ? '—' : formatRelativeTime(dep.dateModified) }}
                    </span>
                    <span class="resource-meta-item">
                      <AlxIcon name="globe" :size="12" />
                      Modrinth
                    </span>
                  </div>
                </div>
                <AlxIcon name="chevron-right" :size="16" class="dependency-chevron" />
              </article>
            </div>
          </div>

          <!-- 版本列表标题（有前置资源时显示） -->
          <div v-if="card.dependencies.length" class="section-label">版本列表</div>

          <!-- 版本行 -->
          <div class="version-file-list">
            <div
              v-for="v in card.versions"
              :key="v.id"
              class="version-file-row"
              @click="downloadVersion(v)"
            >
              <div class="version-file-icon">
                <img
                  :src="releaseIcon(v)"
                  :alt="releaseLabel(v) || '正式版'"
                  :title="releaseLabel(v) || '正式版'"
                  loading="lazy"
                />
              </div>
              <div class="version-file-main">
                <div class="version-file-title">
                  <span class="version-file-name">{{ versionTitle(v) }}</span>
                </div>
                <div class="version-file-info">{{ versionInfo(v) }}</div>
              </div>
              <button
                v-if="canInstall()"
                type="button"
                class="icon-btn version-file-download"
                :title="
                  props.resourceKind === 'modpack'
                    ? `安装整合包（新建实例，${v.fileName}）`
                    : isBedrockResource
                      ? `导入到当前基岩实例（${v.fileName}）`
                      : `安装到实例（${v.fileName}）`
                "
                :disabled="installingModpack || bcInstalling"
                @click.stop="requestInstall(v)"
              >
                <AlxIcon name="plus" :size="16" />
              </button>
              <button
                type="button"
                class="icon-btn version-file-download"
                :title="`另存为 ${v.fileName}（默认当前实例目录）`"
                :disabled="downloadingIds.has(v.id)"
                @click.stop="downloadVersion(v)"
              >
                <AlxIcon name="download" :size="16" />
              </button>
            </div>
          </div>
        </div>
      </section>
    </template>

    <!-- 安装到实例：下拉选择目标实例（默认当前启动实例） -->
    <AlxModal
      :open="installTarget !== null"
      :title="`安装 ${installTarget?.fileName ?? ''}`"
      @close="installTarget = null"
    >
      <template v-if="installTarget">
        <p class="mod-update-lead">选择要安装到的实例：</p>
        <div v-if="store.instances.length === 0" class="empty-state">
          <AlxIcon name="info" :size="28" />
          <span>还没有实例，请先创建一个版本</span>
        </div>
        <div v-else class="install-picker">
          <AlxSelect
            :model-value="installToId"
            :options="instanceOptions"
            placeholder="选择实例"
            @update:model-value="installToId = $event"
          />
          <p class="install-hint">
            将安装到所选实例的 {{ INSTALL_KIND[props.resourceKind] ?? '' }} 目录
          </p>
        </div>
      </template>
      <template #actions>
        <button type="button" class="btn-sub" @click="installTarget = null">取消</button>
        <button
          type="button"
          class="btn-download"
          :disabled="installing || !installToId"
          @click="installTo(installToId)"
        >
          {{ installing ? '安装中…' : '开始安装' }}
        </button>
      </template>
    </AlxModal>
  </div>
</template>
