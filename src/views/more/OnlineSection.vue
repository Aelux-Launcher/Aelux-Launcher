<script setup lang="ts">
/**
 * 联机（配置页）：只放「设置」，不放房间操作。
 *
 * 版式取舍：这里回答「用什么方式连」和「组件/节点备好没有」，所以整页只有四块：
 *   1. 联机组件：三个可托管组件各自一行（状态 + 版本 + 下载/打开目录）；
 *   2. 默认方式：组网 / 陶瓦 / 隧道 三选一，房间页打开时用它；
 *   3. 各方式自己的参数（组网中继、陶瓦玩家名与公共节点、隧道节点表）。
 * 房间创建/加入在「更多 → 房间」，两页各管一件事，互不掺。
 */
import { computed, onMounted, ref } from 'vue'
import { call, kvGet } from '../../lib/bridge'
import { toast } from '../../lib/toast'
import AlxIcon from '../../components/AlxIcon.vue'
import SettingGroup from '../../components/SettingGroup.vue'
import { useAppStore } from '../../stores/app'
import {
  installFrpc,
  loadFrp,
  openFrpcDir,
  removeFrpNode,
  saveFrpNode,
  setDefaultFrpNode,
  useFrp,
} from './useFrp'
import {
  installTerracotta,
  loadTerracotta,
  openTcDir,
  useTerracotta,
} from './useTerracotta'

const store = useAppStore()
const { nodes, defaultNodeId, status: frpStatus, installing: frpInstalling } = useFrp()
const { status: tcStatus, installing: tcInstalling } = useTerracotta()

/* ------------------------------- 联机方式 ------------------------------- */

type Mode = 'p2p' | 'tc' | 'frp'

const MODE_KEY = 'online-mode'
const mode = ref<Mode>('p2p')

const MODES: { key: Mode; name: string; desc: string }[] = [
  { key: 'p2p', name: '组网 EasyTier', desc: '两端各点一下，无需服务器' },
  { key: 'tc', name: '陶瓦 Terracotta', desc: '扫大厅开房，开黑最省事' },
  { key: 'frp', name: '隧道 FRP', desc: '自建或官方节点中转' },
]

async function setMode(next: Mode) {
  mode.value = next
  try {
    await call('kv_set', { key: MODE_KEY, value: next })
  } catch (e) {
    toast.error(String(e))
  }
}

/* ------------------------------- 组件就位 ------------------------------- */

const easyTierBusy = ref(false)
const easyTier = computed(() => store.easyTier)

async function downloadEasyTier() {
  if (easyTierBusy.value) return
  easyTierBusy.value = true
  try {
    const st = await store.installEasyTier()
    toast.success(`EasyTier ${st.version ? `v${st.version}` : ''} 已就位`)
  } catch (e) {
    toast.error(`EasyTier 下载失败：${String(e)}`)
  } finally {
    easyTierBusy.value = false
  }
}

async function downloadTerracotta() {
  try {
    const st = await installTerracotta()
    if (st?.installed) toast.success(`陶瓦 ${st.version || ''} 已就位`)
    else toast.error('陶瓦下载没成功，看下方提示')
  } catch (e) {
    toast.error(String(e))
  }
}

async function downloadFrpc() {
  try {
    const st = await installFrpc()
    if (st?.installed) toast.success(`frpc ${st.version || ''} 已就位`)
    else toast.error('frpc 下载没成功，看下方提示')
  } catch (e) {
    toast.error(String(e))
  }
}

/** 组件行的状态文案：统一「已就位 vX / 未下载」。 */
function compState(installed: boolean, version: string) {
  return installed ? (version ? `已就位 v${version.replace(/^v/, '')}` : '已就位') : '未下载'
}

/* ------------------------------- 组网设置 ------------------------------- */

const RELAY_KEY = 'online-relay'
const relay = ref('')
const relaySaving = ref(false)

async function saveRelay() {
  relaySaving.value = true
  try {
    await call('kv_set', { key: RELAY_KEY, value: relay.value.trim() })
    toast.success('已保存')
  } catch (e) {
    toast.error(String(e))
  } finally {
    relaySaving.value = false
  }
}

