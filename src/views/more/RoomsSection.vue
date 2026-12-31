<script setup lang="ts">
/**
 * 房间页（更多 → 房间）：只管「创建 / 加入 / 停止」这类一次性操作。
 *
 * 与「联机」页分工：联机页负责组件与节点这些长期配置，这一页不再重复说明，
 * 打开就直接是三种方式的操作区，默认停在配置页选好的方式上。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { kvGet } from '../../lib/bridge'
import { copyText } from '../../lib/clipboard'
import { toast } from '../../lib/toast'
import AlxIcon from '../../components/AlxIcon.vue'
import SettingGroup from '../../components/SettingGroup.vue'
import { useAppStore } from '../../stores/app'
import {
  generateRoomCode,
  loadOnlineLog,
  normalizeCode,
  refreshOnline,
  startOnline,
  stopOnline,
  useOnline,
} from './useOnline'
import {
  defaultNodeId,
  frpNode,
  installFrpc,
  loadFrp,
  loadFrpLog,
  nodes,
  setDefaultFrpNode,
  startFrp,
  stopFrp,
  useFrp,
} from './useFrp'
import {
  TC_EXCEPTION_TEXT,
  TC_STATE_TEXT,
  guestTerracotta,
  hostTerracotta,
  idleTerracotta,
  loadTerracotta,
  installTerracotta,
  startTcPoll,
  startTerracotta,
  stopTcPoll,
  stopTerracotta,
  useTerracotta,
} from './useTerracotta'

const store = useAppStore()
const { runtime: p2pRuntime, busy: p2pBusy, logs: p2pLogs, statusError: p2pStatusError, onlineActive } =
  useOnline()
const { status: frpStatus, runtime: frpRuntime, installing: frpInstalling, busy: frpBusy, logs: frpLogs } =
  useFrp()
const {
  status: tcStatus,
  runtime: tcRuntime,
  state: tcState,
  busy: tcBusy,
  installing: tcInstalling,
  statusError: tcError,
} = useTerracotta()

/* ------------------------------- 方式切换 ------------------------------- */

type Mode = 'p2p' | 'tc' | 'frp'
const MODE_KEY = 'online-mode'
const tab = ref<Mode>('p2p')

const TABS: { key: Mode; label: string }[] = [
  { key: 'p2p', label: '组网' },
  { key: 'tc', label: '陶瓦' },
  { key: 'frp', label: '隧道' },
]

/* -------------------------------- 组网 -------------------------------- */

const p2pForm = ref<'none' | 'host' | 'join'>('none')
const roomName = ref('')
const roomCode = ref('')
const joinCode = ref('')
const hostAddr = ref('')
const relay = ref('')
const starting = ref(false)
/** 组网内核必须提权才能建虚拟网卡，这里不提供关闭项（关掉必挂）。 */
const ELEVATE = true

function newCode() {
  roomCode.value = generateRoomCode()
}

async function doHost() {
  if (!store.easyTier?.installed) {
    toast.warning('先到「联机」页下载 EasyTier 组网内核')
    return
  }
  const code = normalizeCode(roomCode.value)
  if (code.length < 4) {
    toast.warning('房间码至少 4 位')
    return
  }
  try {
    starting.value = true
    p2pLogs.value = []
    const st = await startOnline({
      roomId: `adhoc-${code}`,
      roomCode: code,
      relay: relay.value.trim() || undefined,
      role: 'host',
      elevate: ELEVATE,
    })
    if (st?.error) toast.error(st.error)
    else {
      toast.success(st?.hint || '组网已拉起')
      if (roomName.value.trim()) {
        await store.createRoom({ name: roomName.value.trim(), code }).catch(() => undefined)
      }
      p2pForm.value = 'none'
    }
  } catch (e) {
    toast.error(`启动失败：${String(e)}`)
  } finally {
    starting.value = false
    void refreshOnline()
  }
}

