import type { HelpBlock } from '../types'

/** 从零开始：下载一个版本 → 启动 → 装模组 → 出问题看日志。 */
export const minecraftGuideBlocks: HelpBlock[] = [
  {
    kind: 'text',
    text: '这篇把「第一次用 Aelux Launcher 玩上游戏」走一遍：下载版本、启动游戏、加模组、出问题查看日志。已经能启动的可以只看加模组那段。',
  },
  { kind: 'heading', text: '一、下载游戏版本' },
  {
    kind: 'steps',
    items: [
      '进入「下载 → 原版」，展开正式版或快照版分组。',
      '点开需要的版本（例如 1.21.4），右侧可以选择加载器：原版、Fabric、Forge、NeoForge、Quilt、OptiFine（同一版本只能选一种加载器）。',
      '点底部「开始下载」，任务会出现在「更多 → 日志」旁的下载任务里，可以随时暂停或取消。',
    ],
  },
  {
    kind: 'note',
    tone: 'tip',
    text: '下载源与并发线程可以在「设置 → 下载」里调整；国内网络建议保留默认镜像源，下载慢时再切换并发。',
  },
  { kind: 'action', label: '前往下载页', target: 'download', icon: 'download' },
  { kind: 'heading', text: '二、启动游戏' },
  {
    kind: 'steps',
    items: [
      '回到首页，用底部「实例选择」切到刚下载的实例。',
      '点「启动游戏」。首次启动会自动准备 Java 运行时与缺失的依赖库，进度面板会显示当前步骤。',
      '看到游戏窗口出现即启动完成；面板约两秒后自动收起。',
    ],
  },
  {
    kind: 'note',
    tone: 'info',
    title: '同一实例可以多开',
    text: '启动后主按钮仍然是「启动游戏」，再点一次会再拉起一个游戏进程；结束入口在页面最下方的「结束游戏」，一次结束该实例的全部进程。',
  },
  { kind: 'heading', text: '三、加模组 / 资源包 / 光影' },
  {
    kind: 'text',
    text: '模组要装在具体实例里，不同实例互不影响。模组需要与版本和加载器匹配：Fabric 模组装 Fabric 实例，Forge 模组装 Forge 实例。',
  },
  {
    kind: 'list',
    items: [
      '「版本设置 → 模组管理」查看已安装模组、启用 / 禁用、删除或检查更新。',
      '「版本设置 → 资源包管理」「光影包」同理，装错位置游戏里是看不到的。',
      '从「下载 → 模组」直接安装时，会自动装进当前选中的实例。',
    ],
  },
  {
    kind: 'action',
    label: '打开当前实例的设置',
    target: 'instance-setup',
    icon: 'settings',
  },
  { kind: 'heading', text: '四、启动失败怎么办' },
  {
    kind: 'text',
    text: '启动失败会弹窗给出原因，错误码非 0 退出时还会附上崩溃报告。完整的启动过程记录在实例日志里，日志会写明卡在哪一步、缺哪个文件。',
  },
  {
    kind: 'kv',
    items: [
      { k: '日志位置', v: '「更多 → 日志」，按实例分组' },
      { k: '崩溃报告', v: '游戏目录 crash-reports 下的 txt' },
      { k: '版本不兼容', v: '检查 Java 版本与加载器是否匹配' },
    ],
  },
  { kind: 'action', label: '查看日志', target: 'logs', icon: 'folder' },
  {
    kind: 'details',
    summary: '常见启动失败速查',
    blocks: [
      {
        kind: 'kv',
        items: [
          { k: '一闪而过', v: 'Java 版本与游戏版本不匹配，先看日志里的 UnsupportedClassVersionError' },
          { k: '缺少依赖库', v: '「版本设置 → 自动安装」点 Minecraft 那一行的重装，或直接重启游戏让它自动补齐' },
          { k: '模组冲突', v: '按日志里的 mod id 逐个禁用排查' },
          { k: '内存不足', v: '把分配内存调低，或关闭其他占内存的程序' },
        ],
      },
    ],
  },
]
