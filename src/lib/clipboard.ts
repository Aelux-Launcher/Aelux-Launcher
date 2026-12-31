/**
 * 复制文本到剪贴板。
 *
 * 打包后的启动器页面跑在 `http://tauri.localhost`，不属于安全上下文，
 * `navigator.clipboard` 可能直接不存在 —— 单靠它会静默失败。这里优先用
 * 异步剪贴板，不可用或抛错时回退到隐藏 textarea + execCommand('copy')。
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      /* 权限被拒或非安全上下文：继续走回退 */
    }
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.top = '-1000px'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  area.setSelectionRange(0, text.length)
  let ok: boolean
  try {
    ok = document.execCommand('copy')
  } finally {
    area.remove()
  }
  if (!ok) throw new Error('剪贴板不可用')
}