async function doJoin() {
  if (!store.easyTier?.installed) {
    toast.warning('先到「联机」页下载 EasyTier 组网内核')
    return
  }
  const code = normalizeCode(joinCode.value)
  if (code.length < 4) {
    toast.warning('填对方的房间码（至少 4 位）')
    return
  }
  try {
    starting.value = true
    p2pLogs.value = []
    const st = await startOnline({
      roomId: `adhoc-${code}`,
      roomCode: code,
      relay: relay.value.trim() || undefined,
      role: 'guest',
      target: hostAddr.value.trim() || undefined,
      elevate: ELEVATE,
    })
    if (st?.error) toast.error(st.error)
    else {
      toast.success(st?.hint || '已加入房间')
      p2pForm.value = 'none'
    }
  } catch (e) {
    toast.error(`加入失败：${String(e)}`)
  } finally {
    starting.value = false
    void refreshOnline()
  }
}

async function doStopP2p() {
  await stopOnline()
  await loadOnlineLog(20)
}

function reuseCode(code: string) {
  joinCode.value = code
  p2pForm.value = 'join'
  tab.value = 'p2p'
}

/* -------------------------------- 陶瓦 -------------------------------- */

async function downloadTerracotta() {
  try {
    const st = await installTerracotta()
    if (st?.installed) toast.success(`陶瓦 ${st.version || ''} 已就位`)
    else toast.error('陶瓦下载没成功，看下方提示')
  } catch (e) {
    toast.error(String(e))
  }
}

/** 缺节点/缺组件时直接切到「联机」页对应分节，不再让人自己找。 */
function gotoOnline() {
  store.setNav('more', 'online')
  void store.routerPush('/more/online')
}

const tcPlayer = ref('')
const tcNodes = ref<string[]>([])
/** 自定义邀请码来自「联机 → 陶瓦设置」，这一页不重复让人填。 */
const tcRoomCustom = ref('')
const guestCode = ref('')

const tcStateLabel = computed(() => {
  const key = tcState.value?.state
  if (!key) return tcRuntime.value?.running ? '正在读取状态…' : '陶瓦未启动'
  if (key === 'exception') {
    const type = Number(tcState.value?.exception?.type ?? -1)
    return TC_EXCEPTION_TEXT[type] || tcState.value?.exception?.message || '出错了'
  }
  return TC_STATE_TEXT[key] ?? key
})

/** 邀请码：陶瓦返回的房间号。 */
const tcRoomCode = computed(() => tcState.value?.room ?? '')
/** 联机地址：陶瓦给的 127.0.0.1:port。 */
const tcUrl = computed(() => tcState.value?.url ?? '')
const tcProfiles = computed(() => tcState.value?.profiles ?? [])

async function ensureTc() {
  if (!tcStatus.value?.installed) {
    toast.warning('先到「联机」页下载陶瓦组件')
    return false
  }
  if (!tcRuntime.value?.running) {
    const st = await startTerracotta()
    if (!st?.running) {
      toast.error(st?.error || '陶瓦没启动起来')
      return false
    }
  }
  return true
}

async function doTcHost() {
  if (!(await ensureTc())) return
  const st = await hostTerracotta(tcRoomCustom.value.trim() || undefined, tcPlayer.value, tcNodes.value)
  if (!st) toast.error('开房失败，看下方状态')
}async function doTcJoin() {
  if (!(await ensureTc())) return
  const code = guestCode.value.trim().toUpperCase()
  if (!code) {
    toast.warning('填房主给你的邀请码')
    return
  }
  const st = await guestTerracotta(code, tcPlayer.value, tcNodes.value)
  if (!st) toast.error('加入失败：邀请码不对或房主还没开好')
}

async function doTcIdle() {
  await idleTerracotta()
}

async function doTcStop() {
  await stopTerracotta()
}

/* -------------------------------- 隧道 -------------------------------- */

const localPort = ref('25565')

/** 房间页直接选节点，不必回联机页改默认。 */
async function pickNode(e: Event) {
  const value = (e.target as HTMLSelectElement).value
  if (value) await setDefaultFrpNode(value)
}

async function doTunnel() {
  const node = frpNode.value
  if (!node) {
    toast.warning('先到「联机」页添加一个节点')
    return
  }
  if (!frpStatus.value?.installed) {
    toast.warning('先到「联机」页下载 frpc 客户端')
    return
  }
  const st = await startFrp({
    server: node.server,
    serverPort: node.serverPort,
    remotePort: node.remotePort,
    localPort: Number(localPort.value) || 25565,
    token: node.token,
  })
  if (st?.error) toast.error(st.error)
}

async function doStopTunnel() {
  await stopFrp()
  await loadFrpLog(20)
}

/* ------------------------------- 复制 ------------------------------- */

