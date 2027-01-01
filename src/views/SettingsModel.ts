/**
 * 设置页数据模型（纯 TS，无 zod）。
 *
 * 字段分两层：
 *   1. 核心层 —— lib/types 的 `Settings`（内存、Java 路径、自动更新等），
 *      由视图直接经 store.settings / store.saveSettings 读写落盘；
 *   2. 界面层 —— 本页新增的偏好（窗口标题、执行命令、语言、并发数、下载源等），
 *      保存时随补丁合并进 kv 'settings'
 *      （store.saveSettings 会把合并后的完整对象整体 JSON 落盘），
 *      读取时按类型回落默认值，形成尽力而为的持久化回路。
 *
 * 只保留「内核真的会执行」的字段：内核配置里没有对应项的开关一律不出现在界面上，
 * 避免用户改了界面却什么都没发生（历史版本曾有一批纯装饰开关，已全部移除）。
 */
import type { Settings } from '../lib/types'
import { SYSTEM_LANGUAGE_VALUE, normalizeLanguagePreference } from '../lib/i18n'

/* ============================== 界面层偏好 ============================== */

/** 启动器可见性（游戏启动后启动器的行为） */
export type LauncherVisibility = 'keep' | 'close' | 'hide-close' | 'hide-reopen' | 'minimize'
/** 进程优先级 */
export type ProcessPriority = 'high' | 'normal' | 'low'
/** 游戏窗口大小 */
export type GameWindowSize = 'fullscreen' | 'default' | 'launcher' | 'custom'
/** 快速游玩目标 */
export type QuickPlay = 'none' | 'multiplayer' | 'singleplayer' | 'realms'
/**
 * 全局登录方式。
 * auto 跟随当前账户（点账户卡去账户页）；其余固定一种，点账户卡就直接用那种方式。
 */
export type LoginModePref = 'auto' | 'both' | 'official' | 'offline' | 'nide' | 'authlib'
/** 内存管理（垃圾回收器） */
export type GcMode = 'zgc' | 'generational-zgc' | 'g1' | 'tuned-g1' | 'none'
/** 启动器更新通道（auto = 跟随当前安装的版本属于哪个通道） */
export type UpdateChannel = 'auto' | 'release' | 'dev'
/** 启动器更新源（auto = 并发测速择优，自建源加权优先） */
export type UpdateSourcePref = 'auto' | 'self' | 'r2' | 'github'
/** 背景图片来源（默认纯白底 / 自定义图片） */
export type BackgroundMode = 'default' | 'custom'

/** 启动器当前平台（侧栏账户行的 Java / 基岩版切换） */
export type PlatformKind = 'java' | 'bedrock'

/** 基岩版默认看的通道（正式 / Beta / 预览），下载页进来时按它选中 */
export type BedrockChannel = 'release' | 'beta' | 'preview'

/** 下载缓存目录来源 */
export type CacheFolderMode = 'default' | 'custom'
/** 下载源偏好（镜像优先 / 自动回落 / 官方优先） */
export type DownloadSourcePref = 'mirror' | 'auto' | 'official'

