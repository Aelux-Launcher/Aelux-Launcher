/**
 * 启动器界面语言配置。
 *
 * 语言资源按 `<code>.ts` 命名放在 src/locales（如 zh-CN.ts / en-US.ts），
 * 新增语言只需补齐语言文件并把 code 加入 SUPPORTED_LOCALES，
 * 未支持的偏好值一律回退到 zh-CN，缺 key 时按「当前语言 → zh-CN → 键名」三级回退，
 * 界面不会出现空白或写坏的文案。
 */
import { ref } from 'vue'
import zhCN from '../locales/zh-CN'
import enUS from '../locales/en-US'

/** 语言包（新增语言按同结构补文件即可）。 */
export type Messages = Record<string, unknown>

/** 当前已提供语言包的语言。 */
export const SUPPORTED_LOCALES: readonly string[] = ['zh-CN', 'en-US']

/** 默认语言（系统语言无法匹配时使用）。 */
export const DEFAULT_LOCALE = 'zh-CN'

/** 「跟随系统」的偏好值。 */
export const SYSTEM_LANGUAGE_VALUE = 'system'

/** 支持的语言清单（code 即语言文件名）。 */
export const LOCALES: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'zh-CN', label: '简体中文' },
  { code: 'en-US', label: 'English' },
  { code: 'zh-TW', label: '繁體中文（台灣）' },
  { code: 'zh-HK', label: '繁體中文（香港）' },
  { code: 'ja-JP', label: '日本語' },
  { code: 'ko-KR', label: '한국어' },
  { code: 'th-TH', label: 'ไทย' },
  { code: 'vi-VN', label: 'Tiếng Việt' },
  { code: 'id-ID', label: 'Bahasa Indonesia' },
  { code: 'de-DE', label: 'Deutsch' },
  { code: 'fr-FR', label: 'Français' },
  { code: 'es-ES', label: 'Español (España)' },
  { code: 'es-MX', label: 'Español (México)' },
  { code: 'pt-BR', label: 'Português (Brasil)' },
  { code: 'ru-RU', label: 'Русский' },
  { code: 'tr-TR', label: 'Türkçe' },
  { code: 'ar-SA', label: 'العربية' },
]

/**
 * 语言下拉选项：「跟随系统」+ 已提供语言包的语言。
 * 没有语言包的语言不进列表——列表里出现一个选了也不生效的项，比不给更糟。
 */
export const LAUNCHER_LANGUAGE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: SYSTEM_LANGUAGE_VALUE, label: '跟随系统' },
  ...LOCALES.filter((l) => SUPPORTED_LOCALES.includes(l.code)).map((l) => ({
    value: l.code,
    label: l.label,
  })),
]

/** 语言包表：键为语言 code。 */
const CATALOGS: Record<string, Messages> = {
  'zh-CN': zhCN,
  'en-US': enUS,
}

/** 当前生效语言（响应式：界面文案随它重算）。 */
const activeLocale = ref<string>(DEFAULT_LOCALE)

/** 当前生效语言（只读给界面用）。 */
export const currentLocale = activeLocale

/** 是否已提供该语言的语言包。 */
export function isLocaleSupported(code: string): boolean {
  return SUPPORTED_LOCALES.includes(code)
}

/** 语言偏好是否合法（system 或已支持的语言）。 */
export function isLanguagePreference(value: string): boolean {
  return value === SYSTEM_LANGUAGE_VALUE || isLocaleSupported(value)
}

/** 把语言偏好规整成合法值：非法值一律按「跟随系统」处理。 */
export function normalizeLanguagePreference(value: unknown): string {
  return typeof value === 'string' && isLanguagePreference(value) ? value : SYSTEM_LANGUAGE_VALUE
}

/**
 * 读取系统首选语言并匹配到受支持的语言：
 * 先精确匹配，再按主语言前缀匹配（如 zh-TW → zh-CN、en-GB → en-US），都不中则用默认语言。
 */
export function detectSystemLocale(): string {
  if (typeof navigator === 'undefined') return DEFAULT_LOCALE
  const candidates = [...(navigator.languages ?? []), navigator.language]
  for (const tag of candidates) {
    if (!tag) continue
    if (isLocaleSupported(tag)) return tag
    const primary = tag.toLowerCase().split('-')[0]
    const hit = SUPPORTED_LOCALES.find((c) => c.toLowerCase().split('-')[0] === primary)
    if (hit) return hit
  }
  return DEFAULT_LOCALE
}

/** 把语言偏好（system 或具体 code）解析为实际生效的语言。 */
export function resolveLocale(preference: string): string {
  if (preference === SYSTEM_LANGUAGE_VALUE) return detectSystemLocale()
  return isLocaleSupported(preference) ? preference : DEFAULT_LOCALE
}

/** 应用语言：同步 <html lang>，供字体与排版规则使用。 */
export function applyLocale(code: string) {
  if (typeof document !== 'undefined') document.documentElement.lang = code
}

/** 设置当前生效语言（会同步 <html lang>）。 */
export function setActiveLocale(code: string) {
  const next = isLocaleSupported(code) ? code : DEFAULT_LOCALE
  activeLocale.value = next
  applyLocale(next)
}

/** 取语言包（缺失时回退 zh-CN）。 */
export function getMessages(code: string): Messages {
  return CATALOGS[code] ?? zhCN
}

/** 按「a.b.c」取嵌套值，取不到返回 undefined。 */
function readPath(messages: Messages, path: string): unknown {
  const parts = path.split('.')
  let cur: unknown = messages
  for (const part of parts) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[part]
  }
  return cur
}

/**
 * 取一条界面文案。
 *
 * - `t('settings.launcherLanguage')`：按当前语言取，缺 key 回退 zh-CN，再缺回退键名本身；
 * - `t('download.count', { n: 3 })`：`{n}` 这类占位符会被替换；
 * - 第二个参数直接给字符串时视为兜底文案（`t('x.y', '自定义')`）。
 */
export function t(path: string, params?: Record<string, string | number> | string): string {
  const fallbackText = typeof params === 'string' ? params : ''
  const hit = readPath(getMessages(activeLocale.value), path)
  const raw = typeof hit === 'string' ? hit : readPath(zhCN as Messages, path)
  let text = typeof raw === 'string' ? raw : fallbackText || path
  if (params && typeof params === 'object') {
    for (const [k, v] of Object.entries(params)) text = text.split(`{${k}}`).join(String(v))
  }
  return text
}
