import type { HelpBlock } from '../types'

/** 手动选择 Java：什么时候要手动、怎么选、版本对应关系。 */
export const chooseJavaBlocks: HelpBlock[] = [
  {
    kind: 'text',
    text: '启动器默认优先使用自动下载的 Java 运行时，绝大多数情况不需要手动设置。只有在你已经有自己的 Java、或自动选择的版本不对时，才需要手动指定。',
  },
  { kind: 'heading', text: '全局设置与单实例设置的区别' },
  {
    kind: 'list',
    items: [
      '「设置 → Java管理」：对全部实例生效，适合固定使用某一个 Java。',
      '「版本设置 → 游戏设置」：只对当前实例生效，适合个别老版本需要单独 Java。',
    ],
  },
  { kind: 'heading', text: '设置步骤' },
  {
    kind: 'steps',
    items: [
      '进入「设置 → Java管理」，启动器会先列出已经找到的 Java 运行时。',
      '想指定别的 Java 时，把「Java 选择」从「自动选择」改成「手动指定」，填写 java.exe 的完整路径。',
      '如果只改某个实例：打开「版本设置 → 游戏设置」，把 Java 模式改成「手动指定」或「使用 Java 目录」。',
    ],
  },
  {
    kind: 'note',
    tone: 'warn',
    text: '内存上限与 Java 版本要匹配：新版游戏用 Java 21，老版本用 Java 17 或 Java 8。选错版本通常表现为一闪而过、日志里报 UnsupportedClassVersionError。',
  },
  { kind: 'heading', text: '版本对应关系' },
  {
    kind: 'table',
    head: ['游戏版本', '建议 Java'],
    rows: [
      ['1.20.5 及以上', 'Java 21'],
      ['1.17 – 1.20.4', 'Java 17'],
      ['1.16.5 及更早', 'Java 8'],
    ],
  },
  {
    kind: 'action',
    label: '打开 Java 管理',
    target: 'settings-java',
    icon: 'coffee',
  },
]