/* ------------------------------- 陶瓦设置 ------------------------------- */

const TC_PLAYER_KEY = 'tc-player'
const TC_NODES_KEY = 'tc-nodes'
const TC_ROOM_KEY = 'tc-room'
/** 陶瓦内置的两台公共节点（官方默认，改不了，只在界面说明）。 */
const TC_BUILTIN_NODES = [
  'https://etnode.zkitefly.eu.org/node1',
  'https://etnode.zkitefly.eu.org/node2',
]
const tcPlayer = ref('')
const tcRoom = ref('')
const tcNodes = ref<string[]>([])
const tcNodeInput = ref('')

async function saveTcPlayer() {
  try {
    await call('kv_set', { key: TC_PLAYER_KEY, value: tcPlayer.value.trim() })
    toast.success('已保存')
  } catch (e) {
    toast.error(String(e))
  }
}

/** 自定义邀请码：房间页开房时用，留空由陶瓦生成。 */
async function saveTcRoom() {
  try {
    await call('kv_set', { key: TC_ROOM_KEY, value: tcRoom.value.trim().toUpperCase() })
    toast.success('已保存')
  } catch (e) {
    toast.error(String(e))
  }
}

async function openEasyTierDir() {
  const dir = easyTier.value?.dir
  if (!dir) return
  try {
    await call('open_folder_in_explorer', { path: dir })
  } catch (e) {
    toast.error(String(e))
  }
}

async function saveTcNodes() {
  try {
    await call('kv_set', { key: TC_NODES_KEY, value: JSON.stringify(tcNodes.value) })
  } catch (e) {
    toast.error(String(e))
  }
}

async function addTcNode() {
  const value = tcNodeInput.value.trim()
  if (!value) return
  if (!/^https?:\/\/\S+$/.test(value)) {
    toast.warning('填节点地址，形如 https://example.com/node')
    return
  }
  if (tcNodes.value.includes(value)) {
    toast.warning('这个节点已经在列表里')
    return
  }
  tcNodes.value = [...tcNodes.value, value]
  tcNodeInput.value = ''
  await saveTcNodes()
}

async function removeTcNode(value: string) {
  tcNodes.value = tcNodes.value.filter((n) => n !== value)
  await saveTcNodes()
}

/* ------------------------------- 隧道节点 ------------------------------- */

interface NodeDraft {
  id?: string
  name: string
  server: string
  serverPort: string
  remotePort: string
  token: string
}

const editing = ref(false)
const draft = ref<NodeDraft>(emptyDraft())

function emptyDraft(): NodeDraft {
  return { id: undefined, name: '', server: '', serverPort: '7000', remotePort: '25565', token: '' }
}

function startAdd() {
  draft.value = emptyDraft()
  editing.value = true
}

function startEdit(id: string) {
  const node = nodes.value.find((n) => n.id === id)
  if (!node) return
  draft.value = {
    id: node.id,
    name: node.name,
    server: node.server,
    serverPort: String(node.serverPort),
    remotePort: String(node.remotePort),
    token: node.token,
  }
  editing.value = true
}

async function submitDraft() {
  if (!draft.value.server.trim()) {
    toast.warning('服务器地址必填')
    return
  }
  await saveFrpNode({
    id: draft.value.id,
    name: draft.value.name,
    server: draft.value.server,
    serverPort: Number(draft.value.serverPort) || 7000,
    remotePort: Number(draft.value.remotePort) || 25565,
    token: draft.value.token,
  })
  editing.value = false
  toast.success('节点已保存')
}

async function dropNode(id: string) {
  await removeFrpNode(id)
  toast.success('已删除节点')
}

async function pickDefault(id: string) {
  await setDefaultFrpNode(id)
}

/* ------------------------------- 初始化 ------------------------------- */