/** 界面层偏好（核心 Settings 暂未覆盖的字段）。 */
export interface SettingsExtras {
  /** 游戏窗口标题（留空用默认标题） */
  windowTitle: string
  /** 启动前执行的命令（留空不执行） */
  preLaunchCommand: string
  /** 自动配置内存（按系统总内存的一半分配，关闭后手动指定） */
  autoMemory: boolean
  /** 启动器更新通道（跟随当前版本 / 正式版 / 测试版） */
  updateChannel: UpdateChannel
  /**
   * 用户是否手动选过更新通道。
   * false 时一直跟随「当前安装的启动器属于哪个通道」，旧的 release 默认值也不算手选。
   */
  updateChannelManual: boolean
  /** 更新源选择（auto / 自建服务器 / Cloudflare 镜像 / GitHub） */
  updateSource: UpdateSourcePref
  /** 自建更新源地址（根地址，如 https://updates.example.com；留空则不参与测速） */
  updateSelfBase: string
  /** Cloudflare 更新源地址（Pages / R2 等静态托管的根地址） */
  updateR2Base: string
  /** 发现新版本后自动后台下载（无痕更新：就绪后下次启动静默生效） */
  autoDownloadUpdate: boolean
  /** 自动显示更新弹窗 */
  showUpdateDialog: boolean
  /** 自动显示所有公告 */
  showAnnouncements: boolean
  /** 背景图片来源 */
  backgroundMode: BackgroundMode
  /** 自定义背景图片的本地路径（backgroundMode 为 custom 时生效） */
  backgroundPath: string
  /** 当前平台：java 走原版/加载器那套，bedrock 走商店安装的基岩版 */
  platform: PlatformKind
  /** 界面语言偏好：system（跟随系统）/ zh-CN / en-US */
  launcherLanguage: string
  /** 基岩版默认通道（下载页进来时默认选中的那个） */
  bedrockChannel: BedrockChannel
  /** 基岩版当前选中的实例（包族名；空串 = 用版本号最高的那个） */
  bedrockInstance: string
  /** 选中的基岩版实例 id（空＝直接用系统里那个包，无数据隔离） */
  bedrockInstanceId: string
  /** 自定义背景下的玻璃透明度（0 = 实色，100 = 完全透明） */
  glassTransparency: number
  /** 自定义背景下的磨砂模糊半径（px，0 = 不模糊） */
  glassBlur: number
  /** 下载缓存目录来源 */
  cacheFolderMode: CacheFolderMode
  /** 自定义缓存目录（cacheFolderMode 为 custom 时生效） */
  cacheFolderPath: string
  /** 最大并行下载线程数（1–256，默认 64；设置多少就开多少） */
  maxParallel: number
  /** 全局限速（MB/s，0 = 不限制，0.1–30 可调） */
  downloadSpeedLimit: number
  /** 文件下载源（游戏文件、资源等） */
  fileSource: DownloadSourcePref
  /** 版本下载源（版本清单与版本 JSON） */
  versionSource: DownloadSourcePref
  /** 下载社区资源时按当前实例的游戏版本 / 加载器自动预填筛选（默认关闭） */
  autoFilterDownload: boolean

  /* -------------------------- 全局设置：启动选项 -------------------------- */
  /** 自定义窗口图标路径（留空用默认图标） */
  iconPath: string
  /** 自定义信息（显示在游戏窗口） */
  customInfo: string
  /** 启动器可见性 */
  launcherVisibility: LauncherVisibility
  /** 进程优先级 */
  processPriority: ProcessPriority
  /** 游戏窗口大小 */
  windowSize: GameWindowSize
  /** 自定义窗口宽度（windowSize 为 custom 时生效） */
  windowWidth: number
  /** 自定义窗口高度（windowSize 为 custom 时生效） */
  windowHeight: number
  /** 快速游玩 */
  quickPlay: QuickPlay
  /** 全局登录方式：auto 跟随当前账户，其余固定一种（账户卡点击行为随之变化） */
  loginMode: LoginModePref

  /* --------------------------- 全局设置：预设 --------------------------- */
  /** 当前预设名 */
  presetName: string

  /* ------------------------- 全局设置：高级 ------------------------- */
  /** Java 虚拟机参数（一行一个参数） */
  jvmArgs: string
  /** 游戏启动参数（一行一个参数） */
  gameArgs: string
  /** 内存管理（垃圾回收器） */
  gcMode: GcMode
  /** 禁用 Java Launch Wrapper（非 GBK 代码页上 Java 18+ 中文参数乱码的垫片） */
  disableJlw: boolean
  /** 禁用 LWJGL Unsafe Agent（lwjgl 3.4.1 的性能修复） */
  disableLua: boolean
  /** 使用高性能显卡：给 java.exe 登记 Windows 图形首选项 */
  highPerfGpu: boolean
  /** 正版登录时校验 SSL 证书 */
  verifySslOnLogin: boolean
  /** 启动游戏前整理内存 */
  memoryOptimize: boolean
}