async function copy(value: string, label: string) {
  if (!value) return
  try {
    await copyText(value)
    toast.success(`${label}已复制`)
  } catch (e) {
    toast.error(String(e))
  }
}

/* ------------------------------- 初始化 ------------------------------- */

onMounted(async () => {
  try {
    tab.value = ((await kvGet(MODE_KEY)) as Mode) || 'p2p'
  } catch {
    tab.value = 'p2p'
  }
  try {
    relay.value = (await kvGet('online-relay')) || ''
  } catch {
    relay.value = ''
  }
  try {
    tcPlayer.value = (await kvGet('tc-player')) || ''
  } catch {
    tcPlayer.value = ''
  }
  try {
    const raw = await kvGet('tc-nodes')
    const list = raw ? (JSON.parse(raw) as string[]) : []
    tcNodes.value = Array.isArray(list) ? list.filter((n) => typeof n === 'string' && n) : []
  } catch {
    tcNodes.value = []
  }
  try {
    tcRoomCustom.value = (await kvGet('tc-room')) || ''
  } catch {
    tcRoomCustom.value = ''
  }
  newCode()
  roomName.value = ''
  void loadRooms()
  void store.refreshEasyTier()
  void loadFrp()
  void loadTerracotta()
  void refreshOnline()
  startTcPoll()
})

onUnmounted(() => {
  stopTcPoll()
})

async function loadRooms() {
  try {
    await store.loadRooms()
  } catch {
    /* 记录读不出来不影响开房 */
  }
}

const rooms = computed(() => store.rooms ?? [])
</script>

