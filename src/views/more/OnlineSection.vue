<script setup lang="ts">
/**
 * 联机分节（更多 → 联机）。
 *
 * 页面结构（自上而下三块，全部沿用设置页的卡片语言）：
 *   1. 运行环境 —— EasyTier 组网内核的安装状态与按需下载、Terracotta 房间服务地址；
 *   2. 状态提示 —— 一行说明「房间还没接上服务」，不再用大灰块占版面；
 *   3. 服务器广场 —— 空态给出唯一的「创建服务器」入口（原来的右下角浮动加号已去掉）。
 *
 * 落地形态见 docs/联机方案-2026-12-31.md：EasyTier 不随包，装到 `.aelux/tools/easytier`；
 * 房间服务默认走官方公共 Terracotta，自建时改一个设置项即可。
 */
import { computed, onMounted, ref } from 'vue'
import { confirmDialog } from '../../lib/dialog'
import { toast } from '../../lib/toast'
import AlxIcon from '../../components/AlxIcon.vue'
import AlxModal from '../../components/AlxModal.vue'
import AlxSelect from '../../components/AlxSelect.vue'
import AlxToggle from '../../components/AlxToggle.vue'
import SettingGroup from '../../components/SettingGroup.vue'
import { useAppStore, type MultiplayerRoom } from '../../stores/app'

const store = useAppStore()

/* ------------------------------- 运行环境 ------------------------------- */

const easyTierBusy = ref(false)
const roomServerSaving = ref(false)
const roomServerInput = ref('')

/** 是否已装好组网内核。 */
const installed = computed(() => Boolean(store.easyTier?.installed))

/** 安装目录：只显示末三段（`…\.aelux\tools\easytier`），完整路径放 title。 */
const shortDir = computed(() => {
  const dir = store.easyTier?.dir || ''
  const parts = dir.split(/[\\/]/).filter(Boolean)
  return parts.length > 3 ? `…\\${parts.slice(-3).join('\\')}` : dir
})

/** 下载 / 重新下载 EasyTier：进度进任务页，失败只提示不弹假成功。 */
async function handleInstallEasyTier() {
  if (easyTierBusy.value) return
  easyTierBusy.value = true
  try {
    const st = await store.installEasyTier()
    toast.success(`EasyTier ${st.version ? `v${st.version}` : ''} 已就绪`)
  } catch (e) {
    toast.error(`EasyTier 安装失败：${String(e)}`)
  } finally {
    easyTierBusy.value = false
  }
}

/** 保存房间服务地址（留空 = 官方公共 Terracotta）。 */
async function handleSaveRoomServer() {
  if (roomServerSaving.value) return
  roomServerSaving.value = true
  try {
    await store.saveRoomServer(roomServerInput.value)
    roomServerInput.value = store.roomServer
    toast.success(store.roomServer ? '房间服务地址已保存' : '已恢复为官方公共房间服务')
  } catch (e) {
    toast.error(`保存失败：${String(e)}`)
  } finally {
    roomServerSaving.value = false
  }
}

/* ------------------------------ 服务器广场 ------------------------------ */

/** 节点：社区联机接入前只作为房间记录里的标签。 */
interface NodeOption {
  id: string
  label: string
  host: string
}

const NODES: NodeOption[] = [
  { id: 'sh', label: '上海节点', host: 'sh.aelux.app' },
  { id: 'bj', label: '北京节点', host: 'bj.aelux.app' },
  { id: 'gz', label: '广州节点', host: 'gz.aelux.app' },
  { id: 'hk', label: '香港节点', host: 'hk.aelux.app' },
]

const defaultNode = NODES[0]
const nodeOptions = NODES.map((n) => ({ value: n.id, label: n.label }))

/** 自己创建的房间（最多一个）。 */
const mineRoom = computed<MultiplayerRoom | null>(
  () => store.rooms.find((r) => r.mine) ?? null,
)

const roomModalOpen = ref(false)
const roomPort = ref(0)
const roomForm = ref({
  name: '',
  nodeId: '',
  passwordEnabled: false,
  password: '',
  persist: false,
})