/** 界面层默认值（模块内使用；视图经 readExtras 间接取得）。 */
const DEFAULT_EXTRAS: SettingsExtras = {
  windowTitle: '',
  preLaunchCommand: '',
  autoMemory: true,
  // 默认跟随本机安装的那个版本：装的是测试版就走测试通道，装的是正式版就走正式通道
  updateChannel: 'auto',
  updateChannelManual: false,
  updateSource: 'auto',
  // 下面两个地址已不再用于请求（改走 UPDATE_NODE_BASES，界面也不显示），
  // 仅保留字段以兼容旧 KV 里的历史值，避免老配置读写出错。
  updateSelfBase: '',
  updateR2Base: '',
  autoDownloadUpdate: true,
  showUpdateDialog: true,
  showAnnouncements: true,
  backgroundMode: 'default',
  backgroundPath: '',
  platform: 'java',
  launcherLanguage: SYSTEM_LANGUAGE_VALUE,
  bedrockChannel: 'release',
  bedrockInstance: '',
  bedrockInstanceId: '',
  glassTransparency: 45,
  glassBlur: 12,
  cacheFolderMode: 'default',
  cacheFolderPath: '',
  maxParallel: 64,
  // 下载限速（MB/s）：0 = 不限制。带宽被占满导致系统卡顿的用户才需要调
  downloadSpeedLimit: 0,
  fileSource: 'auto',
  versionSource: 'auto',
  // 社区资源默认按当前实例预填筛选：多数人是「给这个实例装模组」，不是逛全站
  autoFilterDownload: true,
  iconPath: '',
  customInfo: '',
  launcherVisibility: 'keep',
  processPriority: 'normal',
  windowSize: 'default',
  windowWidth: 854,
  windowHeight: 480,
  quickPlay: 'none',
  // 缺省「自动」：账户卡照旧进账户页，不擅自改变点一下会发生什么
  loginMode: 'auto',
  presetName: '预设1',
  jvmArgs: [
    // 默认就带上的四条：都是「让崩溃日志能看懂 / 让老 Forge 能装」的常识项，
    // 内核按数组逐条拼进命令行，用户在上面继续加自己的参数即可。
    '-XX:-OmitStackTraceInFastThrow',
    '-Djdk.lang.Process.allowAmbiguousCommands=True',
    '-Dfml.ignoreInvalidMinecraftCertificates=True',
    '-Dfml.ignorePatchDiscrepancies=True',
  ].join('\n'),
  gameArgs: '',
  // 缺省走标准 G1GC：现代 JVM 的通用选择，不像 ZGC 那样挑版本
  gcMode: 'g1',
  // 两个垫片默认都启用（勾选的是「禁用」，所以缺省 false）
  disableJlw: false,
  disableLua: false,
  highPerfGpu: true,
  verifySslOnLogin: true,
  memoryOptimize: false,
}

/* ============================== 选项表 ============================== */

export const LAUNCHER_VISIBILITY_VALUES = [
  'keep',
  'close',
  'hide-close',
  'hide-reopen',
  'minimize',
] as const

export const LAUNCHER_VISIBILITY_OPTIONS: Array<{ value: LauncherVisibility; label: string }> = [
  { value: 'keep', label: '游戏启动后仍保持不变' },
  { value: 'close', label: '游戏启动后立即关闭' },
  { value: 'hide-close', label: '游戏启动后隐藏，游戏退出后自动关闭' },
  { value: 'hide-reopen', label: '游戏启动后隐藏，游戏退出后重新打开' },
  { value: 'minimize', label: '游戏启动后最小化' },
]

export const PROCESS_PRIORITY_VALUES = ['high', 'normal', 'low'] as const

/** 选项标签压在一行内读完（详细说明放在行说明里，不在下拉里堆长括号）。 */
export const PROCESS_PRIORITY_OPTIONS: Array<{ value: ProcessPriority; label: string }> = [
  { value: 'high', label: '高（游戏优先）' },
  { value: 'normal', label: '中（平衡）' },
  { value: 'low', label: '低（挂机优先）' },
]

export const WINDOW_SIZE_VALUES = ['default', 'fullscreen', 'launcher', 'custom'] as const

export const WINDOW_SIZE_OPTIONS: Array<{ value: GameWindowSize; label: string }> = [
  { value: 'default', label: '默认' },
  { value: 'fullscreen', label: '全屏' },
  { value: 'launcher', label: '与启动器尺寸一致' },
  { value: 'custom', label: '自定义尺寸' },
]

