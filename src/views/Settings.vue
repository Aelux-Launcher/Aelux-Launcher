<script setup lang="ts">
/**
 * 设置页（极简黑白版）：按路由参数 sec 切换四节
 *   global 全局设置 / java Java 运行环境管理 / general 通用 / appearance 外观 / download 下载。
 *
 * 状态绑定：
 *   - 核心字段（内存、Java 路径、自动更新）直接读写 store.settings，经 store.saveSettings 落盘；
 *   - 界面偏好（窗口标题、执行命令、并发数、下载源等）为本地 ref，
 *     变更时经 store.saveSettings 尽力持久化（整体 JSON 落盘，读取侧按类型回落）；
 *   - 主题模式绑 store.theme / store.setTheme（同步 data-theme 并落盘）。
 *
 * 界面上只保留内核真的会执行的设置项：历史版本曾有一批「开关能点、内核不管」的
 * 装饰项（代理、速度限制、不透明度、主题色、若干开关）已移除；版本隔离是内核真的
 * 会执行的那一类（launch.rs 按它选工作目录），放在「全局设置 → 启动选项」里。
 */
import { computed, onMounted, ref, watch } from 'vue'
import type { SettingsSection } from '../lib/types'
import { useAppStore } from '../stores/app'
import { toast } from '../lib/toast'
import { call, isTauri, kvGet } from '../lib/bridge'
import { confirmDialog, promptDialog } from '../lib/dialog'
import { openDialog } from '../lib/dialogs'
import AlxSelect from '../components/AlxSelect.vue'
import {
  LOCALES,
  LAUNCHER_LANGUAGE_OPTIONS,
  SYSTEM_LANGUAGE_VALUE,
  detectSystemLocale,
  resolveLocale,
  setActiveLocale,
  t,
} from '../lib/i18n'
import AlxToggle from '../components/AlxToggle.vue'
import AlxInfoTip from '../components/AlxInfoTip.vue'
import AlxModal from '../components/AlxModal.vue'
import SettingGroup from '../components/SettingGroup.vue'
import AlxIcon from '../components/AlxIcon.vue'
import { javaManager } from './instanceMeta'
import {
  BACKGROUND_MODE_OPTIONS,
  CACHE_FOLDER_OPTIONS,
  DOWNLOAD_SOURCE_OPTIONS,
  GC_MODE_OPTIONS,
  LAUNCHER_VISIBILITY_OPTIONS,
  LOGIN_MODE_PREF_OPTIONS,
  PARALLEL_RANGE,
  PROCESS_PRIORITY_OPTIONS,
  QUICK_PLAY_OPTIONS,
  SPEED_LIMIT_RANGE,
  SPEED_LIMIT_STEP,
  THEME_OPTIONS,
  UPDATE_CHANNEL_OPTIONS,
  UPDATE_SOURCE_OPTIONS,
  WINDOW_HEIGHT_RANGE,
  WINDOW_SIZE_OPTIONS,
  WINDOW_WIDTH_RANGE,
  autoMemoryMb,
  clampMemoryMb,
  clampParallel,
  clampSpeedLimit,
  clampWindowHeight,
  clampWindowWidth,
  extrasPatch,
  readExtras,
  type JavaEntry,
  type SettingsExtras,
} from './SettingsModel'

const props = defineProps<{ sec: string }>()

const store = useAppStore()

/** 合法的分节清单（未知 sec 回落到 global）。 */
const SECTIONS: SettingsSection[] = ['global', 'java', 'bedrock', 'general', 'appearance', 'download']
const section = computed<SettingsSection>(() => {
  const s = props.sec as SettingsSection
  const safe: SettingsSection = SECTIONS.includes(s) ? s : 'global'
  // 基岩版下没有 Java 启动设置 / Java 管理这两段，直接落到基岩版分节
  if (store.platform === 'bedrock' && (safe === 'global' || safe === 'java')) return 'bedrock'
  // Java 版下没有基岩版下载设置（默认通道 / 安装包目录 / 本机已装），
  // 直接进 /settings/bedrock（旧链接、历史返回、书签）会渲染出整屏基岩设置，
  // 而侧栏还是 Java 分组 —— 落到「下载」分节，那里已有下载源与性能设置。
  if (store.platform !== 'bedrock' && safe === 'bedrock') return 'download'
  return safe
})

/** 基岩版时把侧栏高亮与地址栏也对齐到基岩版分节（含直接进页面的情况）。 */
watch(
  [() => store.platform, section],
  ([p, sec]) => {
    if (p !== 'bedrock') return
    if (sec !== 'bedrock') return
    if (store.navState.settings !== 'bedrock') store.setNav('settings', 'bedrock')
    if (!location.hash.endsWith('/bedrock')) void store.routerPush('/settings/bedrock')
  },
  { immediate: true },
)

/* ------------------------------ 界面层偏好 ------------------------------ */

/** 界面偏好：从已落盘设置恢复；变更即时尽力持久化。 */
const extras = ref<SettingsExtras>(readExtras(store.settings))

// 设置在后台异步加载：加载完成后（store.settings 被整体替换）再同步一次。
watch(store.settings, (s) => {
  extras.value = readExtras(s)
})

/** 持久化界面偏好（失败静默：不影响界面状态，下次进入回落默认值）。 */
function persistExtras() {
  store.saveSettings(extrasPatch(extras.value)).catch(() => {})
}

/** 通用偏好写入：改本地 ref + 尽力落盘。 */
function setExtra<K extends keyof SettingsExtras>(key: K, value: SettingsExtras[K]) {
  extras.value = { ...extras.value, [key]: value }
  persistExtras()
}

/** 高级选项末尾的出口：去当前实例的「版本设置」；还没选实例时先去实例选择页。 */
function goInstanceSetup() {
  const id = store.selectedInstance?.id
  if (!id) {
    void store.routerPush('/select')
    return
  }
  void store.routerPush(`/instance/${id}/setup`)
}

/**
 * 启动器更新通道：选「跟随当前版本」只是清掉手选标记，选具体通道则记为手选。
 * 这样除非用户主动切换，通道永远跟着本机安装的那个版本走。
 */
function onUpdateChannelValue(value: string) {
  if (value === 'auto') {
    extras.value = { ...extras.value, updateChannelManual: false }
  } else {
    extras.value = { ...extras.value, updateChannel: value as SettingsExtras['updateChannel'], updateChannelManual: true }
  }
  persistExtras()
}

/* ------------------------------ 界面语言 ------------------------------ */
/** 「跟随系统」后面标出系统实际匹配到的语言，避免用户点了不知道会变成什么。 */
const languageOptions = computed(() => {
  const systemLocale = detectSystemLocale()
  const systemLabel = LOCALES.find((l) => l.code === systemLocale)?.label ?? systemLocale
  return LAUNCHER_LANGUAGE_OPTIONS.map((o) =>
    o.value === SYSTEM_LANGUAGE_VALUE
      ? { value: o.value, label: t('language.systemWithDetected', { name: systemLabel }) }
      : { value: o.value, label: o.label },
  )
})

/** 切换界面语言：先落盘偏好，再立即应用（不重启、不重载页面）。 */
function setLauncherLanguage(value: string) {
  setExtra('launcherLanguage', value)
  setActiveLocale(resolveLocale(value))
}

/** 基岩版默认通道选项。 */const BEDROCK_CHANNEL_OPTIONS = [
  { label: '正式版', value: 'release' },
  { label: 'Beta 版', value: 'beta' },
  { label: '预览版', value: 'preview' },
]

/**
 * 基岩版安装包下载源。
 *
 * 基岩包是微软的签名直链（tlu.dl.delivery.mp.microsoft.com），另外近十个 CDN 域名
 * （`assets1.xboxlive.cn` 这类国内节点、`d1.xboxlive.com` 这类国际节点）在别的地区
 * 可能能加速，但签名 query 不通用，实测多数返回 403/404。所以默认先走原直链、
 * 只在它明显偏慢时才去测那几个节点，谁也不保证有收益。
 */
