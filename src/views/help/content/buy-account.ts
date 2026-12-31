import type { HelpBlock } from '../types'

/** 购买正版账号：不卖号，只讲在哪里买、买完怎么登录。 */
export const buyAccountBlocks: HelpBlock[] = [
  {
    kind: 'note',
    tone: 'info',
    title: '启动器不售卖账号',
    text: 'Aelux Launcher 不提供任何账号售卖、租借或代充服务。账号请通过官方渠道购买，任何“代购”“共享号”都有被回收的风险。',
  },
  {
    kind: 'text',
    text: 'Minecraft: Java & Bedrock Edition 在 Minecraft 官网与 Microsoft Store 都能买到，两边是同一份授权，买完用 Microsoft 账号登录即可。',
  },
  { kind: 'heading', text: '购买与登录' },
  {
    kind: 'steps',
    items: [
      '在 Minecraft 官网或 Microsoft Store 购买 Minecraft: Java & Bedrock Edition。',
      '回到启动器，进入「账户」页，点「微软账号登录」。',
      '确认弹窗后会在浏览器里打开 Microsoft 授权页，登录并允许访问。',
      '授权完成后回到启动器，头像与用户名会自动刷新。',
    ],
  },
  {
    kind: 'note',
    tone: 'tip',
    text: '头像或皮肤没有立刻更新时，稍等几秒或重新进入「账户」页即可，不需要重新授权。',
  },
  { kind: 'action', label: '前往账户页', target: 'accounts', icon: 'user' },
  { kind: 'divider' },
  {
    kind: 'link',
    label: 'Minecraft 官网',
    url: 'https://www.minecraft.net/zh-hans/store/minecraft-java-bedrock-edition-pc',
  },
]