export const QUICK_PLAY_VALUES = ['none', 'multiplayer', 'singleplayer', 'realms'] as const

export const QUICK_PLAY_OPTIONS: Array<{ value: QuickPlay; label: string }> = [
  { value: 'none', label: '无' },
  { value: 'multiplayer', label: '多人联机' },
  { value: 'singleplayer', label: '单人游戏' },
  { value: 'realms', label: 'Realms' },
]

export const GC_MODE_VALUES = ['zgc', 'generational-zgc', 'g1', 'tuned-g1', 'none'] as const

export const UPDATE_CHANNEL_VALUES = ['auto', 'release', 'dev'] as const
export const UPDATE_SOURCE_VALUES = ['auto', 'self', 'r2', 'github'] as const
export const PLATFORM_VALUES = ['java', 'bedrock'] as const
export const BEDROCK_CHANNEL_VALUES = ['release', 'beta', 'preview'] as const
export const BACKGROUND_MODE_VALUES = ['default', 'custom'] as const

export const CACHE_FOLDER_VALUES = ['default', 'custom'] as const

export const GC_MODE_OPTIONS: Array<{ value: GcMode; label: string }> = [
  { value: 'zgc', label: '尽量使用 ZGC' },
  { value: 'generational-zgc', label: '尽量使用分代 ZGC' },
  { value: 'g1', label: '标准 G1GC' },
  { value: 'tuned-g1', label: '调优 G1GC' },
  { value: 'none', label: '不指定' },
]

/* ============================== 校验 / 夹取 ============================== */

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n))
}

/** 最大并行线程数合法区间：与内核窗口上限一致（1–256） */
export const PARALLEL_RANGE: readonly [number, number] = [1, 256]

/** 内核并发窗口的硬上限（超过这个值没有意义，配置直接夹到它）。 */
export const PARALLEL_KERNEL_CAP = 256

/**
 * 下载限速区间（MB/s）。
 *
 * 0 = 不限制。下限 0.1 MB/s 与上限 30 MB/s 参照 PCL 的档位：
 * 再低的话连版本清单都刷不出来，再高在千兆以下的家宽里等于没限。
 */
export const SPEED_LIMIT_RANGE: readonly [number, number] = [0, 30]
/** 限速步长（MB/s）：滑块按 0.1 递增，正好对上 PCL 的前段档位。 */
export const SPEED_LIMIT_STEP = 0.1
/** 不限速时对外显示的值。 */
export const SPEED_LIMIT_UNLIMITED = 0

/** 游戏窗口尺寸合法区间（与内核一致：宽 320–7680、高 240–4320）。 */
export const WINDOW_WIDTH_RANGE: readonly [number, number] = [320, 7680]
export const WINDOW_HEIGHT_RANGE: readonly [number, number] = [240, 4320]

/** 游戏窗口宽度夹取（非法值回落默认 854）。 */
export function clampWindowWidth(v: number): number {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) return 854
  return Math.round(clamp(n, WINDOW_WIDTH_RANGE[0], WINDOW_WIDTH_RANGE[1]))
}

/** 游戏窗口高度夹取（非法值回落默认 480）。 */
export function clampWindowHeight(v: number): number {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) return 480
  return Math.round(clamp(n, WINDOW_HEIGHT_RANGE[0], WINDOW_HEIGHT_RANGE[1]))
}

/** 线程数夹取到合法区间。 */
export function clampParallel(v: number): number {
  const n = Number(v)
  return Math.round(clamp(Number.isFinite(n) ? n : DEFAULT_EXTRAS.maxParallel, PARALLEL_RANGE[0], PARALLEL_RANGE[1]))
}

/** 限速夹取到合法区间（MB/s，0 = 不限制；按 0.1 取整）。 */
export function clampSpeedLimit(v: number): number {
  const n = Number(v)
  const value = Number.isFinite(n) ? n : DEFAULT_EXTRAS.downloadSpeedLimit
  return Math.round(clamp(value, SPEED_LIMIT_RANGE[0], SPEED_LIMIT_RANGE[1]) * 10) / 10
}

