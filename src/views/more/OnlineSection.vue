<script setup lang="ts">
/**
 * 联机（配置页）：只放长期配置，房间的开/关在「更多 → 房间」。
 *
 * 版式取舍：整页只有两张卡片——「联机组件」和「联机方式」。
 * 以前是「组件 + 默认方式 + 组网设置 + 陶瓦设置 + 隧道设置」五张卡，三份参数永远同时摊在屏幕上，
 * 用不到的也占地方；现在方式选定后只展开该方式的参数，其余收起来。
 */
import { computed, onMounted, ref } from 'vue'
import { call, kvGet } from '../../lib/bridge'
import { confirmDialog } from '../../lib/dialog'
import { toast } from '../../lib/toast'
import AlxIcon from '../../components/AlxIcon.vue'
import SettingGroup from '../../components/SettingGroup.vue'
import { useAppStore } from '../../stores/app'
import {
  installFrpc,
  loadFrp,
  openFrpcDir,
  refreshFrpStatus,
  removeFrpNode,
  saveFrpNode,
  setDefaultFrpNode,
  useFrp,
} from './useFrp'
import {
  installTerracotta,
  loadTerracotta,
  openTcDir,
  refreshTcStatus,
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
  { key: 'p2p', name: '组网', desc: '两端各点一下，无需服务器' },
  { key: 'tc', name: '陶瓦', desc: '一个邀请码，开黑最省事' },
  { key: 'frp', name: '隧道', desc: '自建或官方 frps 中转' },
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

/** 重新下载＝覆盖现有文件，算重复／破坏性操作，先过一道确认。 */
async function confirmReplace(name: string, running: boolean): Promise<boolean> {
  return confirmDialog({
    title: `重新下载 ${name}`,
    message: running
      ? `会重新下载并覆盖现有的 ${name}，正在运行的会话会中断。`
      : `会重新下载并覆盖现有的 ${name}，配置与节点不会丢，但文件会重新解压一遍。`,
    confirmText: '重新下载',
    danger: true,
  })
}

async function downloadEasyTier() {
  if (easyTierBusy.value) return
  if (easyTier.value?.installed && !(await confirmReplace('EasyTier', false))) return
  easyTierBusy.value = true
  try {
    await store.installEasyTier()
  } catch (e) {
    toast.error(`EasyTier 下载失败：${String(e)}`)
  } finally {
    easyTierBusy.value = false
  }
}

async function downloadTerracotta() {
  if (tcStatus.value?.installed && !(await confirmReplace('陶瓦', false))) return
  try {
    const st = await installTerracotta()
    if (!st?.installed) toast.error('陶瓦下载没成功')
  } catch (e) {
    toast.error(String(e))
  }
}

async function downloadFrpc() {
  if (frpStatus.value?.installed && !(await confirmReplace('frpc', false))) return
  try {
    const st = await installFrpc()
    if (!st?.installed) toast.error('frpc 下载没成功')
  } catch (e) {
    toast.error(String(e))
  }
}

/** 组件行的状态文案：统一「已就位 vX / 未下载」。 */
function compState(installed: boolean, version: string) {
  return installed ? (version ? `已就位 v${version.replace(/^v/, '')}` : '已就位') : '未下载'
}

/** 删除某个联机组件（整个安装目录），用于回收空间或彻底重装。 */
async function removeComponent(kind: 'easytier' | 'terracotta' | 'frp', name: string) {
  const ok = await confirmDialog({
    title: `删除 ${name}`,
    message: `会把 ${name} 的安装目录整个删掉，下次要用需要重新下载。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  try {
    await call('online_component_remove', { kind })
  } catch (e) {
    // 进程还占着 exe 时 Windows 不让删，这里原样把原因给用户
    toast.error(String(e).replace(/^Error:\s*/i, ''))
    return
  }
  await Promise.all([store.refreshEasyTier(), refreshFrpStatus(), refreshTcStatus()])
}

/* ------------------------------- 组网设置 ------------------------------- */

const RELAY_KEY = 'online-relay'
const relay = ref('')
const relaySaving = ref(false)

async function saveRelay() {
  relaySaving.value = true
  try {
    await call('kv_set', { key: RELAY_KEY, value: relay.value.trim() })
  } catch (e) {
    toast.error(String(e))
  } finally {
    relaySaving.value = false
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
  } catch (e) {
    toast.error(String(e))
  }
}

/** 自定义邀请码：房间页开房时用，留空由陶瓦生成。 */
async function saveTcRoom() {
  try {
    await call('kv_set', { key: TC_ROOM_KEY, value: tcRoom.value.trim().toUpperCase() })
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
    toast.warning('节点地址要以 http(s):// 开头')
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
  const ok = await confirmDialog({
    title: '删除节点',
    message: `从陶瓦节点表里删除 ${value}？`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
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
}

async function dropNode(id: string, name: string) {
  const ok = await confirmDialog({
    title: '删除节点',
    message: `删除隧道节点「${name}」？删除后需要重新填写地址与令牌。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  await removeFrpNode(id)
}

async function pickDefault(id: string) {
  await setDefaultFrpNode(id)
}

/* ------------------------------- 初始化 ------------------------------- */

onMounted(async () => {
  // 三个组件状态都是纯本地查询，先发出去：界面第一帧就能按上次缓存显示「已就位」，
  // 真结果回来立刻覆盖。别把它们排在下面几段 KV 读之后，否则状态会一行行陆续冒出来。
  const detecting = Promise.all([store.refreshEasyTier(), loadFrp(), loadTerracotta()])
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
  await detecting
})
</script>

<template>
  <!-- ============================ 联机组件 ============================ -->
  <SettingGroup title="联机组件" :collapsible="false">
    <div class="comp-row">
      <div class="comp-main">
        <div class="comp-name">EasyTier 组网</div>
        <div :class="['comp-state', easyTier?.installed ? 'ok' : '']">
          {{ compState(Boolean(easyTier?.installed), easyTier?.version ?? '') }}
        </div>
      </div>
      <div class="comp-acts">
        <button
          type="button"
          class="btn-download btn-ghost"
          :disabled="easyTierBusy"
          title="手动下载 EasyTier 到数据目录；不随安装包附带，也不会自动下载"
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
        <button
          type="button"
          class="icon-btn comp-remove"
          title="删除组件"
          :disabled="!easyTier?.installed"
          @click="removeComponent('easytier', 'EasyTier 组网')"
        >
          <AlxIcon name="trash" :size="16" />
        </button>
      </div>
    </div>

    <div class="comp-row">
      <div class="comp-main">
        <div class="comp-name">陶瓦</div>
        <div :class="['comp-state', tcStatus?.installed ? 'ok' : '']">
          {{ compState(Boolean(tcStatus?.installed), tcStatus?.version ?? '') }}
        </div>
      </div>
      <div class="comp-acts">
        <button
          type="button"
          class="btn-download btn-ghost"
          :disabled="tcInstalling"
          title="手动下载陶瓦到数据目录；不随安装包附带，也不会自动下载"
          @click="downloadTerracotta"
        >
          {{ tcInstalling ? '下载中…' : tcStatus?.installed ? '重新下载' : '下载' }}
        </button>
        <button type="button" class="icon-btn" title="打开所在目录" @click="openTcDir">
          <AlxIcon name="folder" :size="16" />
        </button>
        <button
          type="button"
          class="icon-btn comp-remove"
          title="删除组件"
          :disabled="!tcStatus?.installed"
          @click="removeComponent('terracotta', '陶瓦')"
        >
          <AlxIcon name="trash" :size="16" />
        </button>
      </div>
    </div>

    <div class="comp-row">
      <div class="comp-main">
        <div class="comp-name">frpc</div>
        <div :class="['comp-state', frpStatus?.installed ? 'ok' : '']">
          {{ compState(Boolean(frpStatus?.installed), frpStatus?.version ?? '') }}
        </div>
      </div>
      <div class="comp-acts">
        <button
          type="button"
          class="btn-download btn-ghost"
          :disabled="frpInstalling"
          title="手动下载 frpc 到数据目录；不随安装包附带，也不会自动下载；如被安全软件拦截请手动添加排除项"
          @click="downloadFrpc"
        >
          {{ frpInstalling ? '下载中…' : frpStatus?.installed ? '重新下载' : '下载' }}
        </button>
        <button type="button" class="icon-btn" title="打开所在目录" @click="openFrpcDir">
          <AlxIcon name="folder" :size="16" />
        </button>
        <button
          type="button"
          class="icon-btn comp-remove"
          title="删除组件"
          :disabled="!frpStatus?.installed"
          @click="removeComponent('frp', 'frpc')"
        >
          <AlxIcon name="trash" :size="16" />
        </button>
      </div>
    </div>
  </SettingGroup>

  <!-- ============================ 联机方式 ============================ -->
  <SettingGroup title="联机方式" :collapsible="false">
    <div class="mode-grid">
      <button
        v-for="m in MODES"
        :key="m.key"
        type="button"
        :class="['mode-tile', mode === m.key ? 'active' : '']"
        @click="setMode(m.key)"
      >
        <span class="mode-name">{{ m.name }}</span>
        <span class="mode-desc">{{ m.desc }}</span>
      </button>
    </div>

    <!-- 组网：只有一个中继字段 -->
    <div v-if="mode === 'p2p'" class="mode-body">
      <div class="field-row">
        <input
          v-model="relay"
          class="setting-input"
          placeholder="中继节点 tcp://节点:11010，留空走直连"
          spellcheck="false"
          @blur="saveRelay"
        />
        <button type="button" class="btn-download btn-ghost" :disabled="relaySaving" @click="saveRelay">
          保存
        </button>
      </div>
    </div>

    <!-- 陶瓦：玩家名 + 邀请码，节点表收进折叠 -->
    <div v-else-if="mode === 'tc'" class="mode-body">
      <div class="form-grid">
        <label class="form-cell">
          <span>玩家名</span>
          <input
            v-model="tcPlayer"
            class="setting-input"
            placeholder="显示在房间成员里，可不填"
            spellcheck="false"
            @blur="saveTcPlayer"
          />
        </label>
        <label class="form-cell">
          <span>自定义邀请码</span>
          <input
            v-model="tcRoom"
            class="setting-input mono"
            placeholder="留空自动生成"
            spellcheck="false"
            @blur="saveTcRoom"
          />
        </label>
      </div>

      <details class="fold">
        <summary>节点表（{{ TC_BUILTIN_NODES.length + tcNodes.length }}）</summary>
        <div class="fold-body">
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
          <div class="field-row tight">
            <input
              v-model="tcNodeInput"
              class="setting-input"
              placeholder="https://自己的节点/node"
              spellcheck="false"
              @keydown.enter="addTcNode"
            />
            <button type="button" class="btn-download btn-ghost" @click="addTcNode">添加</button>
          </div>
        </div>
      </details>
    </div>

    <!-- 隧道：节点表 + 添加/编辑表单 -->
    <div v-else class="mode-body">
      <div v-for="n in nodes" :key="n.id" class="node-row">
        <button
          type="button"
          class="node-pick"
          :class="{ on: n.id === defaultNodeId }"
          :title="n.id === defaultNodeId ? '当前默认节点' : '设为默认节点'"
          @click="pickDefault(n.id)"
        >
          <AlxIcon :name="n.id === defaultNodeId ? 'check' : 'server'" :size="13" />
        </button>
        <div class="node-main">
          <div class="node-head">
            <span class="node-title">{{ n.name }}</span>
            <span v-if="n.id === defaultNodeId" class="node-tag">默认</span>
          </div>
          <div class="node-sub">{{ n.server }}:{{ n.serverPort }} → {{ n.remotePort }}</div>
        </div>
        <div class="node-acts">
          <button type="button" class="icon-btn" title="编辑节点" @click="startEdit(n.id)">
            <AlxIcon name="edit" :size="14" />
          </button>
          <button type="button" class="icon-btn" title="删除节点" @click="dropNode(n.id, n.name)">
            <AlxIcon name="trash" :size="14" />
          </button>
        </div>
      </div>

      <p v-if="!nodes.length && !editing" class="empty-line">还没有节点，一台节点 = 一台标准 frps。</p>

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
            <span>令牌</span>
            <input v-model="draft.token" class="setting-input" placeholder="服务端没设就留空" spellcheck="false" />
          </label>
        </div>
        <div class="form-acts">
          <button type="button" class="btn-download btn-ghost" @click="editing = false">取消</button>
          <button type="button" class="btn-download" @click="submitDraft">保存</button>
        </div>
      </div>
    </div>
  </SettingGroup>
</template>

<style scoped>
/* 卡片内统一由相邻间距控制行距 */
:deep(.setting-group-body > * + *) {
  margin-top: 10px;
}
:deep(.setting-group-body > .comp-row + .comp-row),
:deep(.setting-group-body > .node-row + .node-row) {
  margin-top: 0;
}

.comp-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 16px;
  border-bottom: 1px solid var(--border-light);
}
.comp-row:last-of-type {
  border-bottom: none;
}
.comp-main {
  flex: 1;
  min-width: 0;
}
.comp-name {
  font-size: 13.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.comp-state {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--text-sub);
}
.comp-state.ok {
  color: var(--success, #2ea043);
}
.comp-acts {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}
.comp-acts .icon-btn.comp-remove:hover {
  color: var(--danger);
}

.mode-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  padding: 0 16px;
}
.mode-tile {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 9px 12px;
  text-align: left;
  border: 1px solid var(--border-light);
  border-radius: 8px;
  background: var(--bg-color);
  color: inherit;
  cursor: pointer;
  transition: border-color var(--alx-dur-hover);
}
.mode-tile.active {
  border-color: var(--text-main);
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

.mode-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 4px;
}
.field-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 16px;
}
.field-row.tight {
  padding: 0;
}
/* 输入框 34，旁边的保存/添加按钮也 34，基线才齐 */
.field-row .btn-download {
  flex: none;
  height: 34px;
  padding: 0 14px;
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
.form-acts {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

/* 折叠：只用一条分隔线与缩进，不做成第二个框 */
.fold {
  margin: 2px 16px 0;
  padding-top: 8px;
  border-top: 1px solid var(--border-light);
}
.fold summary {
  cursor: pointer;
  font-size: 12.5px;
  color: var(--text-sub);
}
.fold-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 0 0;
}

.node-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-light);
}
.node-row:hover {
  background: var(--hover-bg);
}
/* 最后一行不再画分隔线，交给下面的虚线「添加节点」行分隔 */
.node-row:last-of-type {
  border-bottom: none;
}
/* 节点表里那两行「地址」不需要 16px 内缩，跟着父级间隔走 */
.node-row.static {
  justify-content: space-between;
  gap: 8px;
  padding: 5px 0;
  border-bottom: none;
}
.node-row.static:hover {
  background: transparent;
}
.node-addr {
  font-family: var(--aelux-font-mono, monospace);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.node-flag {
  flex: none;
  font-size: 11px;
  color: var(--text-sub);
}
/* 默认节点：圆形选择钮 + 名称后面的「默认」小字，两个都得看得见 */
.node-pick {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 1px solid var(--border-light);
  border-radius: 50%;
  background: transparent;
  color: var(--text-sub);
  cursor: pointer;
  flex: none;
  transition: border-color var(--alx-dur-hover), color var(--alx-dur-hover);
}
.node-pick:hover {
  border-color: var(--text-sub);
  color: var(--text-main);
}
.node-pick.on {
  border-color: var(--text-main);
  color: var(--text-main);
}
.node-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.node-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.node-title {
  font-size: 13px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.node-tag {
  flex: none;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--icon-bg);
  color: var(--text-sub);
  font-size: 10.5px;
  line-height: 1.6;
}
.node-sub {
  font-size: 11.5px;
  color: var(--text-sub);
  font-family: var(--aelux-font-mono, monospace);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.node-acts {
  display: flex;
  gap: 2px;
  flex: none;
}
.icon-btn {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-sub);
  cursor: pointer;
  flex-shrink: 0;
}
.icon-btn:hover {
  background: var(--icon-bg);
  color: var(--text-main);
}
.icon-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
/* 添加节点做成列表底部的整行虚线按钮，和上面的节点行同宽同节奏 */
.add-node {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: calc(100% - 32px);
  margin: 0 16px;
  height: 34px;
  border-style: dashed;
  color: var(--text-sub);
}
.add-node:hover {
  opacity: 1;
  border-color: var(--text-main);
  color: var(--text-main);
}
.empty-line {
  margin: 0;
  padding: 0 16px;
  font-size: 12px;
  color: var(--text-sub);
}
.node-form {
  margin: 0 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
</style>
