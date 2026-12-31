/**
 * FRP 隧道联机的界面层封装（SakuraFrp / OpenFrp / 自建 frps）。
 *
 * 三种服务商共用同一个 frpc 客户端，差别只在认证方式：
 * - `upstream`：本模块下载官方 frpc，配置由 Rust 侧按「服务器 + 端口 + token」生成
 * - `sakura`  ：`frpc -f <访问密钥>:<隧道ID>`
 * - `openfrp` ：`frpc -u <用户密钥> -p <隧道ID>`
 *
 * 页面只负责取值与展示，不做假状态：客户端没就位、密钥不对都由 Rust 原话带回。
 */
import { computed, ref } from 'vue'
import { call } from '../../lib/bridge'

export type FrpProvider = 'upstream' | 'sakura' | 'openfrp'

/** 与 Rust `FrpStatus` 对齐。 */
export interface FrpStatus {
  provider: string
  installed: boolean
  dir: string
  frpcPath: string
  hint: string
}

/** 与 Rust `FrpRuntime` 对齐。 */
export interface FrpRuntime {
  provider: string
  installed: boolean
  running: boolean
  target: string
  logPath: string
  hint: string
  error: string
}

export interface FrpStartArgs {
  provider: FrpProvider
  key: string
  tunnel: string
  server: string
  serverPort?: number
  remotePort?: number
  localPort?: number
}

const provider = ref<FrpProvider>('upstream')
const status = ref<FrpStatus | null>(null)
const runtime = ref<FrpRuntime | null>(null)
const logs = ref<string[]>([])
const busy = ref(false)
const installing = ref(false)
const statusError = ref('')

/** 服务商最省事的说明：一句话讲清去哪儿拿密钥/隧道 ID。 */
export const PROVIDER_HINT: Record<FrpProvider, string> = {
  upstream: '自己的服务器或任何标准 frps：填地址、端口和 token。',
  sakura: '管理面板 → 用户信息里复制访问密钥，隧道列表里那串数字就是隧道 ID。',
  openfrp: '管理面板 → 账户里复制用户密钥，隧道列表里那串数字就是隧道 ID。',
}

export const PROVIDER_LABEL: Record<FrpProvider, string> = {
  upstream: '自建 frps',
  sakura: 'SakuraFrp',
  openfrp: 'OpenFrp',
}

async function loadStatus(): Promise<FrpStatus | null> {
  try {
    status.value = await call<FrpStatus>('frp_status', { provider: provider.value })
    statusError.value = ''
  } catch (e) {
    statusError.value = String(e)
    status.value = null
  }
  return status.value
}

/** 切服务商：重查客户端就位情况，旧日志一并清掉。 */
export async function setFrpProvider(next: FrpProvider) {
  provider.value = next
  logs.value = []
  runtime.value = null
  await loadStatus()
  await refreshFrp()
}

export async function installFrpc(): Promise<FrpStatus | null> {
  if (installing.value) return status.value
  installing.value = true
  try {
    status.value = await call<FrpStatus>('frp_install', { provider: provider.value })
    statusError.value = ''
  } catch (e) {
    statusError.value = String(e)
  } finally {
    installing.value = false
  }
  return status.value
}

export async function refreshFrp(): Promise<FrpRuntime | null> {
  try {
    runtime.value = await call<FrpRuntime>('frp_runtime', { provider: provider.value })
    statusError.value = ''
  } catch (e) {
    statusError.value = String(e)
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
    if (runtime.value?.error) await loadLog(60)
  } catch (e) {
    statusError.value = String(e)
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
    statusError.value = String(e)
  } finally {
    busy.value = false
  }
  return runtime.value
}

export async function loadLog(lines = 80): Promise<string[]> {
  try {
    logs.value = await call<string[]>('frp_log', { lines, provider: provider.value })
  } catch {
    logs.value = []
  }
  return logs.value
}

export async function openFrpcDir() {
  try {
    await call<null>('frp_open_dir', { provider: provider.value })
  } catch (e) {
    statusError.value = String(e)
  }
}

/**
 * 第三方平台的客户端只能在自己的面板里下：SakuraFrp 的 frpc 是定制版
 * （官方版不支持 `-f` 免配置启动），OpenFrp 同理（`-u/-p` 是它的简易启动）。
 * 所以这里只给个跳板，不代下。
 */
const PANEL_URL: Record<FrpProvider, string> = {
  upstream: '',
  sakura: 'https://www.natfrp.com/?page=panel&module=download',
  openfrp: 'https://www.openfrp.net/',
}

export async function openProviderPanel() {
  const url = PANEL_URL[provider.value]
  if (!url) return
  try {
    await call<null>('open_external', { url })
  } catch (e) {
    statusError.value = String(e)
  }
}

export function useFrp() {
  const installed = computed(() => Boolean(status.value?.installed))
  const active = computed(() => Boolean(runtime.value?.running))
  return {
    provider,
    status,
    runtime,
    logs,
    busy,
    installing,
    statusError,
    installed,
    active,
    loadStatus,
    setFrpProvider,
    installFrpc,
    refreshFrp,
    startFrp,
    stopFrp,
    loadLog,
    openFrpcDir,
    openProviderPanel,
  }
}
