/**
 * 陶瓦联机（Terracotta）的界面层封装。
 *
 * 陶瓦是官方独立程序（AGPL-3.0，作者 burningtnt），内置 EasyTier 与 Minecraft
 * 大厅扫描。启动器只负责：下载组件、拉起进程、通过它的本机 HTTP 接口开房/加入
 * 并读状态机。组件与进程托管都在 Rust 侧（`terracotta_*`），这里只管界面。
 *
 * 状态机（`/state.state`）：waiting → host-scanning → host-starting → host-ok，
 * 加入侧 guest-connecting → guest-starting → guest-ok，异常落 exception。
 */
import { computed, ref } from 'vue'
import { call } from '../../lib/bridge'
import { readUiCache, writeUiCache } from '../../lib/uiCache'

/** 与 Rust `TcStatus` 对齐。 */
export interface TcStatus {
  installed: boolean
  dir: string
  exePath: string
  version: string
  hint: string
}

/** 与 Rust `TcRuntime` 对齐。 */
export interface TcRuntime {
  installed: boolean
  running: boolean
  port: number
  version: string
  easytierVersion: string
  hint: string
  error: string
}

/** 状态机里的成员。 */
export interface TcProfile {
  machine_id?: string
  name?: string
  vendor?: string
  kind?: string
}

/** `/state` 的返回（只声明界面用到的字段）。 */
export interface TcState {
  index?: number
  state?: string
  room?: string | null
  url?: string | null
  difficulty?: string | null
  profiles?: TcProfile[]
  exception?: { type?: number; message?: string } | null
}

/** 上次就位状态（localStorage），让进页面第一帧就能显示「已就位 vX」。 */
const STATUS_CACHE = 'terracotta-status'

const status = ref<TcStatus | null>(readUiCache<TcStatus>(STATUS_CACHE))
const runtime = ref<TcRuntime | null>(null)
const state = ref<TcState | null>(null)
const busy = ref(false)
const installing = ref(false)
const statusError = ref('')
const logText = ref('')
let loaded = false
let timer: number | null = null
/** 只认 index 增大的响应，避免乱序响应把状态回退。 */
let lastIndex = -1

/** Tauri 的 invoke 错误自带 `Error: ` 前缀，界面上不需要。 */
function errText(e: unknown): string {
  return String(e).replace(/^Error:\s*/i, '')
}

export const tcActive = computed(() => Boolean(runtime.value?.running))
/** 房间是否已就绪（房主侧 host-ok / 加入侧 guest-ok）。 */
export const tcReady = computed(
  () => state.value?.state === 'host-ok' || state.value?.state === 'guest-ok',
)

/** 状态机文案：一句中文 + 是否在等待。 */
export const TC_STATE_TEXT: Record<string, string> = {
  waiting: '待机中，可以开房或加入',
  'host-scanning': '正在开房：扫描局域网大厅',
  'host-starting': '房主客户端启动中',
  'host-ok': '房间已就绪',
  'guest-connecting': '正在连接房主',
  'guest-starting': '加入方客户端启动中',
  'guest-ok': '已进入房间',
  exception: '出错了',
}

/** 异常类型（陶瓦 `exception.type` 0–5）。 */
export const TC_EXCEPTION_TEXT: Record<number, string> = {
  0: '连不上房主：邀请码不对，或房主还没开好房',
  1: '连接中断',
  2: '加入方的 EasyTier 崩了',
  3: '房主的 EasyTier 崩了',
  4: '房主的 Minecraft 服务器失联',
  5: '陶瓦脚手架协议出错',
}

export async function loadTerracotta(): Promise<void> {
  if (!loaded) loaded = true
  await Promise.all([refreshTcStatus(), refreshTc()])
}

export async function refreshTcStatus(): Promise<TcStatus | null> {
  try {
    status.value = await call<TcStatus>('terracotta_status')
    statusError.value = ''
    if (status.value) writeUiCache(STATUS_CACHE, status.value)
  } catch (e) {
    statusError.value = errText(e)
    status.value = null
  }
  return status.value
}

export async function installTerracotta(): Promise<TcStatus | null> {
  if (installing.value) return status.value
  installing.value = true
  try {
    status.value = await call<TcStatus>('terracotta_install')
    statusError.value = ''
    if (status.value) writeUiCache(STATUS_CACHE, status.value)
  } catch (e) {
    statusError.value = errText(e)
  } finally {
    installing.value = false
  }
  return status.value
}

export async function refreshTc(): Promise<TcRuntime | null> {
  try {
    // 只更新运行态，不覆盖用户操作留下的错误提示（轮询也会走这里）。
    runtime.value = await call<TcRuntime>('terracotta_runtime')
  } catch (e) {
    statusError.value = errText(e)
    runtime.value = null
  }
  return runtime.value
}