/** 分配内存夹取：512 MB – 系统总内存的一半（步进 256 MB）。 */
export function clampMemoryMb(v: number, totalMb: number): number {
  const n = Number(v)
  const ceiling = totalMb > 1024 ? Math.max(1024, Math.floor(totalMb / 2 / 256) * 256) : 4096
  const value = Number.isFinite(n) ? n : 2048
  return Math.round(clamp(value, 512, ceiling) / 256) * 256
}

/** 自动配置内存：系统总内存的一半（1024 MB – 8192 MB，步进 256 MB）。 */
export function autoMemoryMb(totalMb: number): number {
  if (!Number.isFinite(totalMb) || totalMb <= 0) return 2048
  return Math.round(clamp(totalMb / 2, 1024, 8192) / 256) * 256
}

/** 下载源合法性校验（含旧版 official-first / mirror-first 迁移）。 */
function readDownloadSource(value: unknown, fallback: DownloadSourcePref): DownloadSourcePref {
  if (value === 'mirror' || value === 'auto' || value === 'official') return value
  if (value === 'mirror-first') return 'mirror'
  if (value === 'official-first') return 'official'
  return fallback
}

/**
 * 从落盘设置里恢复界面层偏好：
 *   类型不符 / 非法值的字段一律回落默认值，避免脏数据进入界面。
 */
