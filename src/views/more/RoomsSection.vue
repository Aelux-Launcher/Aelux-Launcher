<script setup lang="ts">
/**
 * 房间页（更多 → 房间）：只做「开 / 加 / 停」这一件事。
 *
 * 版式取舍：每个方式只保留一条状态行 + 一排按钮 + 真需要时才出现的表单；
 * 配置（组件、节点、玩家名、邀请码）都在「更多 → 联机」，这一页不再重复解释。
 * 日志收进折叠，房间记录只留「名字 + 码 + 用这个码」。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { call, kvGet } from '../../lib/bridge'
import { copyText } from '../../lib/clipboard'
import { confirmDialog } from '../../lib/dialog'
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

/** 方式说明与「联机」页同一套说法，但这里是拿来开房 / 加入的。 */
const TABS: { key: Mode; name: string; desc: string }[] = [
  { key: 'p2p', name: '组网', desc: '两端各点一下，无需服务器' },
  { key: 'tc', name: '陶瓦', desc: '一个邀请码，开黑最省事' },
  { key: 'frp', name: '隧道', desc: '自建或官方 frps 中转' },
]

/** 选完记住：下次进来还是上次那个方式（和「联机」页共用一个键）。 */
async function setTab(next: Mode) {
  tab.value = next
  try {
    await call('kv_set', { key: MODE_KEY, value: next })
  } catch {
    /* 记忆失败不影响本次使用 */
  }
}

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
    toast.warning('先到「联机」页下载 EasyTier')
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
    toast.warning('先到「联机」页下载 EasyTier')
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
    else p2pForm.value = 'none'
  } catch (e) {
    toast.error(`加入失败：${String(e)}`)
  } finally {
    starting.value = false
    void refreshOnline()
  }
}

/** 停止类动作：只有真的在跑（有人连着）时才问一句，空闲时直接停。 */
async function confirmStop(title: string, message: string, active: boolean): Promise<boolean> {
  if (!active) return true
  return confirmDialog({ title, message, confirmText: '停止', danger: true })
}

async function doStopP2p() {
  if (!(await confirmStop('停止组网', '房间还开着，停止后房里的人会掉线。', onlineActive.value))) return
  await stopOnline()
  await loadOnlineLog(20)
}

function reuseCode(code: string) {
  joinCode.value = code
  p2pForm.value = 'join'
  void setTab('p2p')
}

/* -------------------------------- 陶瓦 -------------------------------- */

async function downloadTerracotta() {
  try {
    const st = await installTerracotta()
    if (!st?.installed) toast.error('陶瓦下载没成功')
  } catch (e) {
    toast.error(String(e))
  }
}

/** 缺节点/缺组件时直接切到「联机」页，不再让人自己找。 */
function gotoOnline() {
  store.setNav('more', 'online')
  void store.routerPush('/more/online')
}

const tcPlayer = ref('')
const tcNodes = ref<string[]>([])
/** 自定义邀请码来自「联机 → 陶瓦」，这一页不重复让人填。 */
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
    toast.warning('先到「联机」页下载陶瓦')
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
  if (!st) toast.error('开房失败')
}

