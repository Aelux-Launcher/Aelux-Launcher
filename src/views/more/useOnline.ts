/**
 * 联机运行态（EasyTier 进程）的界面层封装。
 *
 * 真实分工：房间记录存在本地 KV（`multiplayer-rooms`），进程托管在 Rust 侧
 * （`online_status` / `online_start` / `online_stop` / `online_log`）。
 * 这里只负责「组装参数 → 调命令 → 轮询状态 → 给页面可读文案」，
 * 不做任何假进度：启动失败就把内核给的失败原因原样带出来。
 */
import { computed, ref } from 'vue'
import { call } from '../../lib/bridge'

/** 与 Rust `OnlineRuntime` 对齐的运行态。 */
export interface OnlineRuntime {
  installed: boolean
  version: string
  dir: string
  running: boolean
  elevated: boolean
  networkName: string
  roomId: string
  logPath: string
  hint: string
  error: string
}

/** 启动入参（与 Rust `OnlineStartArgs` 对齐）。 */
export interface OnlineStartArgs {
  roomId: string
  roomCode: string
  relay?: string
  role: 'host' | 'guest'
  target?: string
  elevate?: boolean
}

const runtime = ref<OnlineRuntime | null>(null)
const busy = ref(false)
const logs = ref<string[]>([])
/** 上一次状态查询的失败原因（IPC 不通时界面要能看出来，而不是停在「未查询」）。 */
const statusError = ref('')

/** 8 位房间码：去掉容易看错的 0/O/1/I。 */
export function generateRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let out = ''
  for (let i = 0; i < 8; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)]
  return out
}

/** 房间码规范化：只留字母数字并转大写（避免「复制带空格」导致对不上网）。 */
export function normalizeCode(value: string): string {
  return value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 12)
}

/** 是否正在联机（进程真的在跑才算）。 */
export const onlineActive = computed(() => Boolean(runtime.value?.running))

/** 读取运行态（纯本地查询）。 */
export async function refreshOnline() {
  try {
    runtime.value = await call<OnlineRuntime>('online_status')
    statusError.value = ''
  } catch (e) {
    statusError.value = String(e)
    runtime.value = null
  }
  return runtime.value
}

/** 拉起组网进程；返回运行态（失败原因在 `error` 里）。 */
export async function startOnline(args: OnlineStartArgs) {
  busy.value = true
  try {
    runtime.value = await call<OnlineRuntime>('online_start', { args })
    if (runtime.value?.error) await loadOnlineLog(40, args.roomId)
    return runtime.value
  } finally {
    busy.value = false
  }
}

/** 停止组网进程。 */
export async function stopOnline() {
  busy.value = true
  try {
    runtime.value = await call<OnlineRuntime>('online_stop')
    return runtime.value
  } finally {
    busy.value = false
  }
}

/** 读日志尾部；传 `room` 时只读这个房间的日志（对不上返回空，免得旧错误冒充本次）。 */
export async function loadOnlineLog(lines = 60, room?: string) {
  try {
    logs.value = await call<string[]>('online_log', { lines, room })
  } catch {
    logs.value = []
  }
  return logs.value
}

/** 给页面用的一套状态（单例，切页面回来不丢）。 */
export function useOnline() {
  return {
    runtime,
    busy,
    logs,
    statusError,
    onlineActive,
    refreshOnline,
    startOnline,
    stopOnline,
    loadOnlineLog,
  }
}