export async function startTerracotta(): Promise<TcRuntime | null> {
  if (busy.value) return runtime.value
  busy.value = true
  try {
    runtime.value = await call<TcRuntime>('terracotta_start')
    if (!runtime.value?.running && runtime.value?.error) {
      try {
        logText.value = await call<string>('terracotta_log', { lines: 40 })
      } catch {
        logText.value = ''
      }
    }
  } catch (e) {
    statusError.value = errText(e)
  } finally {
    busy.value = false
  }
  return runtime.value
}

export async function stopTerracotta(): Promise<TcRuntime | null> {
  if (busy.value) return runtime.value
  busy.value = true
  try {
    runtime.value = await call<TcRuntime>('terracotta_stop')
    state.value = null
    lastIndex = -1
    statusError.value = ''
  } catch (e) {
    statusError.value = errText(e)
  } finally {
    busy.value = false
  }
  return runtime.value
}

/** 读一次 `/state`；index 未增大就当没变化。 */
export async function pullTcState(): Promise<TcState | null> {
  try {
    const raw = await call<string>('terracotta_state')
    const next = JSON.parse(raw) as TcState
    const index = Number(next.index ?? 0)
    if (index < lastIndex) return state.value
    lastIndex = index
    state.value = next
    return next
  } catch (e) {
    // 进程退出后 /state 连不上，属于正常收尾，不当成错误弹给用户。
    const msg = errText(e)
    if (!runtime.value?.running || /sending request|没响应|没有响应/i.test(msg)) {
      state.value = null
      lastIndex = -1
      void refreshTc()
      return null
    }
    statusError.value = msg
    return null
  }
}

/** 开房：`room` 留空由陶瓦生成邀请码。 */
export async function hostTerracotta(
  room?: string,
  player?: string,
  nodes: string[] = [],
): Promise<TcState | null> {
  busy.value = true
  try {
    const raw = await call<string>('terracotta_host', {
      room: room || null,
      player: player || null,
      nodes,
    })
    const next = JSON.parse(raw) as TcState
    state.value = next
    lastIndex = Number(next.index ?? 0)
    statusError.value = ''
    return next
  } catch (e) {
    statusError.value = errText(e)
    return null
  } finally {
    busy.value = false
  }
}

/** 加入房间。 */
export async function guestTerracotta(
  room: string,
  player?: string,
  nodes: string[] = [],
): Promise<TcState | null> {
  busy.value = true
  try {
    const raw = await call<string>('terracotta_guest', {
      room,
      player: player || null,
      nodes,
    })
    const next = JSON.parse(raw) as TcState
    state.value = next
    lastIndex = Number(next.index ?? 0)
    statusError.value = ''
    return next
  } catch (e) {
    statusError.value = errText(e)
    return null
  } finally {
    busy.value = false
  }
}

/** 回到待机。 */
export async function idleTerracotta(): Promise<TcState | null> {
  busy.value = true
  try {
    const raw = await call<string>('terracotta_idle')
    const next = JSON.parse(raw) as TcState
    state.value = next
    lastIndex = Number(next.index ?? 0)
    statusError.value = ''
    return next
  } catch (e) {
    statusError.value = errText(e)
    return null
  } finally {
    busy.value = false
  }
}

export async function loadTcLog(lines = 80): Promise<string> {
  try {
    logText.value = await call<string>('terracotta_log', { lines })
  } catch (e) {
    statusError.value = errText(e)
  }
  return logText.value
}

export async function openTcDir(): Promise<void> {
  try {
    await call('terracotta_open_dir')
  } catch (e) {
    statusError.value = errText(e)
  }
}

/** 房间页挂载时开始轮询。陶瓦文档建议 500ms，但那是给「必须秒级」的客户端看的；
 *  这里只是刷新状态行/成员列表，1s 足够，IPC 少一半，界面感知没有差别。
 *  只在陶瓦真的在跑时才真正发请求，空闲时定时器空转（一次比较，零 IPC）。 */
export function startTcPoll() {
  if (timer !== null) return
  timer = window.setInterval(() => {
    if (!runtime.value?.running) return
    if (document.hidden) return
    void pullTcState()
  }, 1000)
}

export function stopTcPoll() {
  if (timer !== null) {
    window.clearInterval(timer)
    timer = null
  }
}

export function useTerracotta() {
  return {
    status,
    runtime,
    state,
    busy,
    installing,
    statusError,
    logText,
    tcActive,
    tcReady,
    loadTerracotta,
    refreshTcStatus,
    installTerracotta,
    refreshTc,
    startTerracotta,
    stopTerracotta,
    pullTcState,
    hostTerracotta,
    guestTerracotta,
    idleTerracotta,
    loadTcLog,
    openTcDir,
    startTcPoll,
    stopTcPoll,
  }
}