onMounted(async () => {
  try {
    mode.value = ((await kvGet(MODE_KEY)) as Mode) || 'p2p'
  } catch {
    mode.value = 'p2p'
  }
  try {
    relay.value = (await kvGet(RELAY_KEY)) || ''
  } catch {
    relay.value = ''
  }
  try {
    tcPlayer.value = (await kvGet(TC_PLAYER_KEY)) || ''
  } catch {
    tcPlayer.value = ''
  }
  try {
    tcRoom.value = (await kvGet(TC_ROOM_KEY)) || ''
  } catch {
    tcRoom.value = ''
  }
  try {
    const raw = await kvGet(TC_NODES_KEY)
    const list = raw ? (JSON.parse(raw) as string[]) : []
    tcNodes.value = Array.isArray(list) ? list.filter((n) => typeof n === 'string' && n) : []
  } catch {
    tcNodes.value = []
  }
  void store.refreshEasyTier()
  void loadFrp()
  void loadTerracotta()
})
</script>

<template>
  <SettingGroup title="联机组件" :collapsible="false" extra="3 项">
    <div class="comp-row">
      <div class="comp-main">
        <div class="comp-name">
          EasyTier 组网内核
          <span :class="['comp-tag', easyTier?.installed ? 'ok' : '']">
            {{ compState(Boolean(easyTier?.installed), easyTier?.version ?? '') }}
          </span>
        </div>
        <div class="comp-desc">组网方式的内核，两端各跑一份。</div>
      </div>
      <div class="comp-acts">
        <button
          type="button"
          class="btn-download btn-ghost"
          :disabled="easyTierBusy"
          @click="downloadEasyTier"
        >
          {{ easyTierBusy ? '下载中…' : easyTier?.installed ? '重新下载' : '下载' }}
        </button>
        <button
          type="button"
          class="icon-btn"
          title="打开所在目录"
          :disabled="!easyTier?.installed"
          @click="openEasyTierDir"
        >
          <AlxIcon name="folder" :size="16" />
        </button>
      </div>
    </div>

    <div class="comp-row">
      <div class="comp-main">
        <div class="comp-name">
          陶瓦组件
          <span :class="['comp-tag', tcStatus?.installed ? 'ok' : '']">
            {{ compState(Boolean(tcStatus?.installed), tcStatus?.version ?? '') }}
          </span>
        </div>
        <div class="comp-desc">陶瓦官方程序，内含 EasyTier，开房/加入都靠它。</div>
      </div>
      <div class="comp-acts">
        <button
          type="button"
          class="btn-download btn-ghost"
          :disabled="tcInstalling"
          @click="downloadTerracotta"
        >
          {{ tcInstalling ? '下载中…' : tcStatus?.installed ? '重新下载' : '下载' }}
        </button>
        <button type="button" class="icon-btn" title="打开所在目录" @click="openTcDir">
          <AlxIcon name="folder" :size="16" />
        </button>
      </div>
    </div>

    <div class="comp-row">
      <div class="comp-main">
        <div class="comp-name">
          frpc 隧道客户端
          <span :class="['comp-tag', frpStatus?.installed ? 'ok' : '']">
            {{ compState(Boolean(frpStatus?.installed), frpStatus?.version ?? '') }}
          </span>
        </div>
        <div class="comp-desc">官方 frp 客户端，自建 frps 和官方节点共用。</div>
      </div>
      <div class="comp-acts">
        <button
          type="button"
          class="btn-download btn-ghost"
          :disabled="frpInstalling"
          @click="downloadFrpc"
        >
          {{ frpInstalling ? '下载中…' : frpStatus?.installed ? '重新下载' : '下载' }}
        </button>
        <button type="button" class="icon-btn" title="打开所在目录" @click="openFrpcDir">
          <AlxIcon name="folder" :size="16" />
        </button>
      </div>
    </div>
  </SettingGroup>

  <SettingGroup title="默认方式" :collapsible="false">
    <div class="mode-grid">
      <button
        v-for="m in MODES"
        :key="m.key"
        type="button"
        :class="['mode-card', mode === m.key ? 'active' : '']"
        @click="setMode(m.key)"
      >
        <span class="mode-name">
          {{ m.name }}
          <AlxIcon v-if="mode === m.key" name="check" :size="13" />
        </span>
        <span class="mode-desc">{{ m.desc }}</span>
      </button>
    </div>
  </SettingGroup>

  <SettingGroup title="组网设置" :collapsible="false" extra="EasyTier">
    <div class="field-row">
      <input
        v-model="relay"
        class="setting-input"
        placeholder="中继节点 tcp://节点:11010，留空 = 直连"
        spellcheck="false"
      />
      <button type="button" class="btn-download btn-ghost" :disabled="relaySaving" @click="saveRelay">
        保存
      </button>
    </div>
  </SettingGroup>

  <SettingGroup title="陶瓦设置" :collapsible="false" extra="Terracotta">
    <div class="form-grid pad">
      <label class="form-cell">
        <span>玩家名（显示在房间成员里）</span>
        <input
          v-model="tcPlayer"
          class="setting-input"
          placeholder="可不填"
          spellcheck="false"
          @blur="saveTcPlayer"
        />
      </label>
      <label class="form-cell">
        <span>自定义邀请码（留空自动生成）</span>
        <input
          v-model="tcRoom"
          class="setting-input mono"
          placeholder="U/XXXX-XXXX-XXXX-XXXX"
          spellcheck="false"
          @blur="saveTcRoom"
        />
      </label>
    </div>

    <div class="sub-title">公共节点</div>
    <div v-for="n in TC_BUILTIN_NODES" :key="n" class="node-row static">
      <span class="node-addr">{{ n }}</span>
      <span class="node-flag">内置</span>
    </div>
    <div v-for="n in tcNodes" :key="n" class="node-row static">
      <span class="node-addr">{{ n }}</span>
      <button type="button" class="icon-btn" title="删除" @click="removeTcNode(n)">
        <AlxIcon name="trash" :size="14" />
      </button>
    </div>
    <div class="field-row">
      <input
        v-model="tcNodeInput"
        class="setting-input"
        placeholder="https://自己的节点/node"
        spellcheck="false"
        @keydown.enter="addTcNode"
      />
      <button type="button" class="btn-download btn-ghost" @click="addTcNode">添加</button>
    </div>
    <p class="setting-note dim">
      陶瓦自带的节点表里有一台已失效（返回 302 空地址，会报 Invalid Url），开房时这里的内置节点会排在前面。
    </p>
  </SettingGroup>

  <SettingGroup title="隧道设置" :collapsible="false" :extra="`${nodes.length} 个节点`">
    <p class="setting-note">一台节点 = 一台标准 frps，自建和官方节点填法一样。</p>

    <div v-for="n in nodes" :key="n.id" class="node-row">
      <button type="button" class="node-pick" :class="{ on: n.id === defaultNodeId }" @click="pickDefault(n.id)">
        <AlxIcon :name="n.id === defaultNodeId ? 'check' : 'server'" :size="14" />
      </button>
      <div class="node-main">
        <div class="node-title">{{ n.name }}</div>
        <div class="node-sub">
          {{ n.server }}:{{ n.serverPort }} → 远程 {{ n.remotePort }}
          <span v-if="n.token" class="node-token">带令牌</span>
        </div>
      </div>
      <button type="button" class="icon-btn" title="编辑" @click="startEdit(n.id)">
        <AlxIcon name="edit" :size="14" />
      </button>
      <button type="button" class="icon-btn" title="删除" @click="dropNode(n.id)">
        <AlxIcon name="trash" :size="14" />
      </button>
    </div>

    <button v-if="!editing" type="button" class="btn-download btn-ghost add-node" @click="startAdd">
      <AlxIcon name="plus" :size="14" /> 添加节点
    </button>

    <div v-else class="node-form">
      <div class="form-grid">
        <label class="form-cell">
          <span>名称</span>
          <input v-model="draft.name" class="setting-input" placeholder="自建 / 官方节点" />
        </label>
        <label class="form-cell">
          <span>服务器地址</span>
          <input v-model="draft.server" class="setting-input" placeholder="frp.example.com" spellcheck="false" />
        </label>
        <label class="form-cell">
          <span>控制端口</span>
          <input v-model="draft.serverPort" class="setting-input" placeholder="7000" inputmode="numeric" />
        </label>
        <label class="form-cell">
          <span>远程端口</span>
          <input v-model="draft.remotePort" class="setting-input" placeholder="25565" inputmode="numeric" />
        </label>
        <label class="form-cell wide">
          <span>令牌（服务端没设就留空）</span>
          <input v-model="draft.token" class="setting-input" placeholder="auth.token" spellcheck="false" />
        </label>
      </div>
      <div class="form-acts">
        <button type="button" class="btn-download btn-ghost" @click="editing = false">取消</button>
        <button type="button" class="btn-download" @click="submitDraft">保存节点</button>
      </div>
    </div>
  </SettingGroup>
