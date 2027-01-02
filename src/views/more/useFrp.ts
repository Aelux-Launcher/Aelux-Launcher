/**
 * 隧道联机（FRP）的界面层封装。
 *
 * 只有一种形态：标准 frps + 官方 frpc。服务端可以是自己搭的服务器，也可以是
 * 作者维护的官方节点——配置项完全一样（地址 / 控制端口 / 令牌 / 远程端口），
 * 差别只是这些值从哪儿来。节点存在本地 KV（`frp-nodes`），默认节点记在
 * `frp-default-node`。**不预置任何内置 / 默认节点**：首次使用时节点表必须为空，
 * 由用户自己填写真实 frps 地址；frpc 客户端也只在用户点击「下载」时才获取。
 *
 * 不做第三方平台的「跳浏览器建隧道」：SakuraFrp / OpenFrp 要求用各自定制版
 * frpc 并在面板里先建隧道，客户端这边接不动，只能让用户离开启动器，故不接入。
 */
import { computed, ref } from 'vue'
import { call, kvGet } from '../../lib/bridge'
import { readUiCache, writeUiCache } from '../../lib/uiCache'

/** 与 Rust `FrpStatus` 对齐。 */
export interface FrpStatus {
  installed: boolean
  dir: string
  frpcPath: string
  version: string
  hint: string
}

/** 与 Rust `FrpRuntime` 对齐。 */
export interface FrpRuntime {
  installed: boolean
  running: boolean
  target: string
  logPath: string
  hint: string
  error: string
}

/** 与 Rust `FrpStartArgs` 对齐。 */
export interface FrpStartArgs {
  server: string
  serverPort?: number
  remotePort?: number
  localPort?: number
  token: string
}

/** 一个 frps 节点（自建或官方）。 */
export interface FrpNode {
  id: string
  name: string
  server: string
  serverPort: number
  remotePort: number
  token: string
}

const NODES_KEY = 'frp-nodes'
const DEFAULT_KEY = 'frp-default-node'
/** 上次就位状态（localStorage），让进页面第一帧就能显示「已就位 vX」。 */
const STATUS_CACHE = 'frp-status'

export const nodes = ref<FrpNode[]>([])
export const defaultNodeId = ref('')
const status = ref<FrpStatus | null>(readUiCache<FrpStatus>(STATUS_CACHE))
const runtime = ref<FrpRuntime | null>(null)
const logs = ref<string[]>([])
const busy = ref(false)
const installing = ref(false)
const statusError = ref('')

/** Tauri 的 invoke 错误自带前缀，界面上不需要。 */
function errText(e: unknown): string {
  return String(e).replace(/^Error:\s*/i, '')
}

let loaded = false

/** 当前选中的节点。 */
export const frpNode = computed<FrpNode | null>(
  () => nodes.value.find((n) => n.id === defaultNodeId.value) ?? nodes.value[0] ?? null,
)