async function doTcJoin() {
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
  const key = tcState.value?.state
  const inRoom = key === 'host-ok' || key === 'guest-ok'
  if (!(await confirmStop('关闭陶瓦', '房间还开着，关闭后房里的人会掉线。', inRoom))) return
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
    toast.warning('先到「联机」页下载 frpc')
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
  if (!(await confirmStop('停止隧道', '停止后外网地址就失效了，外面的人会连不上。', Boolean(frpRuntime.value?.running))))
    return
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

/* ------------------------------- 房间记录 ------------------------------- */

const rooms = computed(() => store.rooms ?? [])

async function dropRoom(id: string, name: string) {
  const ok = await confirmDialog({
    title: '删除房间记录',
    message: `删除「${name || '未命名房间'}」这条记录？只删本地记录，不影响房间本身。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  await store.removeRoom(id)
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
  void store.loadRooms().catch(() => undefined)
  void store.refreshEasyTier()
  void loadFrp()
  void loadTerracotta()
  void refreshOnline()
  startTcPoll()
})

onUnmounted(() => {
  stopTcPoll()
})
</script>

<template>
  <!-- 方式选择做成三块「卡片」：和「联机」页同一套语言，一眼看出选的是哪个 -->
  <div class="mode-grid">
    <button
      v-for="t in TABS"
      :key="t.key"
      type="button"
      :class="['mode-tile', tab === t.key ? 'active' : '']"
      @click="setTab(t.key)"
    >
      <span class="mode-name">{{ t.name }}</span>
      <span class="mode-desc">{{ t.desc }}</span>
    </button>
  </div>

  <!-- ============================== 组网 ============================== -->
  <SettingGroup v-if="tab === 'p2p'" title="房间" :collapsible="false">
    <!-- 状态收进卡片头右侧：标题 + 状态一行读完，正文只剩要做的动作 -->
    <template #head>
      <span class="setting-group-title">房间</span>
      <span class="head-state">
        <span :class="['dot', onlineActive ? (p2pRuntime?.error ? 'bad' : 'ok') : 'idle']" />
        <span class="head-state-text">{{ onlineActive ? p2pRuntime?.hint || '运行中' : '未启动' }}</span>
        <button
          v-if="onlineActive && p2pRuntime?.roomId"
          type="button"
          class="code-chip"
          title="复制房间码"
          @click="copy(p2pRuntime.roomId.replace('adhoc-', ''), '房间码')"
        >
          {{ p2pRuntime.roomId.replace('adhoc-', '') }}
          <AlxIcon name="copy" :size="12" />
        </button>
      </span>
    </template>
    <p v-if="p2pRuntime?.error" class="err-line">{{ p2pRuntime.error }}</p>
    <p v-if="p2pStatusError" class="err-line">{{ p2pStatusError }}</p>

    <template v-if="onlineActive">
      <div class="room-acts">
        <button type="button" class="btn-download btn-stop-soft" :disabled="p2pBusy" @click="doStopP2p">停止组网</button>
      </div>
      <details v-if="p2pLogs.length" class="fold">
        <summary>日志（{{ p2pLogs.length }} 行）</summary>
        <pre class="log-pre">{{ p2pLogs.join('\n') }}</pre>
      </details>
    </template>

    <div v-else-if="p2pForm === 'none'" class="room-acts">
      <button type="button" class="btn-download" @click="p2pForm = 'host'">创建房间</button>
      <button type="button" class="btn-download btn-ghost" @click="p2pForm = 'join'">加入房间</button>
    </div>

    <template v-else-if="p2pForm === 'host'">
      <div class="form-grid">
        <label class="form-cell">
          <span>房间名</span>
          <input v-model="roomName" class="setting-input" placeholder="可不填" />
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
          <input v-model="joinCode" class="setting-input mono" placeholder="对方给你的房间码" spellcheck="false" />
        </label>
        <label class="form-cell">
          <span>房主地址</span>
          <input v-model="hostAddr" class="setting-input" placeholder="可不填，如 10.126.126.1:25565" spellcheck="false" />
        </label>
      </div>
      <div class="form-acts">
        <button type="button" class="btn-download btn-ghost" @click="p2pForm = 'none'">取消</button>
        <button type="button" class="btn-download" :disabled="starting || p2pBusy" @click="doJoin">
          {{ starting ? '加入中…' : '加入房间' }}
        </button>
      </div>
    </template>

    <div v-if="rooms.length && p2pForm === 'none'" class="history">
      <div v-for="r in rooms" :key="r.id" class="history-row">
        <div class="history-main">
          <span class="history-name">{{ r.name || '未命名房间' }}</span>
          <span class="history-code">{{ r.code }}</span>
        </div>
        <button type="button" class="btn-download btn-ghost small" @click="reuseCode(r.code)">用这个码</button>
        <button type="button" class="icon-btn" title="删除记录" @click="dropRoom(r.id, r.name)">
          <AlxIcon name="trash" :size="14" />
        </button>
      </div>
    </div>
  </SettingGroup>

  <!-- ============================== 陶瓦 ============================== -->
  <SettingGroup v-if="tab === 'tc'" title="房间" :collapsible="false">
    <template #head>
      <span class="setting-group-title">房间</span>
      <span class="head-state">
        <span :class="['dot', tcRuntime?.running ? (tcState?.state === 'exception' ? 'bad' : 'ok') : 'idle']" />
        <span class="head-state-text">{{ tcStateLabel }}</span>
        <button
          v-if="tcRoomCode"
          type="button"
          class="code-chip"
          title="复制邀请码"
          @click="copy(tcRoomCode, '邀请码')"
        >
          {{ tcRoomCode }}
          <AlxIcon name="copy" :size="12" />
        </button>
      </span>
    </template>
    <p v-if="tcRuntime?.error" class="err-line">{{ tcRuntime.error }}</p>
    <p v-if="tcError" class="err-line">{{ tcError }}</p>

    <div v-if="!tcStatus?.installed" class="room-acts">
      <button
        type="button"
        class="btn-download"
        :disabled="tcInstalling"
        title="手动下载陶瓦；不随安装包附带，也不会自动下载"
        @click="downloadTerracotta"
      >
        {{ tcInstalling ? '下载中…' : '下载陶瓦' }}
      </button>
      <button type="button" class="btn-download btn-ghost" @click="gotoOnline">去「联机」看看</button>
    </div>

    <template v-else-if="tcState && tcState.state !== 'waiting'">
      <div v-if="tcUrl" class="addr-line">
        <span class="addr-text">{{ tcUrl }}</span>
        <button type="button" class="icon-btn" title="复制联机地址" @click="copy(tcUrl, '联机地址')">
          <AlxIcon name="copy" :size="14" />
        </button>
      </div>

      <div v-if="tcProfiles.length" class="member-list">
        <div v-for="p in tcProfiles" :key="p.machine_id || p.name" class="member-row">
          <AlxIcon name="user" :size="14" />
          <span class="member-name">{{ p.name || '未命名' }}</span>
          <span class="member-kind">{{ p.kind }}</span>
        </div>
      </div>

      <div class="room-acts">
        <button type="button" class="btn-download btn-ghost" :disabled="tcBusy" @click="doTcIdle">返回待机</button>
        <button type="button" class="btn-download btn-stop-soft" :disabled="tcBusy" @click="doTcStop">关闭陶瓦</button>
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
          class="btn-download btn-stop-soft acts-end"
          :disabled="tcBusy"
          @click="doTcStop"
        >
          关闭陶瓦
        </button>
      </div>
    </template>
  </SettingGroup>

  <!-- ============================== 隧道 ============================== -->
  <SettingGroup v-if="tab === 'frp'" title="联机地址" :collapsible="false">
    <template #head>
      <span class="setting-group-title">联机地址</span>
      <span class="head-state">
        <span :class="['dot', frpRuntime?.running ? (frpRuntime?.error ? 'bad' : 'ok') : 'idle']" />
        <span class="head-state-text">{{ frpRuntime?.running ? frpRuntime.hint || '运行中' : '未启动' }}</span>
        <span v-if="frpRuntime?.target" class="state-code">{{ frpRuntime.target }}</span>
      </span>
    </template>
    <p v-if="frpRuntime?.error" class="err-line">{{ frpRuntime.error }}</p>

    <div v-if="!frpStatus?.installed" class="room-acts">
      <button
        type="button"
        class="btn-download"
        :disabled="frpInstalling"
        title="手动下载 frpc；不随安装包附带，也不会自动下载；如被安全软件拦截请手动添加排除项"
        @click="installFrpc"
      >
        {{ frpInstalling ? '下载中…' : '下载 frpc' }}
      </button>
    </div>

    <template v-else-if="!frpRuntime?.running">
      <div v-if="!frpNode" class="room-acts">
        <button type="button" class="btn-download btn-ghost" @click="gotoOnline">去「联机」添加节点</button>
      </div>
      <template v-else>
        <div class="form-grid">
          <label class="form-cell">
            <span>节点</span>
            <select class="setting-input" :value="defaultNodeId" @change="pickNode">
              <option v-for="n in nodes" :key="n.id" :value="n.id">{{ n.name }}</option>
            </select>
          </label>
          <label class="form-cell">
            <span>本地端口</span>
            <input v-model="localPort" class="setting-input" placeholder="25565" inputmode="numeric" />
          </label>
        </div>
        <div class="room-acts">
          <button type="button" class="btn-download" :disabled="frpBusy" @click="doTunnel">
            {{ frpBusy ? '启动中…' : '启动隧道' }}
          </button>
        </div>
      </template>
    </template>

    <template v-else>
      <div class="room-acts">
        <button type="button" class="btn-download btn-ghost" @click="copy(frpRuntime.target, '联机地址')">
          <AlxIcon name="copy" :size="14" /> 复制联机地址
        </button>
        <button type="button" class="btn-download btn-stop-soft" :disabled="frpBusy" @click="doStopTunnel">停止隧道</button>
      </div>
      <details v-if="frpLogs.length" class="fold">
        <summary>日志（{{ frpLogs.length }} 行）</summary>
        <pre class="log-pre">{{ frpLogs.join('\n') }}</pre>
      </details>
    </template>
  </SettingGroup>
</template>

<style scoped>
.mode-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 16px;
}
.mode-tile {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 12px;
  text-align: left;
  border: 1px solid var(--border-light);
  border-radius: 8px;
  background: var(--bg-color);
  color: inherit;
  font: inherit;
  cursor: pointer;
  transition: border-color var(--alx-dur-hover), background-color var(--alx-dur-hover);
}
.mode-tile:hover {
  background: var(--hover-bg);
}
.mode-tile.active {
  border-color: var(--text-main);
  background: var(--bg-color);
}
.mode-name {
  font-size: 13px;
  font-weight: 500;
}
.mode-desc {
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--text-sub);
}

/* 卡片内统一由相邻间距控制行距 */
:deep(.setting-group-body > * + *) {
  margin-top: 10px;
}
:deep(.setting-group-body > .member-row + .member-row),
:deep(.setting-group-body > .history-row + .history-row) {
  margin-top: 0;
}

/* 卡片头右侧的状态：一个小圆点 + 一句状态（右边最多带一个房间码 / 地址） */
.head-state {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  max-width: 60%;
  font-size: 12.5px;
  font-weight: 400;
  color: var(--text-sub);
}
.head-state-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-sub);
}
.dot {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  background: var(--text-sub);
}
.dot.ok {
  background: var(--success, #2ea043);
}
.dot.bad {
  background: var(--danger);
}
.dot.idle {
  background: var(--border-light);
}
.state-code {
  flex: none;
  font-family: var(--aelux-font-mono, monospace);
  font-size: 12px;
  color: var(--text-sub);
}
.code-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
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
  color: var(--danger);
  font-size: 12px;
  line-height: 1.5;
}

.room-acts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 0 16px;
}
/* 停止 / 关闭这类动作只是「收起来」，不该和「创建房间」一样是实心黑块：
   改成红描边软按钮，和首页的「结束启动」同一套语言。 */
.btn-stop-soft {
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--danger) 42%, transparent);
  color: var(--danger);
}
.btn-stop-soft:hover {
  opacity: 1;
  background: rgba(217, 48, 37, 0.07);
  border-color: var(--danger);
  color: var(--danger);
}
.btn-stop-soft:active {
  transform: scale(0.98);
  background: rgba(217, 48, 37, 0.13);
}
.btn-stop-soft:disabled:hover {
  background: transparent;
  border-color: color-mix(in srgb, var(--danger) 42%, transparent);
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
.btn-download.small {
  height: 28px;
  font-size: 12px;
  padding: 0 10px;
}
.icon-btn {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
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

.member-list,
.history {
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
.history-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border-light);
}
.history-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.history-name {
  font-size: 12.5px;
}
.history-code {
  font-family: var(--aelux-font-mono, monospace);
  font-size: 11.5px;
  color: var(--text-sub);
}

/* 日志：只用一条分隔线 + 折叠，不再套一层框 */
.fold {
  margin: 2px 16px 0;
  padding-top: 8px;
  border-top: 1px solid var(--border-light);
}
.fold summary {
  cursor: pointer;
  font-size: 12px;
  color: var(--text-sub);
}
.log-pre {
  margin: 8px 0 0;
  max-height: 200px;
  overflow: auto;
  padding: 10px;
  border-radius: 6px;
  background: var(--hover-bg);
  font-size: 11.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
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
</style>
