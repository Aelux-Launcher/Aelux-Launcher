/**
 * 帮助条目库（「更多 → 帮助」列表与详情页共用）。
 *
 * 每篇文档的正文在 `./content/*.ts` 里，用类型化的内容块描述，
 * 详情页由 `components/HelpContent.vue` 统一渲染——所以一篇文档里可以有
 * 标题、步骤、要点、表格、提示框、代码、站内跳转与外链按钮，而不只是纯段落。
 */
import type { HelpEntry } from './types'
import { minecraftGuideBlocks } from './content/minecraft-guide'
import { buyAccountBlocks } from './content/buy-account'
import { chooseJavaBlocks } from './content/choose-java'
import { multiLaunchBlocks } from './content/multi-launch'

export type { HelpEntry, HelpBlock, HelpActionKey, HelpNoteTone } from './types'

/** 帮助条目库（列表页按 group 分组，保持数组顺序）。 */
export const HELP_ENTRIES: HelpEntry[] = [
  {
    id: 'minecraft-guide',
    group: '指南',
    title: 'Minecraft 教程',
    icon: 'grass-block',
    summary: '从下载版本到启动、加模组、排查启动失败的一条完整路径。',
    blocks: minecraftGuideBlocks,
  },
  {
    id: 'buy-account',
    group: '指南',
    title: '购买正版账号',
    icon: 'command-block',
    summary: 'Aelux 不卖号：官方购买渠道与购买后的登录步骤。',
    blocks: buyAccountBlocks,
  },
  {
    id: 'choose-java',
    group: '指南',
    title: '手动选择 Java',
    icon: 'hay-block',
    summary: '什么时候需要手动指定 Java，以及版本与 Java 的对应关系。',
    blocks: chooseJavaBlocks,
  },
  {
    id: 'multi-launch',
    group: '进阶',
    title: '多开与结束游戏',
    icon: 'redstone-block',
    summary: '同一实例并行启动多个进程，以及结束按钮作用于哪个实例。',
    blocks: multiLaunchBlocks,
  },
]

/** 查找帮助条目。 */
export function findHelpEntry(id: string): HelpEntry | undefined {
  return HELP_ENTRIES.find((e) => e.id === id)
}