function uid(): string {
  return `frp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
}

async function saveNodes() {
  try {
    await call('kv_set', { key: NODES_KEY, value: JSON.stringify(nodes.value) })
  } catch (e) {
    statusError.value = errText(e)
  }
}

async function saveDefault() {
  try {
    await call('kv_set', { key: DEFAULT_KEY, value: defaultNodeId.value })
  } catch (e) {
    statusError.value = errText(e)
  }
}

/** 首次读配置 + 查客户端就位情况（单例，切页面回来不重复读）。 */
export async function loadFrp(): Promise<void> {
  if (!loaded) {
    loaded = true
    // 配置与状态互不依赖，一起发出去，别让两次 KV 读把状态检测排到后面
    const [nodesRaw, defaultRaw] = await Promise.all([
      kvGet(NODES_KEY).catch(() => ''),
      kvGet(DEFAULT_KEY).catch(() => ''),
    ])
    try {
      const list = nodesRaw ? (JSON.parse(nodesRaw) as FrpNode[]) : []
      nodes.value = Array.isArray(list)
        ? list.filter((n) => n && n.id && n.server).map((n) => ({
            id: n.id,
            name: n.name || n.server,
            server: n.server,
            serverPort: Number(n.serverPort) || 7000,
            remotePort: Number(n.remotePort) || 25565,
            token: n.token ?? '',
          }))
        : []
    } catch {
      nodes.value = []
    }
    defaultNodeId.value = defaultRaw || ''
    if (!nodes.value.some((n) => n.id === defaultNodeId.value)) {
      defaultNodeId.value = nodes.value[0]?.id ?? ''
    }
  }
  await Promise.all([refreshFrpStatus(), refreshFrp()])
}

export async function refreshFrpStatus(): Promise<FrpStatus | null> {
  try {
    status.value = await call<FrpStatus>('frp_status')
    statusError.value = ''
    if (status.value) writeUiCache(STATUS_CACHE, status.value)
  } catch (e) {
    statusError.value = errText(e)
    status.value = null
  }
  return status.value
}

export async function installFrpc(): Promise<FrpStatus | null> {
  if (installing.value) return status.value
  installing.value = true
  try {
    status.value = await call<FrpStatus>('frp_install')
    statusError.value = ''
    if (status.value) writeUiCache(STATUS_CACHE, status.value)
  } catch (e) {
    statusError.value = errText(e)
  } finally {
    installing.value = false
  }
  return status.value
}

export async function refreshFrp(): Promise<FrpRuntime | null> {
  try {
    runtime.value = await call<FrpRuntime>('frp_runtime')
    statusError.value = ''
  } catch (e) {
    statusError.value = errText(e)
    runtime.value = null
  }
  return runtime.value
}

export async function startFrp(args: FrpStartArgs): Promise<FrpRuntime | null> {
  if (busy.value) return runtime.value
  busy.value = true
  logs.value = []
  try {
    runtime.value = await call<FrpRuntime>('frp_start', { args })
    if (runtime.value?.error) await loadFrpLog(60)
  } catch (e) {
    statusError.value = errText(e)
    runtime.value = null
  } finally {
    busy.value = false
  }
  return runtime.value
}

export async function stopFrp(): Promise<FrpRuntime | null> {
  if (busy.value) return runtime.value
  busy.value = true
  try {
    runtime.value = await call<FrpRuntime>('frp_stop')
  } catch (e) {
    statusError.value = errText(e)
  } finally {
    busy.value = false
  }
  return runtime.value
}

export async function loadFrpLog(lines = 80): Promise<string[]> {
  try {
    logs.value = await call<string[]>('frp_log', { lines })
  } catch {
    logs.value = []
  }
  return logs.value
}

export async function openFrpcDir(): Promise<void> {
  try {
    await call('frp_open_dir')
  } catch (e) {
    statusError.value = errText(e)
  }
}

/** 新增或覆盖一个节点；`id` 为空即新增。 */
export async function saveFrpNode(input: Omit<FrpNode, 'id'> & { id?: string }) {
  const node: FrpNode = {
    id: input.id || uid(),
    name: input.name.trim() || input.server.trim(),
    server: input.server.trim(),
    serverPort: Number(input.serverPort) || 7000,
    remotePort: Number(input.remotePort) || 25565,
    token: input.token.trim(),
  }
  const index = nodes.value.findIndex((n) => n.id === node.id)
  if (index >= 0) nodes.value.splice(index, 1, node)
  else nodes.value = [...nodes.value, node]
  if (!defaultNodeId.value) defaultNodeId.value = node.id
  await saveNodes()
  await saveDefault()
  return node
}

export async function removeFrpNode(id: string) {
  nodes.value = nodes.value.filter((n) => n.id !== id)
  if (defaultNodeId.value === id) {
    defaultNodeId.value = nodes.value[0]?.id ?? ''
    await saveDefault()
  }
  await saveNodes()
}

export async function setDefaultFrpNode(id: string) {
  defaultNodeId.value = id
  await saveDefault()
}

export function useFrp() {
  const active = computed(() => Boolean(runtime.value?.running))
  return {
    nodes,
    defaultNodeId,
    frpNode,
    status,
    runtime,
    logs,
    busy,
    installing,
    statusError,
    active,
    loadFrp,
    refreshFrpStatus,
    installFrpc,
    refreshFrp,
    startFrp,
    stopFrp,
    loadFrpLog,
    openFrpcDir,
    saveFrpNode,
    removeFrpNode,
    setDefaultFrpNode,
  }
}
