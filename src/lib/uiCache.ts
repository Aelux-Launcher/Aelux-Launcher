/**
 * 界面用的「上次已知状态」缓存（localStorage）。
 *
 * 用途：联机组件这类纯本地状态，每次进页面都要等一次 IPC 才有结果，首帧只能先
 * 显示「未下载」，然后才跳成「已就位」——用户看到的就是状态一行行冒出来。
 * 这里把上次的结果留一份，首帧直接照缓存渲染，真结果回来再覆盖。
 *
 * 只存界面展示用的字段，不进 KV、不进数据目录；缓存丢了最多退化成「先空后填」，
 * 不会影响任何真实数据。
 */

const PREFIX = 'aelux.ui.'

export function readUiCache<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(PREFIX + key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

export function writeUiCache(key: string, value: unknown): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value))
  } catch {
    /* 配额满或被禁用时放弃缓存，不影响功能 */
  }
}

export function clearUiCache(key: string): void {
  try {
    localStorage.removeItem(PREFIX + key)
  } catch {
    /* 同上 */
  }
}