export function readExtras(raw: unknown): SettingsExtras {
  const out = { ...DEFAULT_EXTRAS }
  if (!raw || typeof raw !== 'object') return out
  const obj = raw as Record<string, unknown>

  if (typeof obj.windowTitle === 'string') out.windowTitle = obj.windowTitle
  if (typeof obj.preLaunchCommand === 'string') out.preLaunchCommand = obj.preLaunchCommand
  if (typeof obj.autoMemory === 'boolean') out.autoMemory = obj.autoMemory
  if (typeof obj.showUpdateDialog === 'boolean') out.showUpdateDialog = obj.showUpdateDialog
  if (typeof obj.showAnnouncements === 'boolean') out.showAnnouncements = obj.showAnnouncements
  if (typeof obj.maxParallel === 'number') out.maxParallel = clampParallel(obj.maxParallel)
  if (typeof obj.downloadSpeedLimit === 'number') out.downloadSpeedLimit = clampSpeedLimit(obj.downloadSpeedLimit)
  if (typeof obj.autoFilterDownload === 'boolean') out.autoFilterDownload = obj.autoFilterDownload
  // 兼容旧版单一下载源字段（official-first / mirror-first）
  out.fileSource = readDownloadSource(obj.fileSource ?? obj.downloadSource, out.fileSource)
  out.versionSource = readDownloadSource(obj.versionSource ?? obj.downloadSource, out.versionSource)

  const pick = <T extends string>(value: unknown, options: readonly T[], fallback: T): T =>
    typeof value === 'string' && (options as readonly string[]).includes(value) ? (value as T) : fallback

  out.updateChannel = pick(obj.updateChannel, UPDATE_CHANNEL_VALUES, out.updateChannel)
  // 没有手选标记的老配置一律当作「自动跟随」，曾经写死的 release 默认值不再压住自动跟随
  out.updateChannelManual = obj.updateChannelManual === true
  out.updateSource = pick(obj.updateSource, UPDATE_SOURCE_VALUES, out.updateSource)
  if (typeof obj.updateSelfBase === 'string') out.updateSelfBase = obj.updateSelfBase
  if (typeof obj.updateR2Base === 'string') out.updateR2Base = obj.updateR2Base
  if (typeof obj.autoDownloadUpdate === 'boolean') out.autoDownloadUpdate = obj.autoDownloadUpdate
  // 旧版有 内置 / 跟随主题色 / 纯色 三个背景来源，内核从未实现，统一并回「默认」
  out.platform = pick(obj.platform, PLATFORM_VALUES, out.platform)
  out.bedrockChannel = pick(obj.bedrockChannel, BEDROCK_CHANNEL_VALUES, out.bedrockChannel)
  if (typeof obj.bedrockInstance === 'string') out.bedrockInstance = obj.bedrockInstance
  if (typeof obj.bedrockInstanceId === 'string') out.bedrockInstanceId = obj.bedrockInstanceId
  out.launcherLanguage = normalizeLanguagePreference(obj.launcherLanguage)
  out.backgroundMode = obj.backgroundMode === 'custom' ? 'custom' : 'default'
  if (typeof obj.backgroundPath === 'string') out.backgroundPath = obj.backgroundPath
  if (typeof obj.glassTransparency === 'number') {
    out.glassTransparency = Math.min(100, Math.max(0, Math.round(obj.glassTransparency)))
  }
  if (typeof obj.glassBlur === 'number') {
    out.glassBlur = Math.min(24, Math.max(0, Math.round(obj.glassBlur)))
  }
  out.cacheFolderMode = pick(obj.cacheFolderMode, CACHE_FOLDER_VALUES, out.cacheFolderMode)
  if (typeof obj.cacheFolderPath === 'string') out.cacheFolderPath = obj.cacheFolderPath

  out.launcherVisibility = pick(obj.launcherVisibility, LAUNCHER_VISIBILITY_VALUES, out.launcherVisibility)
  out.processPriority = pick(obj.processPriority, PROCESS_PRIORITY_VALUES, out.processPriority)
  // 旧版有「最大化」一档，内核只能通过宽高 / 全屏表达窗口形态，该档并回默认
  out.windowSize = pick(obj.windowSize, WINDOW_SIZE_VALUES, out.windowSize)
  if (typeof obj.windowWidth === 'number') out.windowWidth = clampWindowWidth(obj.windowWidth)
  if (typeof obj.windowHeight === 'number') out.windowHeight = clampWindowHeight(obj.windowHeight)
  out.quickPlay = pick(obj.quickPlay, QUICK_PLAY_VALUES, out.quickPlay)
  out.loginMode = pick(obj.loginMode, LOGIN_MODE_PREF_VALUES, out.loginMode)
  if (typeof obj.iconPath === 'string') out.iconPath = obj.iconPath
  if (typeof obj.customInfo === 'string') out.customInfo = obj.customInfo
  if (typeof obj.presetName === 'string' && obj.presetName.trim()) out.presetName = obj.presetName
  // 旧版把参数提示成「空格分隔」，实际落盘是按行拆分，这里原样保留用户文本
  if (typeof obj.jvmArgs === 'string') out.jvmArgs = obj.jvmArgs
  if (typeof obj.gameArgs === 'string') out.gameArgs = obj.gameArgs
  out.gcMode = pick(obj.gcMode, GC_MODE_VALUES, out.gcMode)
  if (typeof obj.disableJlw === 'boolean') out.disableJlw = obj.disableJlw
  if (typeof obj.disableLua === 'boolean') out.disableLua = obj.disableLua
  if (typeof obj.highPerfGpu === 'boolean') out.highPerfGpu = obj.highPerfGpu
  if (typeof obj.verifySslOnLogin === 'boolean') out.verifySslOnLogin = obj.verifySslOnLogin
  if (typeof obj.memoryOptimize === 'boolean') out.memoryOptimize = obj.memoryOptimize
  return out
}

/**
 * 把界面层偏好伪装成 Settings 的部分补丁交给 store.saveSettings：
 * store 会把补丁合并进完整设置再整体落盘，多余键随 JSON 一起持久化，
 * 读取侧 readExtras 按类型回落（与旧版界面层字段合并落盘的策略一致）。
 */
export function extrasPatch(extras: SettingsExtras): Partial<Settings> {
  return { ...extras } as unknown as Partial<Settings>
}

/* ============================== 选项表（续） ============================== */

/** 下载源偏好选项（标签压在 200px 控件列内，一行读完不截断；具体策略写在行说明里） */
export const DOWNLOAD_SOURCE_OPTIONS: Array<{ value: DownloadSourcePref; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: 'mirror', label: '镜像优先' },
  { value: 'official', label: '官方优先' },
]

/** 主题模式选项（值与 store.theme 一致） */
export const THEME_OPTIONS: Array<{ value: 'system' | 'light' | 'dark'; label: string }> = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
]