/** 打开创建服务器弹窗（每次重新生成随机端口）。 */
function openRoomModal() {
  if (mineRoom.value) {
    toast.info('只能创建一个服务器，请先删除现有房间')
    return
  }
  roomPort.value = 30000 + Math.floor(Math.random() * 10000)
  roomForm.value = {
    name: '',
    nodeId: defaultNode.id,
    passwordEnabled: false,
    password: '',
    persist: false,
  }
  roomModalOpen.value = true
}

/** 创建服务器（公开房 / 密码房）。 */
async function submitRoom() {
  const name = roomForm.value.name.trim()
  if (!name) {
    toast.warning('请填写服务器名称')
    return
  }
  if (roomForm.value.passwordEnabled && !roomForm.value.password.trim()) {
    toast.warning('请输入房间密码')
    return
  }
  const node = NODES.find((n) => n.id === roomForm.value.nodeId) ?? defaultNode
  try {
    await store.createRoom({
      name,
      nodeId: node.id,
      nodeLabel: node.label,
      host: node.host,
      port: roomPort.value,
      password: roomForm.value.passwordEnabled ? roomForm.value.password.trim() : '',
      persist: roomForm.value.persist,
    })
    roomModalOpen.value = false
    toast.success(`已创建服务器「${name}」`)
  } catch (e) {
    toast.error((e as Error).message)
  }
}

