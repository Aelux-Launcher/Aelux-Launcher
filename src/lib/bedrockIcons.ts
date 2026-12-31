/**
 * 基岩版通道图标：把对应图标放进 `src/assets/bedrock/` 即可自动生效。
 *   release.png  正式版（原版草方块平面图）
 *   beta.png     Beta 版（草方块 + B）
 *   preview.png  预览版（草方块 + P）
 *
 * 与 Java 版通道图标同一套「方块」视觉语言，区别只在于基岩用平面正视图，
 * 不用 Java 那种立体等轴方块。缺素材时回退正式版图标。
 */
const modules = import.meta.glob('../assets/bedrock/*.png', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>

const ICONS: Record<string, string> = {}
for (const path in modules) {
  const name = path.split('/').pop()
  if (name) ICONS[name.replace(/\.png$/, '')] = modules[path]
}

/** 通道 key → 图标地址（未放图标返回 null）。 */
export function bedrockChannelIcon(channel: string): string | null {
  return ICONS[channel] ?? ICONS.release ?? null
}

/** 列表行图标：认不出的通道一律显示正式版图标。 */
export function bedrockRowIcon(channel: string): string {
  return bedrockChannelIcon(channel) ?? ''
}