/** 启动器更新通道选项 */
export const UPDATE_CHANNEL_OPTIONS: Array<{ value: UpdateChannel; label: string }> = [
  { value: 'auto', label: '跟随当前版本' },
  { value: 'release', label: '正式版' },
  { value: 'dev', label: '测试版' },
]

/** 登录方式分组：跟随当前账户 / 账户登录（正版·离线）/ 第三方外置认证 */
export type LoginModeGroup = 'follow' | 'account' | 'third'

/**
 * 全局登录方式选项。
 * 选了固定项之后，侧栏账户卡点击不再跳账户页，而是直接用这种方式（有账户就切过去，没有就弹对应的登录）。
 * `group` 决定它出现在切换弹窗的哪一段，`desc` 是该方式的行为说明（弹窗里直接给一行解释，不堆在设置页）。
 */
export const LOGIN_MODE_PREF_OPTIONS: Array<{
  value: LoginModePref
  label: string
  group: LoginModeGroup
  desc: string
}> = [
  {
    value: 'auto',
    label: '自动（跟随当前账户）',
    group: 'follow',
    desc: '点账户卡进账户管理，启动时用当前选中的那个账户',
  },
  {
    value: 'official',
    label: '正版登录',
    group: 'account',
    desc: '只用微软正版账户；没有正版账户时直接拉起微软登录',
  },
  {
    value: 'offline',
    label: '离线登录',
    group: 'account',
    desc: '只用离线账户；没有离线账户时直接新建一个',
  },
  {
    value: 'both',
    label: '正版或离线都可以',
    group: 'account',
    desc: '优先正版账户，没有正版账户就用离线账户',
  },
  {
    value: 'nide',
    label: '统一通行证',
    group: 'third',
    desc: '走第三方认证服务器登录，需先在账户管理里添加服务器',
  },
  {
    value: 'authlib',
    label: 'Authlib Injector / LittleSkin',
    group: 'third',
    desc: '同上，按填入的外置认证地址登录',
  },
]
const LOGIN_MODE_PREF_VALUES = LOGIN_MODE_PREF_OPTIONS.map((o) => o.value)

/** 启动器更新源选项 */export const UPDATE_SOURCE_OPTIONS: Array<{ value: UpdateSourcePref; label: string }> = [
  { value: 'auto', label: '自动（测速择优）' },
  { value: 'r2', label: 'Cloudflare 节点' },
  { value: 'self', label: '广州节点' },
  { value: 'github', label: 'GitHub 节点' },
]

/**
 * 官方更新节点的根地址（放 `launcher-update.json` 的地方）。
 * 只在代码里用，界面上只出现「广州节点 / Cloudflare 节点」这类名字，不暴露域名与端口。
 * 换节点只改这里，不要做成用户可填的输入框。
 */
export const UPDATE_NODE_BASES: Record<'self' | 'r2', string> = {
  // 阿里云广州那台机器。原 .cn 域名至今仍被接入商按 SNI 域名 RST（80/443/8443 都一样），
  // 换成已备案的 .net 域名后走标准 443，不再需要非标端口。
  self: 'https://updates.blocktavern.net',
  // Cloudflare 托管的常驻节点
  r2: 'https://cdn.blocktavern.cn',
}

/** 背景图片来源选项 */
export const BACKGROUND_MODE_OPTIONS: Array<{ value: BackgroundMode; label: string }> = [
  { value: 'default', label: '默认' },
  { value: 'custom', label: '自定义图片' },
]



/** 下载缓存目录来源选项 */
export const CACHE_FOLDER_OPTIONS: Array<{ value: CacheFolderMode; label: string }> = [
  { value: 'default', label: '默认（.aelux/cache）' },
  { value: 'custom', label: '自定义目录' },
]

/* ============================== Java 管理 ============================== */

/** 探测到的 Java 运行时（内核 `scan_java` 的结果）。 */
export interface JavaEntry {
  /** 主版本号（如 8 / 17 / 21） */
  major: number
  /** 可执行文件路径 */
  path: string
  /** 版本名（如 JDK 17.0.10 / JRE 1.8.0_411） */
  version?: string
  /** 供应商（如 Oracle / Eclipse Adoptium） */
  vendor?: string
  /** 架构（如 x86-64 / aarch64） */
  arch?: string
}
