/**
 * 实例外观偏好（版本设置 → 版本概览 → 个性化）：
 *   图标 / 分类 / 收藏 / 版本描述 —— 按实例 id 持久化在本地 KV，
 *   由 store 统一持有响应式 Map，页面切换与实例改名后都能立即看到效果。
 */
import { call, kvGet } from './bridge'

import cobbleIcon from '../assets/blocks/cobble-block.png'
import grassIcon from '../assets/blocks/grass-block.png'
import grassPathIcon from '../assets/blocks/grass-path.png'
import goldIcon from '../assets/blocks/gold-block.png'
import redstoneIcon from '../assets/blocks/redstone-block.png'
import lampOnIcon from '../assets/blocks/redstone-lamp-on.png'
import lampOffIcon from '../assets/blocks/redstone-lamp-off.png'
import commandIcon from '../assets/blocks/command-block.png'
import eggIcon from '../assets/blocks/egg.png'

/* ------------------------------ 外观偏好 ------------------------------ */

/** 外观偏好（单个实例，走本地 KV，键为实例 id）。 */
export interface InstanceUi {
  /** 图标：auto（跟随加载器）/ cobble / grass / grass-path / gold / redstone / lamp-on / lamp-off / command / egg */
  icon?: string
  /** 分类：auto / optimize / survival / fun / horror / server */
  category?: string
  /** 是否加入收藏夹 */
  favorite?: boolean
  /** 历史字段：旧版「修改版本名」误存为别名；现在改名走内核真实重命名，这里不再使用 */
  alias?: string
  /** 版本描述（空 = 使用自动生成的版本摘要） */
  description?: string
  /** 「修改」页提交的加载器版本（下载完成后生效） */
  loaderVersion?: string
}

/** 外观偏好的缺省值。 */
export const DEFAULT_INSTANCE_UI: InstanceUi = {
  icon: 'auto',
  category: 'auto',
  favorite: false,
  description: '',
}

/** KV 存储键：实例 id → 外观偏好。 */
export const INSTANCE_UI_KEY = 'aelux.instance.ui'

/** 读取全部实例的外观偏好。 */
export async function loadInstanceUiMap(): Promise<Record<string, InstanceUi>> {
  try {
    const raw = await kvGet(INSTANCE_UI_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const out: Record<string, InstanceUi> = {}
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value && typeof value === 'object') out[id] = value as InstanceUi
    }
    return out
  } catch {
    return {}
  }
}

/** 整表写回（store 持有响应式 Map 时用）。 */
export async function saveInstanceUiMap(map: Record<string, InstanceUi>): Promise<boolean> {
  try {
    await call('kv_set', { key: INSTANCE_UI_KEY, value: JSON.stringify(map) })
    return true
  } catch {
    return false
  }
}

/** 写入单个实例的外观偏好（读改写，避免覆盖其它实例）。 */
export async function saveInstanceUi(id: string, patch: InstanceUi): Promise<InstanceUi> {
  const map = await loadInstanceUiMap()
  const next = { ...(map[id] ?? {}), ...patch }
  map[id] = next
  await saveInstanceUiMap(map)
  return next
}

/* ------------------------------ 图标 ------------------------------ */

/** 内置方块图标（与 PCL 同款方块贴图素材）。 */
const BLOCK_ICONS: Record<string, string> = {
  cobble: cobbleIcon,
  grass: grassIcon,
  'grass-path': grassPathIcon,
  gold: goldIcon,
  redstone: redstoneIcon,
  'lamp-on': lampOnIcon,
  'lamp-off': lampOffIcon,
  command: commandIcon,
  egg: eggIcon,
}

/** 图标选项（「自动」= 跟随加载器图标）。 */
export const INSTANCE_ICON_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: 'cobble', label: '圆石' },
  { value: 'grass', label: '草方块' },
  { value: 'grass-path', label: '土径' },
  { value: 'gold', label: '金块' },
  { value: 'redstone', label: '红石块' },
  { value: 'lamp-on', label: '红石灯（开）' },
  { value: 'lamp-off', label: '红石灯（关）' },
  { value: 'command', label: '命令方块' },
  { value: 'egg', label: '鸡蛋' },
]

/** 旧版选项值 → 现行值（`stone` 对应圆石）。 */
const LEGACY_ICON_ALIAS: Record<string, string> = {
  stone: 'cobble',
}

/** 规范化图标取值：未知 / 旧值回落到 auto。 */
export function normalizeInstanceIcon(icon?: string): string {
  const key = (icon ?? '').trim()
  if (!key || key === 'auto') return 'auto'
  const mapped = LEGACY_ICON_ALIAS[key] ?? key
  return mapped in BLOCK_ICONS ? mapped : 'auto'
}

/** 自定义方块图标地址；auto / 未知返回 null（由调用方回落到加载器图标）。 */
export function instanceBlockIconUrl(icon?: string): string | null {
  const key = normalizeInstanceIcon(icon)
  return BLOCK_ICONS[key] ?? null
}

/* ------------------------------ 分类 ------------------------------ */

/** 分类选项（自动 = 不显示人工分类标签）。 */
export const INSTANCE_CATEGORY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: 'optimize', label: '优化' },
  { value: 'survival', label: '生存' },
  { value: 'fun', label: '娱乐' },
  { value: 'horror', label: '恐怖' },
  { value: 'server', label: '服务器' },
]

/** 分类中文名；auto / 未知返回空串（界面不显示标签）。 */
export function instanceCategoryLabel(category?: string): string {
  const key = (category ?? '').trim()
  if (!key || key === 'auto') return ''
  return INSTANCE_CATEGORY_OPTIONS.find((o) => o.value === key)?.label ?? ''
}
