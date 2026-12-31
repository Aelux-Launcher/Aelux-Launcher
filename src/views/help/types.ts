/**
 * 帮助文档的类型定义（借鉴 PCL 的机制：每篇文档是独立内容文件，正文由「组件块」组成，
 * 详情页统一按块渲染，所以正文里能放标题、步骤、列表、表格、提示框、代码、站内跳转、外链按钮）。
 */
import type { IconName } from '../../components/icons'

/** 站内跳转目标（详情页把这些键翻译成 store 的导航调用）。 */
export type HelpActionKey =
  | 'accounts'
  | 'download'
  | 'select'
  | 'logs'
  | 'settings-java'
  | 'settings-general'
  | 'settings-download'
  | 'settings-global'
  | 'instance-setup'

/** 提示框语气。 */
export type HelpNoteTone = 'info' | 'tip' | 'warn'

/** 正文组件块。 */
export type HelpBlock =
  /** 段落 */
  | { kind: 'text'; text: string }
  /** 小标题 */
  | { kind: 'heading'; text: string }
  /** 有序步骤 */
  | { kind: 'steps'; items: string[] }
  /** 无序要点 */
  | { kind: 'list'; items: string[] }
  /** 提示框 */
  | { kind: 'note'; tone?: HelpNoteTone; title?: string; text: string }
  /** 字段说明（键值条目） */
  | { kind: 'kv'; items: Array<{ k: string; v: string }> }
  /** 表格 */
  | { kind: 'table'; head: string[]; rows: string[][] }
  /** 折叠区块（内部可再放任意块） */
  | { kind: 'details'; summary: string; open?: boolean; blocks: HelpBlock[] }
  /** 代码块 / 命令行 */
  | { kind: 'code'; text: string }
  /** 分隔线 */
  | { kind: 'divider' }
  /** 站内跳转按钮 */
  | { kind: 'action'; label: string; target: HelpActionKey; icon?: IconName }
  /** 外链按钮 */
  | { kind: 'link'; label: string; url: string }

/** 帮助条目。 */
export interface HelpEntry {
  /** 条目标识（也是路由参数） */
  id: string
  /** 所属分组 */
  group: string
  /** 条目标题 */
  title: string
  /** 条目图标 */
  icon: IconName
  /** 一句话摘要（列表页与副页面顶部） */
  summary: string
  /** 正文块 */
  blocks: HelpBlock[]
}