<template>
  <div class="tab-bar">
    <button
      v-for="t in TABS"
      :key="t.key"
      type="button"
      :class="['tab', tab === t.key ? 'active' : '']"
      @click="tab = t.key"
    >
      {{ t.label }}
    </button>
  </div>

  <!-- ============================== 组网 ============================== -->
  <SettingGroup v-if="tab === 'p2p'" title="组网房间" :collapsible="false" extra="EasyTier">
    <div v-if="onlineActive" class="state-line">
      <span :class="['dot', p2pRuntime?.error ? 'bad' : 'ok']" />
      <span class="state-text">{{ p2pRuntime?.hint || '组网运行中' }}</span>
      <span v-if="p2pRuntime?.roomId" class="state-code">{{ p2pRuntime.roomId.replace('adhoc-', '') }}</span>
    </div>
    <p v-if="p2pRuntime?.error" class="err-line">{{ p2pRuntime.error }}</p>
    <p v-if="p2pStatusError" class="err-line">{{ p2pStatusError }}</p>

    <template v-if="onlineActive">
      <div class="room-acts">
        <button
          v-if="p2pRuntime?.roomId"
          type="button"
          class="btn-download btn-ghost"
          @click="copy(p2pRuntime.roomId.replace('adhoc-', ''), '房间码')"
        >
          <AlxIcon name="copy" :size="14" /> 复制房间码
        </button>
        <button type="button" class="btn-download" :disabled="p2pBusy" @click="doStopP2p">停止组网</button>
      </div>
      <p class="setting-note">同一个房间码即同一个虚拟网络；房主开好局域网后，加入方填房主地址。</p>
      <details v-if="p2pLogs.length" class="log-box">
        <summary>进程日志（{{ p2pLogs.length }} 行）</summary>
        <pre class="log-pre">{{ p2pLogs.join('\n') }}</pre>
      </details>
    </template>

    <template v-else-if="p2pForm === 'none'">
      <div class="room-acts">
        <button type="button" class="btn-download" @click="p2pForm = 'host'">创建房间</button>
        <button type="button" class="btn-download btn-ghost" @click="p2pForm = 'join'">加入房间</button>
      </div>
    </template>

    <template v-else-if="p2pForm === 'host'">
      <div class="form-grid">
        <label class="form-cell">
          <span>房间名（可空）</span>
          <input v-model="roomName" class="setting-input" placeholder="和朋友玩" />
        </label>
        <label class="form-cell">
          <span>房间码</span>
          <div class="input-row">
            <input v-model="roomCode" class="setting-input mono" spellcheck="false" />
            <button type="button" class="icon-btn" title="换一个" @click="newCode">
              <AlxIcon name="refresh" :size="14" />
            </button>
            <button type="button" class="icon-btn" title="复制" @click="copy(normalizeCode(roomCode), '房间码')">
              <AlxIcon name="copy" :size="14" />
            </button>
          </div>
        </label>
      </div>
      <div class="form-acts">
        <button type="button" class="btn-download btn-ghost" @click="p2pForm = 'none'">取消</button>
        <button type="button" class="btn-download" :disabled="starting || p2pBusy" @click="doHost">
          {{ starting ? '启动中…' : '创建并启动' }}
        </button>
      </div>
    </template>

    <template v-else>
      <div class="form-grid">
        <label class="form-cell">
          <span>房间码</span>
          <input v-model="joinCode" class="setting-input mono" placeholder="8 位房间码" spellcheck="false" />
        </label>
        <label class="form-cell">
          <span>房主地址（可空）</span>
          <input v-model="hostAddr" class="setting-input" placeholder="10.126.126.1:25565" spellcheck="false" />
        </label>
      </div>
      <div class="form-acts">
        <button type="button" class="btn-download btn-ghost" @click="p2pForm = 'none'">取消</button>
        <button type="button" class="btn-download" :disabled="starting || p2pBusy" @click="doJoin">
          {{ starting ? '加入中…' : '加入房间' }}
        </button>
      </div>
    </template>

    <div v-if="rooms.length" class="history">
      <div class="sub-title">房间记录</div>
      <div v-for="r in rooms" :key="r.id" class="history-row">
        <div class="history-main">
          <div class="history-name">{{ r.name || '未命名房间' }}</div>
          <div class="history-code">{{ r.code }}</div>
        </div>
        <button type="button" class="btn-download btn-ghost" @click="reuseCode(r.code)">用这个码</button>
        <button type="button" class="icon-btn" title="删除" @click="store.removeRoom(r.id)">
          <AlxIcon name="trash" :size="14" />
        </button>
      </div>
    </div>
  </SettingGroup>

  <!-- ============================== 陶瓦 ============================== -->
  <SettingGroup v-if="tab === 'tc'" title="陶瓦房间" :collapsible="false" extra="Terracotta">
    <div class="state-line">
      <span :class="['dot', tcRuntime?.running ? (tcState?.state === 'exception' ? 'bad' : 'ok') : 'idle']" />
      <span class="state-text">{{ tcStateLabel }}</span>
      <button v-if="tcRoomCode" type="button" class="code-chip" title="复制邀请码" @click="copy(tcRoomCode, '邀请码')">
        {{ tcRoomCode }}
        <AlxIcon name="copy" :size="12" />
      </button>
    </div>
    <p v-if="tcRuntime?.error" class="err-line">{{ tcRuntime.error }}</p>
    <p v-if="tcError" class="err-line">{{ tcError }}</p>

    <template v-if="!tcStatus?.installed">
      <div class="room-acts">
        <button type="button" class="btn-download" :disabled="tcInstalling" @click="downloadTerracotta">
          {{ tcInstalling ? '下载中…' : '下载陶瓦组件' }}
        </button>
      </div>
      <p class="setting-note">陶瓦是独立程序，下载约 9 MB，内含 EasyTier，开房和加入都用它。</p>
    </template>

    <template v-else-if="tcState && tcState.state !== 'waiting'">
      <div v-if="tcUrl" class="addr-line">
        <span class="addr-text">{{ tcUrl }}</span>
        <button type="button" class="icon-btn" title="复制这个地址" @click="copy(tcUrl, '联机地址')">
          <AlxIcon name="copy" :size="14" />
        </button>
        <button v-if="tcRoomCode" type="button" class="icon-btn" title="复制邀请码" @click="copy(tcRoomCode, '邀请码')">
          <AlxIcon name="key" :size="14" />
        </button>
      </div>

      <div v-if="tcProfiles.length" class="member-list">
        <div class="sub-title">房间成员</div>
        <div v-for="p in tcProfiles" :key="p.machine_id || p.name" class="member-row">
          <AlxIcon name="user" :size="14" />
          <span class="member-name">{{ p.name || '未命名' }}</span>
          <span class="member-kind">{{ p.kind }}</span>
        </div>
      </div>

      <div class="room-acts">
        <button type="button" class="btn-download btn-ghost" :disabled="tcBusy" @click="doTcIdle">返回待机</button>
        <button type="button" class="btn-download" :disabled="tcBusy" @click="doTcStop">关闭陶瓦</button>
      </div>
    </template>

    <template v-else>
      <div class="form-grid">
        <label class="form-cell wide">
          <span>房主的邀请码</span>
          <input v-model="guestCode" class="setting-input mono" placeholder="U/XXXX-XXXX-XXXX-XXXX" spellcheck="false" />
        </label>
      </div>
      <div class="room-acts">
        <button type="button" class="btn-download" :disabled="tcBusy" @click="doTcHost">开房</button>
        <button type="button" class="btn-download btn-ghost" :disabled="tcBusy" @click="doTcJoin">加入</button>
        <button
          v-if="tcRuntime?.running"
          type="button"
          class="btn-download btn-ghost acts-end"
          :disabled="tcBusy"
          @click="doTcStop"
        >
          关闭陶瓦
        </button>
      </div>
      <p class="setting-note">房主先在自己游戏里开好局域网再点开房；未启动时点一下会自动拉起陶瓦。</p>
    </template>
  </SettingGroup>

  <!-- ============================== 隧道 ============================== -->
  <SettingGroup v-if="tab === 'frp'" title="隧道房间" :collapsible="false" extra="FRP">
    <div class="state-line">
      <span :class="['dot', frpRuntime?.running ? (frpRuntime?.error ? 'bad' : 'ok') : 'idle']" />
      <span class="state-text">{{ frpRuntime?.running ? frpRuntime.hint || '隧道运行中' : '未启动' }}</span>
      <span v-if="frpRuntime?.target" class="state-code">{{ frpRuntime.target }}</span>
    </div>
    <p v-if="frpRuntime?.error" class="err-line">{{ frpRuntime.error }}</p>

    <template v-if="!frpStatus?.installed">
      <div class="room-acts">
        <button type="button" class="btn-download" :disabled="frpInstalling" @click="installFrpc">
          {{ frpInstalling ? '下载中…' : '下载 frpc 客户端' }}
        </button>
      </div>
    </template>

    <template v-else-if="!frpRuntime?.running">
      <div v-if="!frpNode" class="room-acts">
        <button type="button" class="btn-download btn-ghost" @click="gotoOnline">
          去「联机」添加节点
        </button>
      </div>
      <p v-if="!frpNode" class="setting-note">隧道要先有一台标准 frps：自建填自己的地址，或填官方节点的地址与令牌。</p>
      <template v-else>
        <div class="form-grid">
          <label class="form-cell">
            <span>节点</span>
            <select class="setting-input" :value="defaultNodeId" @change="pickNode">
              <option v-for="n in nodes" :key="n.id" :value="n.id">{{ n.name }}</option>
            </select>
          </label>
          <label class="form-cell">
            <span>本地端口（局域网端口）</span>
            <input v-model="localPort" class="setting-input" placeholder="25565" inputmode="numeric" />
          </label>
        </div>
        <div class="room-acts">
          <button type="button" class="btn-download" :disabled="frpBusy" @click="doTunnel">
            {{ frpBusy ? '启动中…' : '启动隧道' }}
          </button>
        </div>
        <p class="setting-note">
          {{ frpNode.name }}：{{ frpNode.server }}:{{ frpNode.serverPort }} → 玩家用
          <span class="mono">{{ frpNode.server }}:{{ frpNode.remotePort }}</span> 进服。
        </p>
      </template>
    </template>

    <template v-else>
      <div class="room-acts">
        <button type="button" class="btn-download btn-ghost" @click="copy(frpRuntime.target, '联机地址')">
          <AlxIcon name="copy" :size="14" /> 复制联机地址
        </button>
        <button type="button" class="btn-download" :disabled="frpBusy" @click="doStopTunnel">停止隧道</button>
      </div>
      <details v-if="frpLogs.length" class="log-box">
        <summary>客户端日志（{{ frpLogs.length }} 行）</summary>
        <pre class="log-pre">{{ frpLogs.join('\n') }}</pre>
      </details>
    </template>
  </SettingGroup>