/** 删除自己的服务器（二级锁确认）。 */
async function handleRemoveRoom(r: MultiplayerRoom) {
  const ok = await confirmDialog({
    title: '删除服务器',
    message: `确定删除服务器「${r.name}」？该操作不可撤销。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  await store.removeRoom(r.id)
  toast.success(`已删除服务器「${r.name}」`)
}

/** 切换「退出不消失」（保留 3 天，启动后重新计时）。 */
async function toggleMinePersist(value: boolean) {
  const r = mineRoom.value
  if (!r) return
  await store.setRoomPersist(r.id, value)
  toast.success(value ? '已开启保留，房间将在 3 天内有效' : '已关闭保留，退出启动器后房间会销毁')
}

/** 加入他人房间（房间服务未接入，先如实提示）。 */
function joinRoom(r: MultiplayerRoom) {
  toast.info(`「${r.name}」暂时无法加入，房间服务尚未接入`)
}

/** 保留到期时间展示。 */
function formatExpiry(ms: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

onMounted(() => {
  // 只做本地状态查询，不联网。
  void store.refreshEasyTier()
  void store.loadRoomServer().then((v) => {
    roomServerInput.value = v
  })
})
</script>

<template>
  <div class="mp">
    <SettingGroup title="运行环境" :collapsible="false">
      <div class="mp-row">
        <div class="mp-main">
          <div class="mp-title">
            EasyTier 组网内核
            <span :class="['tag', installed ? 'tag-ok' : 'tag-idle']">
              {{ installed ? `v${store.easyTier?.version || '?'}` : '未安装' }}
            </span>
          </div>
          <p class="mp-desc">
            不塞进安装包，首次联机时按需下载到 <code>.aelux/tools/easytier</code>，下载约 42 MB、解压后约 30 MB；整个便携目录拷走仍然可用。
          </p>
          <div v-if="installed" class="mp-path" :title="store.easyTier?.dir">{{ shortDir }}</div>
        </div>
        <button
          type="button"
          class="mp-act"
          :disabled="easyTierBusy"
          @click="handleInstallEasyTier"
        >
          {{ easyTierBusy ? '下载中…' : installed ? '重新下载' : '下载 EasyTier' }}
        </button>
      </div>

      <div class="mp-row">
        <div class="mp-main">
          <div class="mp-title">房间服务</div>
          <p class="mp-desc">留空使用官方公共 Terracotta 服务；自建时填入自己的地址，不需要改代码。</p>
        </div>
        <div class="mp-server">
          <input
            v-model="roomServerInput"
            class="setting-input"
            type="url"
            placeholder="留空 = 官方公共房间服务"
          />
          <button
            type="button"
            class="mp-act"
            :disabled="roomServerSaving"
            @click="handleSaveRoomServer"
          >
            保存
          </button>
        </div>
      </div>
    </SettingGroup>

    <div class="mp-notice">
      <AlxIcon name="globe" :size="15" />
      <span class="mp-notice-text">
        房间服务还没接上：当前版本只能把房间配置记在本地，加入别人房间与真实联机暂不可用。
      </span>
      <span class="tag">开发中</span>
    </div>

    <SettingGroup
      title="服务器广场"
      :collapsible="false"
      :extra="`${store.rooms.length} 个房间`"
    >
      <div v-if="!store.rooms.length" class="mp-empty">
        <div class="mp-empty-icon"><AlxIcon name="server" :size="24" /></div>
        <div class="mp-empty-title">还没有服务器</div>
        <p class="mp-empty-desc">创建一个服务器，名字和密码会记在本机，方便之后发给朋友。</p>
        <button type="button" class="mp-act" @click="openRoomModal">创建服务器</button>
      </div>

      <div v-else class="mp-rooms">
        <div
          v-for="r in store.rooms"
          :key="r.id"
          :class="['mp-room', r.mine ? 'mine' : '']"
        >
          <div class="mp-room-icon"><AlxIcon :name="r.mine ? 'server' : 'globe'" :size="18" /></div>
          <div class="mp-room-main">
            <div class="mp-room-head">
              <span class="mp-room-name">{{ r.name }}</span>
              <span v-if="r.mine" class="tag">我的服务器</span>
              <span v-if="r.password" class="tag">密码房</span>
            </div>
            <div class="mp-room-meta">{{ r.nodeLabel }} · {{ r.host }}:{{ r.port }}</div>
            <div v-if="r.mine && r.persist" class="mp-room-meta">
              保留至 {{ formatExpiry(r.expiresAt) }}
            </div>
          </div>
          <div class="mp-room-actions">
            <button type="button" class="mp-act mp-act-sm" @click="joinRoom(r)">
              {{ r.mine ? '进入房间' : '加入' }}
            </button>
            <button
              v-if="r.mine"
              type="button"
              class="mp-act mp-act-sm danger"
              @click="handleRemoveRoom(r)"
            >
              删除
            </button>
          </div>
        </div>
      </div>

      <div v-if="mineRoom" class="mp-persist">
        <div class="mp-main">
          <div class="mp-title">退出不消失</div>
          <p class="mp-desc">开启后退出启动器仍保留房间，最多 3 天；期间再次启动会重新计时。</p>
        </div>
        <AlxToggle :model-value="mineRoom.persist" @update:model-value="toggleMinePersist" />
      </div>
    </SettingGroup>

    <AlxModal :open="roomModalOpen" title="创建服务器" @close="roomModalOpen = false">
      <div class="mp-form">
        <div class="mp-field">
          <label class="mp-label">名称</label>
          <input v-model="roomForm.name" class="setting-input" type="text" placeholder="我的服务器" />
        </div>

        <div class="mp-grid">
          <div class="mp-field">
            <label class="mp-label">服务器节点</label>
            <AlxSelect v-model="roomForm.nodeId" :options="nodeOptions" />
          </div>
          <div class="mp-field">
            <label class="mp-label">端口</label>
            <div class="mp-port">{{ roomPort }}</div>
          </div>
        </div>

        <div class="mp-switch-row">
          <div class="mp-main">
            <div class="mp-title">密码房</div>
            <p class="mp-desc">开启后加入房间需要输入密码。</p>
          </div>
          <AlxToggle v-model="roomForm.passwordEnabled" />
        </div>
        <input
          v-if="roomForm.passwordEnabled"
          v-model="roomForm.password"
          class="setting-input mp-password"
          type="password"
          placeholder="设置房间密码"
        />

        <div class="mp-switch-row">
          <div class="mp-main">
            <div class="mp-title">退出不消失</div>
            <p class="mp-desc">退出后保留房间，最多 3 天，再次启动会重新计时。</p>
          </div>
          <AlxToggle v-model="roomForm.persist" />
        </div>
      </div>

      <template #actions>
        <button type="button" class="mp-act" @click="roomModalOpen = false">取消</button>
        <button type="button" class="mp-act primary" @click="submitRoom">创建</button>
      </template>
    </AlxModal>
  </div>
</template>

<style scoped>
/* 行：左说明 + 右操作，两行之间一条分隔线（与设置页同款） */
.mp-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
  padding: 14px 16px;
}
.mp-row + .mp-row {
  border-top: 1px solid var(--border-light);
}
.mp-main {
  flex: 1;
  min-width: 0;
}
.mp-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-main);
}
.mp-desc {
  margin: 5px 0 0;
  max-width: 680px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-sub);
}
.mp-desc code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--icon-bg);
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Consolas, monospace);
  font-size: 11px;
}
/* 安装目录：单行显示，超宽时尾部省略，完整路径在 title 里 */
.mp-path {
  margin-top: 6px;
  font-size: 11px;
  color: var(--text-sub);
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Consolas, monospace);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 统一按钮：与输入框同高（32px），hover 有边框与底色反馈 */
.mp-act {
  flex: none;
  height: 32px;
  padding: 0 14px;
  border: 1px solid var(--border-light);
  border-radius: 6px;
  background: var(--bg-color);
  color: var(--text-main);
  font-family: inherit;
  font-size: 13px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background var(--alx-dur-hover),
    border-color var(--alx-dur-hover),
    transform var(--alx-dur-in);
}
.mp-act:hover:not(:disabled) {
  background: var(--hover-bg);
  border-color: var(--text-main);
}
.mp-act:active:not(:disabled) {
  transform: scale(0.97);
}
.mp-act:disabled {
  opacity: 0.55;
  cursor: default;
}
.mp-act-sm {
  height: 30px;
  padding: 0 12px;
  font-size: 12px;
}
.mp-act.primary {
  background: var(--text-main);
  border-color: var(--text-main);
  color: var(--bg-color);
}
.mp-act.danger {
  color: #e5484d;
}
.mp-act.danger:hover:not(:disabled) {
  border-color: #e5484d;
}
.mp-server {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  width: 380px;
  max-width: 48%;
}
.mp-server .setting-input {
  flex: 1;
  min-width: 0;
}

.tag-ok {
  color: #16a34a;
  border-color: color-mix(in srgb, #16a34a 40%, transparent);
}
.tag-idle {
  color: var(--text-sub);
}

/* 状态提示：一行文字，不再占半屏 */
.mp-notice {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 12px 2px;
  padding: 9px 12px;
  border: 1px solid var(--border-light);
  border-radius: 8px;
  color: var(--text-sub);
  font-size: 12px;
}
.mp-notice-text {
  flex: 1;
  min-width: 0;
  line-height: 1.6;
}

/* 空态：居中图标 + 一句说明 + 唯一的创建入口 */
.mp-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 36px 16px 32px;
  text-align: center;
}
.mp-empty-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 12px;
  background: var(--icon-bg);
  color: var(--text-sub);
}
.mp-empty-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-main);
}
.mp-empty-desc {
  margin: 0 0 6px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-sub);
}

/* 房间列表：卡片式行，行间有 8px 间隙 */
.mp-rooms {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 0 12px 14px;
}
.mp-room {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border-light);
  border-radius: 8px;
  transition: background var(--alx-dur-hover), border-color var(--alx-dur-hover);
}
.mp-room:hover {
  background: var(--hover-bg);
}
.mp-room.mine {
  border-color: color-mix(in srgb, var(--text-main) 24%, var(--border-light));
}
.mp-room-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  flex: none;
  border-radius: 9px;
  background: var(--icon-bg);
  color: var(--text-sub);
}
.mp-room-main {
  flex: 1;
  min-width: 0;
}
.mp-room-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.mp-room-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-main);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mp-room-meta {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-sub);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mp-room-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

/* 保留设置行：与列表同一下边距 */
.mp-persist {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 16px 14px;
  border-top: 1px solid var(--border-light);
}

/* 创建服务器弹窗 */
.mp-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: min(58vh, 420px);
  overflow-y: auto;
  padding-right: 4px;
}
.mp-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
  gap: 12px;
}
.mp-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.mp-field .setting-input {
  width: 100%;
}
.mp-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-main);
}
.mp-port {
  padding: 7px 12px;
  border: 1px solid var(--border-light);
  border-radius: 4px;
  background: var(--icon-bg);
  color: var(--text-main);
  font-size: 13px;
  letter-spacing: 0.5px;
}
.mp-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 0 0;
  border-top: 1px solid var(--border-light);
}
.mp-password {
  width: 100%;
}

@media (max-width: 720px) {
  .mp-row {
    flex-wrap: wrap;
  }
  .mp-server {
    width: 100%;
    max-width: none;
  }
}
</style>