type BedrockSourceMode = 'auto' | 'mirror' | 'official'
const BEDROCK_SOURCE_OPTIONS = [
  { label: '自动（实测最快）', value: 'auto' },
  { label: '国内节点优先', value: 'mirror' },
  { label: '官方原始地址', value: 'official' },
]
const bedrockSource = ref<BedrockSourceMode>('auto')

async function loadBedrockSource() {
  const raw = await kvGet('bedrock:source')
  if (raw === 'auto' || raw === 'mirror' || raw === 'official') bedrockSource.value = raw
}

async function setBedrockSource(value: string) {
  bedrockSource.value = value as BedrockSourceMode
  try {
    await call('kv_set', { key: 'bedrock:source', value })
  } catch (e) {
    toast.error(`保存下载源失败：${(e as Error).message}`)
  }
}

/** 基岩版安装包目录（点「打开目录」时问内核要真实路径，顺带确保目录存在）。 */
const bedrockDir = ref('')

/** 「本机已装」只展示系统注册的外部包：启动器自己下载的版本已作为实例管理，不在这里重复。 */
const systemBedrockPackages = computed(() => store.bedrockPackages.filter((p) => !p.managed))

async function openBedrockDir() {
  try {
    const dir = await call<string>('bedrock_installer_dir')
    bedrockDir.value = dir
    await call('open_folder_in_explorer', { path: dir })
  } catch (e) {
    toast.error(`打开安装包目录失败：${(e as Error).message}`)
  }
}

/** 玻璃透明度（0 = 实色，100 = 完全透明）：只影响自定义背景下的面板。 */function onGlassTransparencyChange(e: Event) {
  setExtra('glassTransparency', Number((e.target as HTMLInputElement).value))
}

/** 玻璃模糊半径（px）：壁纸在面板后面的磨砂程度，0 即不模糊。 */
function onGlassBlurChange(e: Event) {
  setExtra('glassBlur', Number((e.target as HTMLInputElement).value))
}

/** 文本输入行提交（change 事件，避免每次按键都落盘）。 */function onTextInput(
  key: 'windowTitle' | 'preLaunchCommand' | 'customInfo',
  e: Event,
) {
  setExtra(key, (e.target as HTMLInputElement).value)
}

/** 多行参数提交（JVM / 游戏参数：一行一个参数）。 */
function onArgsInput(key: 'jvmArgs' | 'gameArgs', e: Event) {
  setExtra(key, (e.target as HTMLTextAreaElement).value)
}

/** 全局设置里的下拉项。 */
type ChoiceKey = 'launcherVisibility' | 'processPriority' | 'windowSize' | 'quickPlay' | 'presetName'

/** 下拉提交：写入对应偏好并落盘；切换预设时套用快照。 */
function setChoice(key: ChoiceKey, value: string) {
  if (key === 'presetName') {
    applyPreset(value)
    return
  }
  extras.value = { ...extras.value, [key]: value } as SettingsExtras
  persistExtras()
}

/** 自定义窗口尺寸提交（非法输入回落默认值，宽 320–7680 / 高 240–4320）。 */
function onWindowDimension(key: 'windowWidth' | 'windowHeight', e: Event) {
  const raw = Number((e.target as HTMLInputElement).value)
  setExtra(key, key === 'windowWidth' ? clampWindowWidth(raw) : clampWindowHeight(raw))
}

/** 快速游玩目标提交（存档名 / host:port / Realms ID）。 */
function onQuickPlayTarget(e: Event) {
  store.saveQuickPlayTarget((e.target as HTMLInputElement).value).catch(() => {})
}

/* ------------------------------ 版本隔离（全局） ------------------------------ */

/** 全局隔离模式：与内核读写同一个 kv 键（`isolation:global`）；缺省与内核一致＝隔离所有版本。 */
const globalIsolation = ref('all')

const ISOLATION_OPTIONS = [
  { value: 'off', label: '关闭' },
  { value: 'modded', label: '隔离可安装 Mod 的版本' },
  { value: 'nonRelease', label: '隔离非正式版' },
  { value: 'moddedNonRelease', label: '隔离可安装 Mod 的版本与非正式版' },
  { value: 'all', label: '隔离所有版本' },
]

async function loadGlobalIsolation() {
  try {
    const raw = await kvGet('isolation:global')
    const key = String(raw ?? '').trim()
    if (key) globalIsolation.value = key
    else {
      /* 没写过：把缺省值落盘一次，界面与内核行为才是同一份真源 */
      globalIsolation.value = 'all'
      await call('kv_set', { key: 'isolation:global', value: 'all' })
    }
  } catch {
    globalIsolation.value = 'all'
  }
}

async function setGlobalIsolation(value: string) {
  globalIsolation.value = value
  try {
    await call('kv_set', { key: 'isolation:global', value })
  } catch (e) {
    toast.error(`保存失败：${(e as Error).message}`)
  }
}

/* ------------------------------ 游戏设置预设 ------------------------------ */

/** 预设快照：一组界面偏好 + 分配内存。 */
interface PresetSnapshot {
  extras: SettingsExtras
  memoryMb: number
}

/** 预设存储键（与设置同库的本地 KV）。 */
const PRESET_KEY = 'aelux.presets'
const presetMap = ref<Record<string, PresetSnapshot>>({})

/** 下拉选项：已有预设 + 当前名称（即使还没保存也可见）。 */
const presetOptions = computed(() => {
  const names = Object.keys(presetMap.value)
  if (!names.includes(extras.value.presetName)) names.unshift(extras.value.presetName)
  return names.map((name) => ({ value: name, label: name }))
})

/** 只有一组预设时不允许删除（界面至少要留一个可用的预设）。 */
const canDeletePreset = computed(
  () => extras.value.presetName in presetMap.value && Object.keys(presetMap.value).length > 1,
)

/** 读取已保存的预设；库里还没有任何预设时，把当前设置存成「预设1」。 */
async function loadPresets() {
  const raw = await kvGet(PRESET_KEY)
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object') presetMap.value = parsed as Record<string, PresetSnapshot>
    } catch {
      /* 损坏的预设数据直接忽略 */
    }
  }
  if (Object.keys(presetMap.value).length === 0) {
    // 界面默认就显示「预设1」，但此前它从未被真正保存过：切走再切回会空转，
    // 删也删不掉。这里首次进入时把它落盘成一份真预设。
    const name = extras.value.presetName
    presetMap.value = {
      [name]: { extras: { ...extras.value, presetName: name }, memoryMb: store.settings.memoryMb },
    }
    await persistPresets().catch(() => {})
  }
}

/** 落盘预设表。 */
async function persistPresets() {
  await call('kv_set', { key: PRESET_KEY, value: JSON.stringify(presetMap.value) })
}

/** 切换到某个预设：套用快照里的界面偏好与内存。 */
function applyPreset(name: string) {
  const snap = presetMap.value[name]
  if (!snap) {
    // 没有快照（旧数据 / 未保存过的名字）：只切名字，设置保持当前值
    extras.value = { ...extras.value, presetName: name }
    persistExtras()
    return
  }
  extras.value = { ...snap.extras, presetName: name }
  void store.saveSettings({
    memoryMb: snap.memoryMb,
    ...extrasPatch(extras.value),
  })
}