</template>

<style scoped>
.tab-bar {
  display: flex;
  gap: 6px;
  margin-bottom: 10px;
}
.tab {
  padding: 6px 14px;
  border: 1px solid var(--border-light);
  border-radius: 6px;
  background: var(--bg-color);
  color: var(--text-sub);
  font-size: 12.5px;
  cursor: pointer;
}
.tab.active {
  border-color: var(--text-main);
  color: var(--text-main);
  box-shadow: inset 0 0 0 1px var(--text-main);
}

/* 卡片内统一由相邻间距控制行距：各块不再各自写 margin，避免疏密不一。 */
:deep(.setting-group-body) {
  padding-bottom: 14px;
}
:deep(.setting-group-body > * + *) {
  margin-top: 10px;
}
/* 行列表（成员、记录、日志）本身自带分隔线，不再叠加行间空隙 */
:deep(.member-row + .member-row),
:deep(.history-row + .history-row) {
  margin-top: 0;
}
:deep(.setting-group-body > .setting-note) {
  padding-bottom: 0;
  line-height: 1.55;
}

.state-line {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 16px;
  font-size: 12.5px;
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-sub);
}
.dot.ok {
  background: var(--success, #2ea043);
}
.dot.bad {
  background: var(--danger, #d1242f);
}
.dot.idle {
  background: var(--text-sub, #999);
}
.state-text {
  color: var(--text-main);
}
.state-code {
  margin-left: auto;
  font-family: var(--aelux-font-mono, monospace);
  font-size: 12px;
  color: var(--text-sub);
}
.code-chip {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border: 1px solid var(--border-light);
  border-radius: 6px;
  background: transparent;
  color: var(--text-main);
  font-family: var(--aelux-font-mono, monospace);
  font-size: 12px;
  cursor: pointer;
}
.code-chip:hover {
  border-color: var(--text-main);
}
.err-line {
  margin: 0 16px;
  padding: 7px 10px;
  border-radius: 6px;
  background: rgba(209, 36, 47, 0.08);
  color: var(--danger, #d1242f);
  font-size: 12px;
  line-height: 1.5;
}

.room-acts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 0 16px;
}
.acts-end {
  margin-left: auto;
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding: 0 16px;
}
.form-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-sub);
}
.form-cell.wide {
  grid-column: 1 / -1;
}
.input-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.setting-input {
  flex: 1;
  min-width: 0;
  width: auto;
  height: 34px;
}
.setting-input.mono {
  font-family: var(--aelux-font-mono, monospace);
  letter-spacing: 0.5px;
}
select.setting-input {
  padding: 0 8px;
  border: 1px solid var(--border-light);
  border-radius: 6px;
  background: var(--bg-color);
  color: var(--text-main);
  font-size: 12.5px;
}
.form-acts {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 0 16px;
}
.icon-btn {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-sub);
  cursor: pointer;
  flex-shrink: 0;
}
.icon-btn:hover {
  color: var(--text-main);
  background: var(--icon-bg);
}
.icon-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.node-summary {
  padding: 0 16px;
}
.node-title {
  font-size: 12.5px;
}
.node-sub {
  margin-top: 2px;
  font-family: var(--aelux-font-mono, monospace);
  font-size: 11.5px;
  color: var(--text-sub);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sub-title {
  margin: 2px 0 0;
  padding: 0 16px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-sub);
}