</template>

<style scoped>
/* 卡片内统一由相邻间距控制行距：各块不再各自写 margin，避免疏密不一。 */
:deep(.setting-group-body) {
  padding-bottom: 14px;
}
:deep(.setting-group-body > * + *) {
  margin-top: 10px;
}
/* 行列表自带分隔线，不再叠加行间空隙 */
:deep(.comp-row + .comp-row),
:deep(.node-row + .node-row) {
  margin-top: 0;
}
:deep(.setting-group-body > .setting-note) {
  padding-bottom: 0;
  line-height: 1.55;
}

.comp-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-light);
}
.comp-row:last-of-type {
  border-bottom: none;
}
.comp-main {
  min-width: 0;
  flex: 1;
}
.comp-name {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  font-weight: 500;
}
.comp-desc {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-sub);
}
.comp-tag {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--text-sub);
  background: var(--icon-bg);
}
.comp-tag.ok {
  color: var(--success, #2ea043);
}
.comp-acts {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.mode-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  padding: 0 16px;
}
.mode-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  text-align: left;
  border: 1px solid var(--border-light);
  border-radius: 8px;
  background: var(--bg-color);
  color: inherit;
  cursor: pointer;
}
.mode-card.active {
  border-color: var(--text-main);
  box-shadow: inset 0 0 0 1px var(--text-main);
}
.mode-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
}
.mode-desc {
  font-size: 11.5px;
  color: var(--text-sub);
  line-height: 1.4;
}