/** 新建游戏设置预设：保存当前界面偏好与内存分配。 */
async function addPreset() {
  const result = await promptDialog({
    title: '新建预设',
    message: '请输入预设名称',
    fields: [
      { key: 'name', label: '预设名', value: `预设 ${Object.keys(presetMap.value).length + 1}` },
    ],
  })
  const name = result?.name?.trim()
  if (!name) return
  if (presetMap.value[name]) {
    toast.warning(`已存在同名预设「${name}」`)
    return
  }
  presetMap.value = {
    ...presetMap.value,
    [name]: { extras: { ...extras.value, presetName: name }, memoryMb: store.settings.memoryMb },
  }
  extras.value = { ...extras.value, presetName: name }
  persistExtras()
  try {
    await persistPresets()
  } catch (e) {
    toast.warning(`保存预设失败：${(e as Error).message}`)
  }
}

/** 删除当前预设（至少保留一组）。 */
async function deletePreset() {
  const name = extras.value.presetName
  if (!(name in presetMap.value)) return
  const ok = await confirmDialog({
    title: '删除预设',
    message: `将删除预设「${name}」，已套用它的实例仍保留当前游戏设置，确定删除吗？`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  const next = { ...presetMap.value }
  delete next[name]
  presetMap.value = next
  const fallback = Object.keys(next)[0] ?? '预设1'
  extras.value = { ...extras.value, presetName: fallback }
  persistExtras()
  try {
    await persistPresets()
    toast.success(`已删除预设「${name}」`)
  } catch (e) {
    toast.warning(`删除预设失败：${(e as Error).message}`)
  }
}

/** Java 列表的说明文案。 */
const JAVA_LIST_TIP = [
  '启动游戏时，会优先选择列表中第一个兼容当前 Minecraft 的 Java。',
  '扫描会合并指向同一个运行时的多个入口（例如 javapath 软链与其真实安装目录）。',
  '若想无视兼容性强制使用某个 Java，请在版本独立设置中修改。',
].join('\n')

/* ----------------------------- 系统内存 ----------------------------- */

/** 真实物理内存（内核/壳层读出；拿不到时为 null，界面显示「读取失败」而不是编数字）。 */
const systemMemory = ref<{ totalMb: number; availableMb: number } | null>(null)

/** 系统总内存（MB）。 */
const totalMemoryMb = computed(() => systemMemory.value?.totalMb ?? 0)

/** 总内存 GB 显示。 */
const totalMemoryGb = computed(() => (totalMemoryMb.value > 0 ? formatGb(totalMemoryMb.value / 1024) : '未知'))

/** 当前可用内存 GB 显示。 */
const availableMemoryGb = computed(() =>
  systemMemory.value ? formatGb(systemMemory.value.availableMb / 1024) : '未知',
)

/** 自动分配的推荐值（系统总内存的一半，1024–8192 MB）。 */
const recommendedMemoryMb = computed(() => autoMemoryMb(totalMemoryMb.value))

/** 实际生效的分配内存（自动模式取推荐值并与落盘值同步）。 */
const effectiveMemoryMb = computed(() =>
  extras.value.autoMemory ? recommendedMemoryMb.value : store.settings.memoryMb,
)

/** 分配条占比。 */
const memoryPercent = computed(() =>
  totalMemoryMb.value > 0
    ? Math.min(100, Math.round((effectiveMemoryMb.value / totalMemoryMb.value) * 100))
    : 0,
)

/** 分配量超过当前可用内存时的提示（游戏可能因预留不到内存而启动失败）。 */
const memoryTight = computed(
  () => !!systemMemory.value && effectiveMemoryMb.value > systemMemory.value.availableMb,
)

/** GB 显示（保留一位小数）。 */
function formatGb(gb: number) {
  return `${Math.round(gb * 10) / 10} GB`
}

/**
 * 手动分配值越界时纠正一次：
 * 内存被换过（或数据来自另一台机器）时，落盘值可能超过「系统总内存的一半」，
 * 这时滑块会被 max 卡住、显示值与落盘值不一致。读不到总内存时不做判断。
 */
function normalizeMemory() {
  if (extras.value.autoMemory || totalMemoryMb.value <= 0) return
  const [min, max] = memoryRange.value
  const current = store.settings.memoryMb
  if (current >= min && current <= max) return
  const fixed = clampMemoryMb(current, totalMemoryMb.value)
  void store.saveSettings({ memoryMb: fixed })
  toast.warning(
    `分配内存 ${current} MB 超出允许范围（${min}–${max} MB），已调整为 ${formatGb(fixed / 1024)}`,
  )
}

/** 手动分配内存下限 / 上限（上限不超过系统总内存的一半，读不到总内存时与钳制逻辑保持一致 4096）。 */
const memoryRange = computed<[number, number]>(() => {
  const ceiling = totalMemoryMb.value > 1024
    ? Math.max(1024, Math.floor(totalMemoryMb.value / 2 / 256) * 256)
    : 4096
  return [512, ceiling]
})

/** 读取真实物理内存（壳层 GlobalMemoryStatusEx）。 */
async function loadSystemMemory() {
  try {
    const info = await call<{ totalMb: number; availableMb: number }>('system_memory')
    if (info && info.totalMb > 0) systemMemory.value = info
  } catch {
    systemMemory.value = null
  }
}

/** 分配内存提交（自动模式下拖动滑块会先关掉自动，再写入手动值）。 */
function onMemoryChange(e: Event) {
  const value = clampMemoryMb(Number((e.target as HTMLInputElement).value), totalMemoryMb.value)
  extras.value = { ...extras.value, autoMemory: false }
  void store.saveSettings({ memoryMb: value, ...extrasPatch(extras.value) })
}

/** 自动配置内存开关：开启时立刻按推荐值写回内核，关闭时保留当前值。 */
async function toggleAutoMemory(on: boolean) {
  extras.value = { ...extras.value, autoMemory: on }
  const memoryMb = on ? recommendedMemoryMb.value : store.settings.memoryMb
  await store.saveSettings({ memoryMb, ...extrasPatch(extras.value) })
}

/* ------------------------------- 核心字段 ------------------------------- */

/** 自动检查更新（核心字段，直接落盘）。 */
const autoUpdate = computed({
  get: () => store.settings.autoUpdate,
  set: (v) => {
    store.saveSettings({ autoUpdate: v }).catch(() => {})
  },
})

/** 自动后台下载更新（无痕更新主开关）。 */
const autoDownloadUpdate = computed({
  get: () => extras.value.autoDownloadUpdate,
  set: (v) => {
    setExtra('autoDownloadUpdate', v)
  },
})

/* ------------------------------- Java 管理 ------------------------------ */

/** 探测到的 Java 列表（来自内核 `scan_java`，已合并重复入口）。 */
const javas = ref<JavaEntry[]>([])
/** 探测中（刷新按钮禁用，避免重复触发）。 */
const javaScanning = ref(false)
/** 用户从列表移除的 Java（按路径存本地 KV，重扫后仍然不再出现）。 */
const HIDDEN_JAVA_KEY = 'hidden-javas'
const hiddenJavaPaths = ref<string[]>([])

/** 读取被隐藏的 Java 路径。 */
async function loadHiddenJavas() {
  try {
    const raw = await kvGet(HIDDEN_JAVA_KEY)
    hiddenJavaPaths.value = raw ? (JSON.parse(raw) as string[]) : []
    if (!Array.isArray(hiddenJavaPaths.value)) hiddenJavaPaths.value = []
  } catch {
    hiddenJavaPaths.value = []
  }
}

/** 写入被隐藏的 Java 路径。 */
async function persistHiddenJavas() {
  await call('kv_set', { key: HIDDEN_JAVA_KEY, value: JSON.stringify(hiddenJavaPaths.value) })
}

/** 读取 Java 列表：首次进入用缓存，手动刷新才强制重新探测。 */
async function refreshJavaList(force = false) {
  if (javaScanning.value) return
  javaScanning.value = true
  try {
    const list = await (force ? javaManager.refresh() : javaManager.allAvailable())
    javas.value = list
      .filter((j) => !hiddenJavaPaths.value.includes(j.path))
      .map((j) => ({
        major: j.major,
        version: j.version,
        vendor: j.vendor,
        arch: j.arch,
        path: j.path,
      }))
    if (force) {
      if (javas.value.length > 0) toast.success(`已找到 ${javas.value.length} 个 Java`)
      else toast.info('未发现已安装的 Java，可手动指定路径')
    }
  } finally {
    javaScanning.value = false
  }
}

/** 「重新获取」按钮：绕过缓存强制重扫。 */
function onRefreshJava() {
  void refreshJavaList(true)
}

// 首次进入设置页：拿真实内存 + Java 列表 + 预设表（Java 有缓存时直接复用，不重复探测）
onMounted(() => {
  void loadGlobalIsolation()
  void loadBedrockSource()
  void (async () => {
    await Promise.all([loadSystemMemory(), loadHiddenJavas()])
    void refreshJavaList()
    void loadPresets()
    // 自动配置内存：把推荐值同步给内核，避免内核里还是旧的手动值
    if (extras.value.autoMemory && totalMemoryMb.value > 0) {
      const recommended = recommendedMemoryMb.value
      if (store.settings.memoryMb !== recommended) {
        void store.saveSettings({ memoryMb: recommended })
      }
    }
    normalizeMemory()
  })()
  // 已保存的自定义窗口图标：进入设置页时重新应用一次
  if (isTauri && extras.value.iconPath) {
    void call('set_window_icon', { path: extras.value.iconPath }).catch(() => {})
  }
})

// 进入基岩版分节时确保本机包清单是最新的（store 里已有就不重复探测）
watch(
  section,
  (s) => {
    if (s === 'bedrock' && store.bedrockPackages.length === 0 && !store.bedrockLoading) {
      void store.refreshBedrock()
    }
  },
  { immediate: true },
)

/** 打开 Java 所在文件夹（不修改任何配置）。 */
function revealJava(j: JavaEntry) {
  void call('open_folder_in_explorer', { path: j.path }).catch(() => toast.error('无法打开所在文件夹'))
}

/** 待移除的 Java（删除走弹窗确认）。 */
const removeTarget = ref<JavaEntry | null>(null)

/** 请求移除：先打开确认弹窗。 */
function askRemoveJava(j: JavaEntry) {
  removeTarget.value = j
}

/** 确认移除：记进隐藏表并从列表移除（不删除磁盘文件，重扫也不会再冒出来）。 */
async function confirmRemoveJava() {
  const target = removeTarget.value
  if (!target) return
  javas.value = javas.value.filter((item) => item.path !== target.path)
  removeTarget.value = null
  // 被移除的正好是当前指定给游戏用的那个：一并清空，让内核回落到自动挑选，
  // 否则「列表里已经没有它」和「启动仍用它」会互相矛盾。
  if (store.settings.javaPath && store.settings.javaPath === target.path) {
    await store.saveSettings({ javaPath: '' }).catch(() => {})
  }
  if (!hiddenJavaPaths.value.includes(target.path)) {
    hiddenJavaPaths.value = [...hiddenJavaPaths.value, target.path]
  }
  try {
    await persistHiddenJavas()
    toast.success(`已从列表移除 Java ${target.major}（未删除本地文件）`)
  } catch (e) {
    toast.warning(`保存移除记录失败：${(e as Error).message}`)
  }
}

/** 手动指定 Java 路径：选择可执行文件后探测并写回全局设置。 */
async function pickJavaManually() {
  try {
    const picked = await openDialog({
      multiple: false,
      directory: false,
      filters: [{ name: 'Java 可执行文件', extensions: ['exe'] }],
    })
    if (typeof picked !== 'string' || !picked) return
    const found = await call<{
      path: string
      version: string
      major: number
      vendor: string
      arch: string
    }>('probe_java', { path: picked })
    await store.saveSettings({ javaPath: found.path })
    // 手动添加的 Java 若之前被移除过，这里解除隐藏
    if (hiddenJavaPaths.value.includes(found.path)) {
      hiddenJavaPaths.value = hiddenJavaPaths.value.filter((p) => p !== found.path)
      await persistHiddenJavas().catch(() => {})
    }
    javas.value = [
      ...javas.value.filter((j) => j.path !== found.path),
      { major: found.major, version: found.version, vendor: found.vendor, arch: found.arch, path: found.path },
    ]
  } catch (e) {
    toast.warning(`选择 Java 失败：${(e as Error).message}`)
  }
}

/* --------------------------- Java 在线下载 --------------------------- */

/** 下载 Java 弹窗开关。 */
const javaDownloadOpen = ref(false)
/** 选中的 Java 大版本（默认取最新可用版本）。 */
const javaMajor = ref('21')
/** 选中的 Java 发行版：Eclipse Temurin（走清华镜像）/ 微软 OpenJDK。 */
const javaVendor = ref<'temurin' | 'microsoft'>('temurin')
const JAVA_VENDORS = [
  { value: 'temurin', label: 'Eclipse Temurin（Adoptium，清华镜像，体积小）' },
  { value: 'microsoft', label: 'Microsoft OpenJDK（微软 CDN，完整 JDK）' },
] as const
/** 是否正在在线安装 Java。 */
const javaDownloading = ref(false)
/** 当前可下载的大版本（壳层向 Adoptium 查得；失败时用内置兜底列表）。 */
const javaReleases = ref<Array<{ value: string; label: string }>>([])

const FALLBACK_JAVA_MAJORS = [8, 11, 17, 21, 25]

/** 拉取「当前可下载的 Java 大版本」，避免列出根本不存在的版本。 */
async function loadJavaReleases() {
  try {
    const list = await call<number[]>('java_available_releases')
    const majors = (Array.isArray(list) ? list : []).filter((v) => Number.isFinite(v) && v >= 8)
    if (majors.length > 0) {
      javaReleases.value = majors
        .sort((a, b) => a - b)
        .map((v) => ({ value: String(v), label: `Java ${v}` }))
    }
  } catch {
    /* 网络不可用时用兜底列表 */
  }
  if (javaReleases.value.length === 0) {
    javaReleases.value = FALLBACK_JAVA_MAJORS.map((v) => ({ value: String(v), label: `Java ${v}` }))
  }
  // 默认选中 LTS 档（21 → 17 → 11 → 8 → 最高可用），而不是无脑选最高版本：
  // 大版本越高并不越适合所有整合包，21 仍是当前覆盖面最好的选择。
  // 只在「当前选择已不可下载」时才改，避免每次打开弹窗都覆盖用户上一次的选择。
  if (!javaReleases.value.some((o) => o.value === javaMajor.value)) {
    const LTS_ORDER = ['21', '17', '11', '8']
    const picked = LTS_ORDER.find((v) => javaReleases.value.some((o) => o.value === v))
    javaMajor.value = picked ?? javaReleases.value[javaReleases.value.length - 1].value
  }
}

function openJavaDownload() {
  javaDownloadOpen.value = true
  void loadJavaReleases()
}

/** 在线安装 Java 运行时（内核下载 + 解压 + 探测），完成后写回 javaPath。 */
async function downloadJava() {
  if (javaDownloading.value) return
  javaDownloading.value = true
  try {
    const result = await store.installJava(Number(javaMajor.value), javaVendor.value)
    if (result) {
      // 用内核探测到的完整信息（版本名 / 供应商 / 架构）建行，
      // 否则刚装完的那一行只显示「Java 21」，跟其它行信息量不对等。
      const runtime = result.runtime
      javas.value = [
        ...javas.value.filter((j) => j.path !== runtime.path),
        {
          major: runtime.major,
          path: runtime.path,
          version: runtime.version,
          vendor: runtime.vendor,
          arch: runtime.arch,
        },
      ]
      // 新装的 Java 不在旧扫描缓存里，后台重扫一次，避免下次进入页面看不到
      void javaManager.refresh()
      javaDownloadOpen.value = false
    }
  } finally {
    javaDownloading.value = false
  }
}

/** 打开图片选择器；浏览器预览没有本地文件访问能力。 */
async function pickImagePath(): Promise<string | null> {
  if (!isTauri) {
    toast.info('浏览器预览无法访问本地文件，请在桌面端操作。')
    return null
  }
  const picked = await openDialog({
    multiple: false,
    directory: false,
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
  })
  return typeof picked === 'string' ? picked : null
}

/** 预设窗口图标：图在壳里编译期嵌好，这里只传名字，不落用户文件。 */
const ICON_PRESET_OPTIONS = [
  { value: '', label: '无（默认图标）' },
  { value: 'grass', label: '草方块' },
  { value: 'command', label: '命令方块' },
  { value: 'lamp', label: '红石灯' },
  { value: 'gold', label: '金块' },
  { value: 'aelux', label: 'Aelux' },
]

/** 选一个预设图标：立刻换掉窗口图标，下次启动照偏好恢复。 */
async function pickIconPreset(name: string) {
  setExtra('iconPath', name)
  if (!isTauri) return
  try {
    await call('set_window_icon_preset', { name })
  } catch (e) {
    toast.warning(`设置图标失败：${String(e).replace(/^Error:\s*/i, '')}`)
  }
}

/* ------------------------------- 主题模式 ------------------------------- */

/** 主题模式下拉提交（store.setTheme 同步 data-theme 并落盘）。 */
function onThemeValue(value: string) {
  store.setTheme(value === 'light' || value === 'dark' ? value : 'system')
}

/** 启动器语言：保存偏好并应用语言包；未支持的语言回退简体中文并提示。 */

/** 更新状态展示：检查中 / 下载中 / 已就绪等文案。 */
const updateStateText = computed(() => {
  switch (store.updateState) {
    case 'checking':
      return '正在检查更新…'
    case 'downloading':
      return '正在后台下载更新…'
    case 'staged':
      return `新版本 ${store.stagedVersion} 已就绪，下次启动自动生效`
    default:
      return store.updateInfo?.status === 'up-to-date' ? '已是最新版本' : ''
  }
})

/** 选择背景图片：写入路径并切到「自定义」背景，App 根节点会立即应用。 */
async function pickBackground() {
  try {
    const path = await pickImagePath()
    if (!path) return
    // asset 协议只放行用户亲手选过的文件，选完立刻放行，否则背景图不显示。
    await call('allow_asset_path', { path }).catch(() => {})
    extras.value = { ...extras.value, backgroundMode: 'custom', backgroundPath: path }
    persistExtras()
  } catch (e) {
    toast.warning(`选择背景失败：${(e as Error).message}`)
  }
}

/** 清除自定义背景：回到默认纯色底。 */
function clearBackground() {
  extras.value = { ...extras.value, backgroundMode: 'default', backgroundPath: '' }
  persistExtras()
}

/** 选择缓存目录：目录由内核 `cache_dir` 使用，切换后新下载落到新位置。 */
async function pickCacheFolder() {
  if (!isTauri) {
    toast.info('浏览器预览无法选择本地目录，请在桌面端操作。')
    return
  }
  try {
    const picked = await openDialog({ multiple: false, directory: true })
    if (typeof picked !== 'string') return
    extras.value = { ...extras.value, cacheFolderMode: 'custom', cacheFolderPath: picked }
    persistExtras()
  } catch (e) {
    toast.warning(`选择缓存目录失败：${(e as Error).message}`)
  }
}

/** 文件下载源切换（写偏好并落盘；内核下次读取配置时生效）。 */
function onFileSourceValue(value: string) {
  setExtra('fileSource', value as SettingsExtras['fileSource'])
}

/** 版本下载源切换。 */
function onVersionSourceValue(value: string) {
  setExtra('versionSource', value as SettingsExtras['versionSource'])
}

/** 最大线程数提交。 */
function onParallelChange(e: Event) {
  setExtra('maxParallel', clampParallel(Number((e.target as HTMLInputElement).value)))
}

/** 下载限速（MB/s，0 = 不限制）：滑块取值夹到 0–30、按 0.1 取整。 */
function onSpeedLimitChange(e: Event) {
  setExtra('downloadSpeedLimit', clampSpeedLimit(Number((e.target as HTMLInputElement).value)))
}

/** 清理下载缓存：二次确认后由内核删除缓存目录内容。 */
async function clearDownloadCache() {
  const ok = await confirmDialog({
    title: '清理下载缓存',
    message: '将删除缓存目录中的全部文件（下次需要时会重新下载），确定继续吗？',
    confirmText: '清理',
    danger: true,
  })
  if (!ok) return
  try {
    const removed = await call<number>('clear_cache')
    toast.success(`已清理 ${removed} 项缓存`)
  } catch (e) {
    toast.error(`清理缓存失败：${(e as Error).message}`)
  }
}
</script>

<template>
  <div class="page-view active sub-page settings-page">
    <!-- ==================== 全局设置 ==================== -->
    <template v-if="section === 'global'">
      <!-- 启动选项 -->
      <SettingGroup title="启动选项" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            游戏窗口标题
            <div class="setting-desc">留空时使用默认标题；{date} / {time} 显示当前时间</div>
          </div>
          <input
            class="setting-input"
            :value="extras.windowTitle"
            placeholder="默认"
            @change="onTextInput('windowTitle', $event)"
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            自定义图标
            <div class="setting-desc">游戏窗口与任务栏显示的图标</div>
          </div>
          <AlxSelect
            :model-value="extras.iconPath"
            :options="ICON_PRESET_OPTIONS"
            @update:model-value="(v: string) => pickIconPreset(v)"
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            自定义信息
            <div class="setting-desc">显示在游戏窗口标题中，留空则不显示</div>
          </div>
          <input
            class="setting-input"
            :value="extras.customInfo"
            placeholder="无"
            @change="onTextInput('customInfo', $event)"
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            启动器可见性
            <div class="setting-desc">游戏启动后启动器的行为</div>
          </div>
          <AlxSelect
            :model-value="extras.launcherVisibility"
            :options="LAUNCHER_VISIBILITY_OPTIONS"
            @update:model-value="(v: string) => setChoice('launcherVisibility', v)"
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            进程优先级
            <div class="setting-desc">越高游戏越流畅，但可能影响其他程序</div>
          </div>
          <AlxSelect
            :model-value="extras.processPriority"
            :options="PROCESS_PRIORITY_OPTIONS"
            @update:model-value="(v: string) => setChoice('processPriority', v)"
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            窗口大小
            <div class="setting-desc">游戏窗口的初始尺寸</div>
          </div>
          <div class="window-size-row">
            <AlxSelect
              :model-value="extras.windowSize"
              :options="WINDOW_SIZE_OPTIONS"
              @update:model-value="(v: string) => setChoice('windowSize', v)"
            />
            <template v-if="extras.windowSize === 'custom'">
              <input
                class="setting-input window-size-input"
                type="number"
                :min="WINDOW_WIDTH_RANGE[0]"
                :max="WINDOW_WIDTH_RANGE[1]"
                :value="extras.windowWidth"
                @change="onWindowDimension('windowWidth', $event)"
              />
              <span class="window-size-x">×</span>
              <input
                class="setting-input window-size-input"
                type="number"
                :min="WINDOW_HEIGHT_RANGE[0]"
                :max="WINDOW_HEIGHT_RANGE[1]"
                :value="extras.windowHeight"
                @change="onWindowDimension('windowHeight', $event)"
              />
            </template>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            快速游玩
            <div class="setting-desc">启动游戏后直接进入指定目标（仅 1.20+ 生效）</div>
          </div>
          <AlxSelect
            :model-value="extras.quickPlay"
            :options="QUICK_PLAY_OPTIONS"
            @update:model-value="(v: string) => setChoice('quickPlay', v)"
          />
        </div>

        <div v-if="extras.quickPlay !== 'none'" class="setting-row">
          <div class="setting-label">
            <template v-if="extras.quickPlay === 'singleplayer'">目标世界</template>
            <template v-else-if="extras.quickPlay === 'realms'">Realms ID</template>
            <template v-else>服务器地址</template>
            <div class="setting-desc">
              {{
                extras.quickPlay === 'singleplayer'
                  ? '存档在实例世界列表中的名称'
                  : extras.quickPlay === 'realms'
                    ? '要加入的 Realms 世界 ID'
                    : '格式为 域名:端口，端口可省略'
              }}
            </div>
          </div>
          <input
            class="setting-input"
            :value="store.quickPlayTarget"
            :placeholder="extras.quickPlay === 'multiplayer' ? 'server.example.com:25565' : '无'"
            @change="onQuickPlayTarget($event)"
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            登录方式
            <div class="setting-desc">
              选了固定方式后，点侧栏账户卡就直接用那种方式登录；自动则照旧进账户页
            </div>
          </div>
          <AlxSelect
            :model-value="extras.loginMode"
            :options="LOGIN_MODE_PREF_OPTIONS"
            @update:model-value="(v: string) => setExtra('loginMode', v as SettingsExtras['loginMode'])"
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            启动前执行命令
            <div class="setting-desc">游戏启动前在系统 shell 中执行一次</div>
          </div>
          <input
            class="setting-input"
            :value="extras.preLaunchCommand"
            placeholder="无"
            @change="onTextInput('preLaunchCommand', $event)"
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            版本隔离
            <div class="setting-desc">
              存档、模组、资源包都跟着各自版本走；单个版本可在版本设置里覆盖
            </div>
          </div>
          <AlxSelect
            :model-value="globalIsolation"
            :options="ISOLATION_OPTIONS"
            @update:model-value="setGlobalIsolation"
          />
        </div>
      </SettingGroup>

      <!-- 预设 -->
      <SettingGroup title="预设" :collapsible="false">
        <p class="setting-note">
          预设保存一组游戏设置，所有实例默认继承，可在实例的游戏设置里覆盖。
        </p>
        <div class="setting-row">
          <div class="setting-label">
            当前预设
            <div class="setting-desc">实例默认继承该预设的游戏设置</div>
          </div>
          <div class="setting-controls">
            <AlxSelect
              :model-value="extras.presetName"
              :options="presetOptions"
              @update:model-value="(v: string) => setChoice('presetName', v)"
            />
            <button type="button" class="btn-download btn-ghost" @click="addPreset">新建预设</button>
            <button
              type="button"
              class="setting-btn"
              :disabled="!canDeletePreset"
              @click="deletePreset"
            >
              删除
            </button>
          </div>
        </div>
      </SettingGroup>

      <!-- 内存分配 -->
      <SettingGroup title="内存分配" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            自动配置内存
            <div class="setting-desc">按系统总内存的一半分配（1024–8192 MB）；关闭后手动指定</div>
          </div>
          <AlxToggle :model-value="extras.autoMemory" @update:model-value="toggleAutoMemory" />
        </div>

        <div v-if="!extras.autoMemory" class="setting-row">
          <div class="setting-label">
            分配内存
            <div class="setting-desc">{{ formatGb(effectiveMemoryMb / 1024) }}</div>
          </div>
          <input
            class="setting-range"
            type="range"
            :min="memoryRange[0]"
            :max="memoryRange[1]"
            step="256"
            :value="effectiveMemoryMb"
            @change="onMemoryChange"
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            内存分配
            <div class="setting-desc">
              系统总内存 {{ totalMemoryGb }}<template v-if="systemMemory">，当前可用 {{ availableMemoryGb }}</template>
            </div>
          </div>
          <div class="setting-label setting-memory-value">
            游戏分配 {{ formatGb(effectiveMemoryMb / 1024) }}
            <div class="setting-desc">{{ extras.autoMemory ? '自动配置' : '手动指定' }}</div>
          </div>
        </div>
        <div v-if="memoryTight" class="setting-row setting-row-warn">
          <div class="setting-warning">
            分配的内存超过当前可用内存（{{ availableMemoryGb }}），游戏可能因预留不到内存而启动失败；建议关闭其他程序或调低分配值
          </div>
        </div>
        <div class="setting-row setting-row-bar">
          <div class="memory-bar">
            <div class="memory-bar-fill" :style="{ width: `${memoryPercent}%` }"></div>
          </div>
        </div>
      </SettingGroup>

      <!-- 高级选项 -->
      <SettingGroup title="高级选项" :default-open="false">
        <div class="setting-row stacked">
          <div class="setting-label">
            Java 虚拟机参数
            <div class="setting-desc">一行一个参数，逐行追加到启动命令；留空使用版本自带参数</div>
          </div>
          <textarea
            class="setting-input wide setting-textarea"
            rows="2"
            :value="extras.jvmArgs"
            placeholder="例如：-XX:+UseStringDeduplication"
            @change="onArgsInput('jvmArgs', $event)"
          ></textarea>
        </div>

        <div class="setting-row stacked">
          <div class="setting-label">
            游戏启动参数
            <div class="setting-desc">一行一个参数，追加到游戏主类之后的参数</div>
          </div>
          <textarea
            class="setting-input wide setting-textarea"
            rows="2"
            :value="extras.gameArgs"
            placeholder="无"
            @change="onArgsInput('gameArgs', $event)"
          ></textarea>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="setting-label-line">
              Java 列表
              <AlxInfoTip :text="JAVA_LIST_TIP" />
            </span>
            <div class="setting-desc">{{ store.settings.javaPath || '未指定，将自动选择' }}</div>
          </div>
          <div class="setting-controls">
            <button
              type="button"
              class="setting-icon-btn"
              title="重新获取 Java 列表"
              aria-label="重新获取 Java 列表"
              :disabled="javaScanning"
              @click="onRefreshJava"
            >
              <AlxIcon name="refresh" :size="15" />
            </button>
            <button
              type="button"
              class="setting-icon-btn"
              title="Java 管理"
              aria-label="Java 管理"
              @click="store.routerPush('/settings/java')"
            >
              <AlxIcon name="settings" :size="15" />
            </button>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            内存管理
            <div class="setting-desc">选择游戏使用的垃圾回收器（按 Java 版本自动取舍）</div>
          </div>
          <AlxSelect
            :model-value="extras.gcMode"
            :options="GC_MODE_OPTIONS"
            @update:model-value="(v: string) => setExtra('gcMode', v as SettingsExtras['gcMode'])"
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            启动游戏前进行内存优化
            <div class="setting-desc">启动前把启动器的空闲内存交还系统，刚开机就启动时少卡一下</div>
          </div>
          <AlxToggle
            :model-value="extras.memoryOptimize"
            @update:model-value="(v: boolean) => setExtra('memoryOptimize', v)"
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            禁用 Java Launch Wrapper
            <div class="setting-desc">只在非 GBK 代码页的系统上生效，用于修 Java 18+ 传中文参数乱码</div>
          </div>
          <AlxToggle
            :model-value="extras.disableJlw"
            @update:model-value="(v: boolean) => setExtra('disableJlw', v)"
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            禁用 LWJGL Unsafe Agent
            <div class="setting-desc">只对依赖 lwjgl 3.4.1 的版本生效，用于修它的反射性能问题</div>
          </div>
          <AlxToggle
            :model-value="extras.disableLua"
            @update:model-value="(v: boolean) => setExtra('disableLua', v)"
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            使用高性能显卡
            <div class="setting-desc">把 java.exe 登记进 Windows 图形首选项，双显卡机器上不走核显</div>
          </div>
          <AlxToggle
            :model-value="extras.highPerfGpu"
            @update:model-value="(v: boolean) => setExtra('highPerfGpu', v)"
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            在正版登录时验证 SSL 证书
            <div class="setting-desc">关掉后登录请求不校验证书链，只给本地代理或抓包调试用</div>
          </div>
          <AlxToggle
            :model-value="extras.verifySslOnLogin"
            @update:model-value="(v: boolean) => setExtra('verifySslOnLogin', v)"
          />
        </div>
      </SettingGroup>

      <!-- 这一组管的是所有版本通用的启动行为，单版本的设置去对应版本里改 -->
      <div class="setting-actions">
        <button type="button" class="btn-download" @click="goInstanceSetup">版本独立设置</button>
      </div>
    </template>

    <!-- ==================== Java 运行环境管理 ==================== -->
    <template v-else-if="section === 'java'">
      <SettingGroup title="已安装的 Java" :collapsible="false" class="java-group">
        <!-- Java 列表：版本徽标 + 版本名 / 架构 / 供应商 + 路径，右侧打开文件夹与移除 -->
        <template v-if="javas.length > 0">
          <div v-for="j in javas" :key="j.path" class="list-item java-row">
            <div class="item-left">
              <span class="java-badge">{{ j.major }}</span>
              <div class="item-info">
                <div class="item-title">
                  {{ j.version ?? `Java ${j.major}` }}
                  <span v-if="j.arch" class="java-chip">架构: {{ j.arch }}</span>
                  <span v-if="j.vendor" class="java-chip">供应商: {{ j.vendor }}</span>
                </div>
                <div class="item-desc" :title="j.path">{{ j.path }}</div>
              </div>
            </div>
            <div class="item-right java-actions">
              <button
                type="button"
                class="setting-icon-btn"
                title="打开所在文件夹"
                aria-label="打开所在文件夹"
                @click="revealJava(j)"
              >
                <AlxIcon name="folder" :size="16" />
              </button>
              <button
                type="button"
                class="setting-icon-btn"
                title="从列表移除"
                aria-label="从列表移除"
                @click="askRemoveJava(j)"
              >
                <AlxIcon name="trash" :size="16" />
              </button>
            </div>
          </div>
        </template>
        <!-- 空态：未探测到 Java -->
        <div v-else class="empty-state">
          <AlxIcon name="coffee" :size="32" />
          <span>{{ javaScanning ? '正在获取本机 Java…' : '未发现已安装的 Java' }}</span>
          <span class="setting-desc">点击下方「自动获取」扫描，或使用「添加 Java」手动选择。</span>
        </div>
      </SettingGroup>

      <!-- 底部动作：列表下方常驻，不遮挡最后一行 -->
      <div class="setting-actions">
        <button type="button" class="btn-download" :disabled="javaScanning" @click="onRefreshJava">
          自动获取
        </button>
        <button type="button" class="btn-download" @click="openJavaDownload">下载 Java</button>
        <button type="button" class="btn-download" @click="pickJavaManually">添加 Java</button>
      </div>

      <!-- 在线下载 Java：Adoptium / 微软 OpenJDK 两种发行版 -->
      <AlxModal :open="javaDownloadOpen" title="下载 Java" @close="javaDownloadOpen = false">
        <div class="modal-field">
          <span class="modal-field-label">发行版</span>
          <AlxSelect v-model="javaVendor" :options="JAVA_VENDORS" />
        </div>
        <div class="modal-field">
          <span class="modal-field-label">版本</span>
          <AlxSelect v-model="javaMajor" :options="javaReleases" />
        </div>
        <template #actions>
          <button type="button" class="btn-sub" @click="javaDownloadOpen = false">取消</button>
          <button type="button" class="btn-download" :disabled="javaDownloading" @click="downloadJava">
            {{ javaDownloading ? '正在下载…' : '下载 Java' }}
          </button>
        </template>
      </AlxModal>

      <!-- 从全局 Java 列表移除（二次确认弹窗，不改动磁盘文件） -->
      <AlxModal :open="removeTarget !== null" title="从列表移除 Java" @close="removeTarget = null">
        <p class="modal-note">
          将从全局 Java 列表中移除
          <strong>{{ removeTarget?.version ?? `Java ${removeTarget?.major ?? ''}` }}</strong>，
          不会删除磁盘上的 Java 文件，之后仍可用「添加 Java」重新加回。
        </p>
        <template #actions>
          <button type="button" class="btn-sub" @click="removeTarget = null">取消</button>
          <button type="button" class="btn-download" @click="confirmRemoveJava">移除</button>
        </template>
      </AlxModal>
    </template>

    <!-- ==================== 基岩版设置 ==================== -->
    <template v-else-if="section === 'bedrock'">
      <SettingGroup title="下载" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            默认通道
            <div class="setting-desc">下载页默认选中的通道</div>
          </div>
          <AlxSelect
            :model-value="extras.bedrockChannel"
            :options="BEDROCK_CHANNEL_OPTIONS"
            @update:model-value="(v: string) => setExtra('bedrockChannel', v as SettingsExtras['bedrockChannel'])"
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            下载源
            <div class="setting-desc">优先官方直链，明显偏慢时再测备用节点</div>
          </div>
          <AlxSelect
            :model-value="bedrockSource"
            :options="BEDROCK_SOURCE_OPTIONS"
            @update:model-value="setBedrockSource"
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            安装包目录
            <div class="setting-desc">
              {{ bedrockDir || '.aelux/installers/bedrock' }}
            </div>
          </div>
          <button type="button" class="btn-download btn-ghost" @click="openBedrockDir">打开目录</button>
        </div>
      </SettingGroup>

      <SettingGroup title="本机已装" :collapsible="false">
        <div v-if="store.bedrockLoading" class="setting-row">
          <div class="setting-label"><div class="setting-desc">正在读取本机基岩版…</div></div>
        </div>
        <div v-else-if="!systemBedrockPackages.length" class="setting-row">
          <div class="setting-label">没有检测到系统注册的基岩版</div>
          <button type="button" class="btn-download btn-ghost" @click="store.refreshBedrock()">
            重新检测
          </button>
        </div>
        <div v-for="p in systemBedrockPackages" :key="p.id" class="setting-row">
          <div class="setting-label">
            {{ p.version }}
            <div class="setting-desc">{{ p.packageFamily }}</div>
          </div>
        </div>
      </SettingGroup>
    </template>

    <!-- ==================== 启动器通用设置 ==================== -->
    <template v-else-if="section === 'general'">
      <SettingGroup :title="t('settings.basic')" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            {{ t('settings.language') }}
            <div class="setting-desc">
              {{ t('settings.languageDesc') }}
            </div>
          </div>
          <div class="setting-controls language-row">
            <AlxSelect
              :model-value="extras.launcherLanguage"
              :options="languageOptions"
              @update:model-value="setLauncherLanguage"
            />
          </div>
        </div>
      </SettingGroup>

      <SettingGroup :title="t('settings.launcherUpdate')" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            更新源
            <div class="setting-desc">自动会同时测速各节点，取最快的那个；选中的节点不通时依次换下一个。</div>
          </div>
          <AlxSelect
            :model-value="extras.updateSource"
            :options="UPDATE_SOURCE_OPTIONS"
            @update:model-value="(v: string) => setExtra('updateSource', v as SettingsExtras['updateSource'])"
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            启动器更新版本
            <div class="setting-desc">
              {{ store.updateChannelPref === 'auto'
                ? `跟随当前版本：${store.appVersion}，走${store.installedChannel === 'dev' ? '测试版' : '正式版'}通道`
                : (store.updateChannelPref === 'dev' ? '只检查测试版更新，正式版发布不会自动装' : '只检查正式版更新，测试版发布不会自动装') }}
            </div>
          </div>
          <AlxSelect
            :model-value="store.updateChannelPref"
            :options="UPDATE_CHANNEL_OPTIONS"
            @update:model-value="onUpdateChannelValue"
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            自动后台下载更新
            <div class="setting-desc">无痕更新：发现新版本即后台下载，就绪后下次启动自动生效，全程不打扰</div>
          </div>
          <AlxToggle v-model="autoDownloadUpdate" />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            自动显示更新弹窗
            <div class="setting-desc">未开启自动下载时，发现新版本直接弹出更新提示</div>
          </div>
          <AlxToggle
            :model-value="extras.showUpdateDialog"
            @update:model-value="(v: boolean) => setExtra('showUpdateDialog', v)"
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            自动显示所有公告
            <div class="setting-desc">启动时展示全部未读公告</div>
          </div>
          <AlxToggle
            :model-value="extras.showAnnouncements"
            @update:model-value="(v: boolean) => setExtra('showAnnouncements', v)"
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            自动检查更新
            <div class="setting-desc">启动时检查启动器新版本</div>
          </div>
          <AlxToggle v-model="autoUpdate" />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            更新状态
            <div v-if="updateStateText" class="setting-desc">{{ updateStateText }}</div>
            <div v-else class="setting-desc">当前版本 {{ store.appVersion }}</div>
          </div>
          <button
            v-if="store.updateState === 'staged'"
            type="button"
            class="setting-btn"
            @click="store.applyUpdateRestart()"
          >
            立即重启更新
          </button>
          <button
            v-else-if="store.updateState === 'idle' && store.updateInfo?.status === 'available'"
            type="button"
            class="setting-btn"
            @click="store.downloadUpdate()"
          >
            立即下载
          </button>
          <button
            v-else
            type="button"
            class="setting-btn"
            :disabled="store.updateState === 'checking' || store.updateState === 'downloading'"
            @click="store.checkForUpdates()"
          >
            {{ store.updateState === 'checking' || store.updateState === 'downloading' ? '进行中…' : '检查更新' }}
          </button>
        </div>
      </SettingGroup>
    </template>

    <!-- ==================== 启动器外观设置 ==================== -->
    <template v-else-if="section === 'appearance'">
      <SettingGroup title="外观" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            主题模式
            <div class="setting-desc">跟随系统 / 浅色 / 深色，立即生效并记住</div>
          </div>
          <AlxSelect
            :model-value="store.theme"
            :options="THEME_OPTIONS"
            @update:model-value="onThemeValue"
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            背景图片
            <div class="setting-desc">{{ extras.backgroundPath || '默认纯色背景' }}</div>
          </div>
          <div class="setting-controls">
            <button
              v-if="extras.backgroundMode === 'custom'"
              type="button"
              class="setting-btn"
              @click="pickBackground"
            >
              选择图片
            </button>
            <button
              v-if="extras.backgroundMode === 'custom'"
              type="button"
              class="setting-btn"
              @click="clearBackground"
            >
              恢复默认
            </button>
            <AlxSelect
              :model-value="extras.backgroundMode"
              :options="BACKGROUND_MODE_OPTIONS"
              @update:model-value="(v: string) => {
                if (v === 'custom') pickBackground()
                else clearBackground()
              }"
            />
          </div>
        </div>
        <div v-if="extras.backgroundMode === 'custom'" class="setting-row stacked">
          <div class="setting-label">
            玻璃透明度
            <div class="setting-desc">
              当前 {{ extras.glassTransparency }}%：0% 是实色面板，100% 完全透明只剩壁纸
            </div>
          </div>
          <input
            type="range"
            class="setting-range"
            min="0"
            max="100"
            step="5"
            :value="extras.glassTransparency"
            @change="onGlassTransparencyChange"
          />
        </div>
        <div v-if="extras.backgroundMode === 'custom'" class="setting-row stacked">
          <div class="setting-label">
            玻璃模糊
            <div class="setting-desc">
              当前 {{ extras.glassBlur }}px：壁纸在面板后磨砂的程度，0px 为完全不模糊（着色更干净、切换页面也更跟手）
            </div>
          </div>
          <input
            type="range"
            class="setting-range"
            min="0"
            max="24"
            step="2"
            :value="extras.glassBlur"
            @change="onGlassBlurChange"
          />
        </div>
      </SettingGroup>
    </template>

    <!-- ==================== 下载设置 ==================== -->
    <template v-else-if="section === 'download'">
      <SettingGroup title="下载源" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            文件下载源
            <div class="setting-desc">自动：官方优先，连接慢或失败立刻换镜像；依赖库另加阿里云 Maven 兜底。</div>
          </div>
          <AlxSelect
            :model-value="extras.fileSource"
            :options="DOWNLOAD_SOURCE_OPTIONS"
            @update:model-value="onFileSourceValue"
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            版本下载源
            <div class="setting-desc">版本清单与版本 JSON 的来源；自动模式官方优先，失败后自动切镜像</div>
          </div>
          <AlxSelect
            :model-value="extras.versionSource"
            :options="DOWNLOAD_SOURCE_OPTIONS"
            @update:model-value="onVersionSourceValue"
          />
        </div>
      </SettingGroup>

      <SettingGroup title="社区资源" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            按当前实例自动筛选
            <div class="setting-desc">
              按当前实例的版本与加载器预填筛选，每次进分类页重新应用。
            </div>
          </div>
          <AlxToggle
            :model-value="extras.autoFilterDownload"
            @update:model-value="(v: boolean) => setExtra('autoFilterDownload', v)"
          />
        </div>
      </SettingGroup>

      <SettingGroup title="下载性能" :collapsible="false">
        <div class="setting-row stacked">
          <div class="setting-label">
            最大线程数
            <div class="setting-desc">
              当前 {{ extras.maxParallel }} 线程：同时下载的文件数上限，设置多少就开多少。
              连续失败率偏高时内核会临时减半，恢复后再爬回这个值
            </div>
          </div>
          <input
            type="range"
            class="setting-range"
            :min="PARALLEL_RANGE[0]"
            :max="PARALLEL_RANGE[1]"
            step="1"
            :value="extras.maxParallel"
            title="同时下载的文件数上限，默认 64；线程越多小文件下得越快，但过高会被公共镜像限速、也更吃内存"
            @change="onParallelChange"
          />
        </div>
        <div class="setting-row stacked">
          <div class="setting-label">
            下载限速
            <div class="setting-desc">
              {{
                extras.downloadSpeedLimit > 0
                  ? `当前 ${extras.downloadSpeedLimit.toFixed(1)} MB/s：所有下载任务合计不超过这个速度`
                  : '当前不限制：跑满带宽。带宽被占满导致游戏卡顿 / 网页打不开时再调'
              }}
            </div>
          </div>
          <input
            type="range"
            class="setting-range"
            :min="SPEED_LIMIT_RANGE[0]"
            :max="SPEED_LIMIT_RANGE[1]"
            :step="SPEED_LIMIT_STEP"
            :value="extras.downloadSpeedLimit"
            title="0 表示不限制；1 MB/s 以下按 0.1 递增，防止边下边玩把整条带宽吃干"
            @change="onSpeedLimitChange"
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            下载缓存文件夹
            <div class="setting-desc">
              {{
                extras.cacheFolderMode === 'default'
                  ? '.aelux/cache（启动器数据目录），存放下载中的临时文件'
                  : extras.cacheFolderPath || '未选择目录'
              }}
            </div>
          </div>
          <div class="setting-controls">
            <button
              v-if="extras.cacheFolderMode === 'custom'"
              type="button"
              class="setting-btn"
              @click="pickCacheFolder"
            >
              选择文件夹
            </button>
            <AlxSelect
              :model-value="extras.cacheFolderMode"
              :options="CACHE_FOLDER_OPTIONS"
              @update:model-value="(v: string) => setExtra('cacheFolderMode', v as SettingsExtras['cacheFolderMode'])"
            />
            <button type="button" class="setting-btn" @click="clearDownloadCache">清理缓存</button>
          </div>
        </div>
      </SettingGroup>
    </template>
  </div>
</template>