.member-list {
  padding: 0 16px;
}
.member-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  font-size: 12.5px;
  border-bottom: 1px solid var(--border-light);
}
.member-name {
  flex: 1;
}
.member-kind {
  font-size: 11px;
  color: var(--text-sub);
}

.history {
  padding: 0 16px;
}
.history-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border-light);
}
.history-main {
  flex: 1;
  min-width: 0;
}
.history-name {
  font-size: 12.5px;
}
.history-code {
  font-family: var(--aelux-font-mono, monospace);
  font-size: 11.5px;
  color: var(--text-sub);
}

.log-box {
  margin: 0 16px;
  border-top: 1px solid var(--border-light);
  padding-top: 8px;
}
.log-box summary {
  cursor: pointer;
  font-size: 12px;
  color: var(--text-sub);
}
.log-pre {
  margin: 8px 0 0;
  max-height: 220px;
  overflow: auto;
  padding: 10px;
  border-radius: 6px;
  background: var(--icon-bg);
  font-size: 11.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
}
.empty-line {
  padding: 0 16px;
  font-size: 12px;
  color: var(--text-sub);
}
.addr-line {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 16px;
}
.addr-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--aelux-font-mono, monospace);
  font-size: 12px;
}
.mono {
  font-family: var(--aelux-font-mono, monospace);
}
</style>