.field-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 16px;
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
.sub-title {
  margin: 4px 0 0;
  padding: 0 16px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-sub);
}
.setting-note.dim {
  color: var(--text-sub);
  font-size: 11.5px;
}

.node-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--border-light);
}
.node-row.static {
  justify-content: space-between;
}
.node-addr {
  font-size: 12px;
  font-family: var(--aelux-font-mono, monospace);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.node-flag {
  font-size: 11px;
  color: var(--text-sub);
}
.node-pick {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border: 1px solid var(--border-light);
  border-radius: 50%;
  background: transparent;
  color: var(--text-sub);
  cursor: pointer;
  flex-shrink: 0;
}
.node-pick.on {
  border-color: var(--text-main);
  color: var(--text-main);
}
.node-main {
  flex: 1;
  min-width: 0;
}
.node-title {
  font-size: 12.5px;
}
.node-sub {
  font-size: 11.5px;
  color: var(--text-sub);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.node-token {
  margin-left: 6px;
  color: var(--text-sub);
}
.icon-btn {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-sub);
  cursor: pointer;
}
.icon-btn:hover {
  background: var(--icon-bg);
  color: var(--text-main);
}
.add-node {
  margin: 0 0 0 16px;
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.empty-line {
  padding: 0 16px;
  font-size: 12px;
  color: var(--text-sub);
}
.node-form {
  margin: 0 16px;
  padding: 12px;
  border: 1px solid var(--border-light);
  border-radius: 8px;
  background: var(--icon-bg);
}
.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.form-grid.pad {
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
.form-acts {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

</style>
