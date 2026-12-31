<script setup lang="ts">
/**
 * 联机分节（更多 → 联机）。
 *
 * 版式取舍（「该省的省、该具体的具体」）：
 *   - 运行环境：一行状态 + 一句小字；安装路径只在标题旁显示末三段，完整路径进 title；
 *   - 联机：房间码、身份、对方地址、启停 —— 这四项是真正决定能不能连上的，逐项摊开讲清；
 *   - 中继地址、参数预览、进程日志：塞进「高级」折叠，默认不占版面；
 *   - 房间记录：只是一条条房间码的备忘，不再画节点/端口/密码这些并不存在的字段。
 *
 * 真实能力：Rust 侧 `online_start` 会按房间参数拉起 EasyTier（UAC 提权一次），
 * 失败原因原样回显，不做假成功。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { confirmDialog } from '../../lib/dialog'
import { toast } from '../../lib/toast'
import AlxIcon from '../../components/AlxIcon.vue'
import AlxModal from '../../components/AlxModal.vue'
import SettingGroup from '../../components/SettingGroup.vue'
import { useAppStore, type MultiplayerRoom } from '../../stores/app'
import {
  generateRoomCode,
  loadOnlineLog,
  normalizeCode,
  refreshOnline,
  startOnline,
  stopOnline,
  useOnline,
} from './useOnline'

const store = useAppStore()
const { runtime, busy, logs, statusError, onlineActive } = useOnline()
/** 刚点下启动、还没拿到结果：这段时间不轮询，也不让按钮变成「停止」。 */
const starting = ref(false)

/* ------------------------------- 运行环境 ------------------------------- */

const easyTierBusy = ref(false)

const installed = computed(() => Boolean(store.easyTier?.installed))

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

/* -------------------------------- 联机参数 -------------------------------- */

/** 角色：开服方把本机局域网导出；加入方把本地 25565 转到对方地址。 */
const role = ref<'host' | 'guest'>('host')
/** 双方约定的房间码。 */
const code = ref('')
/** 加入方要连的对方地址（主机虚拟地址:端口）。 */
const target = ref('')
/** 中继 / 对等节点（留空 = 只在同一局域网内靠广播互找）。 */
const relay = ref('')
const relaySaving = ref(false)
/** 是否提权启动：必须开才能建虚拟网卡；关掉只用于排障（进程会立刻退出）。 */
const elevate = ref(true)

/** 身份一句说明：按角色换行文案，不用一整句套两个角色。 */
const roleHint = computed(() =>
  role.value === 'host'
    ? '把本机局域网网段共享进房间。'
    : '把对方的 25565 转发到本机 25565。',
)

/** 本次要用的房间 id（与 Rust 侧落盘的 `roomId` 对齐，日志也按它对）。 */
const pendingRoomId = computed(() => mineRoom.value?.id ?? `adhoc-${normalizeCode(code.value) || 'CODE'}`)

/** 启动前校验：缺什么就直说，不弹空提示。 */
const canStart = computed(() => {
  if (!installed.value) return false
  if (normalizeCode(code.value).length < 4) return false
  if (role.value === 'guest' && !target.value.trim()) return false
  return !onlineActive.value && !starting.value
})

/** 参数预览：与 Rust 侧 build_args 保持一致，方便排障时直接在命令行复现。 */
const commandPreview = computed(() => {
  const c = normalizeCode(code.value) || 'CODE'
  const parts = [
    'easytier-core.exe',
    `--network-name aelux-${c.toLowerCase()}`,
    `--network-secret ${c}`,
  ]
  if (relay.value.trim()) parts.push(`-p ${relay.value.trim()}`)
  parts.push('--use-smoltcp true', '--enable-kcp-proxy true', '--dhcp')
  if (role.value === 'host') parts.push('--proxy-networks <本机局域网网段>')
  else if (target.value.trim()) parts.push(`--port-forward tcp://127.0.0.1:25565/${target.value.trim()}`)
  return parts.join(' ')
})

async function handleStart() {
  if (!installed.value) {
    toast.warning('先下载 EasyTier 组网内核')
    return
  }
  const roomCode = normalizeCode(code.value)
  if (roomCode.length < 4) {
    toast.warning('房间码至少 4 位（双方必须完全一致）')
    return
  }
  if (role.value === 'guest' && !target.value.trim()) {
    toast.warning('加入方要填对方地址，例如 10.126.126.1:25565')
    return
  }
  try {
    starting.value = true
    // 上一轮房间的日志不该留在面板里冒充本次输出
    logs.value = []
    const st = await startOnline({
      roomId: pendingRoomId.value,
      roomCode,
      relay: relay.value.trim() || undefined,
      role: role.value,
      target: role.value === 'guest' ? target.value.trim() : undefined,
      elevate: elevate.value,
    })
    if (st?.error) toast.error(st.error)
    else toast.success(st?.hint || '组网进程已拉起')
  } catch (e) {
    toast.error(`启动失败：${String(e)}`)
  } finally {
    starting.value = false
    void refreshOnline()
  }
}

async function handleStop() {
  try {
    const st = await stopOnline()
    if (st?.error) toast.error(st.error)
    else toast.success('已停止联机')
  } catch (e) {
    toast.error(`停止失败：${String(e)}`)
  }
}

/** 保存中继地址（只存本地 KV，不改代码）。 */
async function handleSaveRelay() {
  if (relaySaving.value) return
  relaySaving.value = true
  try {
    await store.saveRoomServer(relay.value)
    relay.value = store.roomServer
    toast.success(store.roomServer ? '中继地址已保存' : '已清空中继地址')
  } catch (e) {
    toast.error(`保存失败：${String(e)}`)
  } finally {
    relaySaving.value = false
  }
}

/** 复制房间码（剪贴板不可用时退化成手抄提示）。 */
async function copyCode(value: string) {
  const text = normalizeCode(value)
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    toast.success(`已复制房间码 ${text}`)
  } catch {
    toast.info(`房间码：${text}`)
  }
}

/* ------------------------------- 房间记录 ------------------------------- */

const mineRoom = computed<MultiplayerRoom | null>(() => store.rooms.find((r) => r.mine) ?? null)

const roomModalOpen = ref(false)
const roomForm = ref({ name: '', code: '' })

function openRoomModal() {
  roomForm.value = { name: mineRoom.value?.name ?? '', code: mineRoom.value?.code ?? generateRoomCode() }
  roomModalOpen.value = true
}

async function submitRoom() {
  const name = roomForm.value.name.trim()
  const roomCode = normalizeCode(roomForm.value.code)
  if (!name) {
    toast.warning('给房间起个名字')
    return
  }
  if (roomCode.length < 4) {
    toast.warning('房间码至少 4 位')
    return
  }
  try {
    await store.createRoom({ name, code: roomCode })
    roomModalOpen.value = false
    toast.success(`已记录房间「${name}」`)
  } catch (e) {
    toast.error((e as Error).message)
  }
}

async function handleRemoveRoom(r: MultiplayerRoom) {
  const ok = await confirmDialog({
    title: '删除房间记录',
    message: `删除「${r.name}」这条记录？房间码会一起消失，已经连上的人不受影响。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  await store.removeRoom(r.id)
  toast.success('已删除')
}

/** 把某条记录的房间码填进上面的输入框。 */
function useRoomCode(r: MultiplayerRoom) {
  code.value = r.code
  toast.info(`已填入房间码 ${r.code}`)
}

/* ------------------------------- 生命周期 ------------------------------- */

let timer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  void store.refreshEasyTier()
  void store.loadRoomServer().then((v) => {
    relay.value = v
  })
  void refreshOnline()
  // 进程状态由 Rust 侧查询（tasklist），轮询间隔 3s 足够；启动判定期间先不抢状态
  timer = setInterval(() => {
    if (!starting.value) void refreshOnline()
  }, 3000)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
  timer = null
})

/** 展开高级面板时再拉日志，避免无谓 IO。 */
async function handleToggleAdvanced(event: Event) {
  const el = event.target as HTMLDetailsElement | null
  if (el?.open) await loadOnlineLog(60, pendingRoomId.value)
}
</script>

<template>
  <div class="mp">
    <!-- 运行环境：只留状态与一个动作 -->
    <SettingGroup title="运行环境" :collapsible="false">
      <div class="mp-row">
        <div class="mp-main">
          <div class="mp-title" :title="store.easyTier?.dir">
            EasyTier 组网内核
            <span :class="['tag', installed ? 'tag-ok' : 'tag-idle']">
              {{ installed ? `v${store.easyTier?.version || '?'}` : '未安装' }}
            </span>
          </div>
          <div v-if="!installed" class="mp-sub">首次下载约 42 MB，装到 .aelux/tools/easytier</div>
        </div>
        <button type="button" class="mp-act" :disabled="easyTierBusy" @click="handleInstallEasyTier">
          {{ easyTierBusy ? '下载中…' : installed ? '重新下载' : '下载' }}
        </button>
      </div>
    </SettingGroup>

    <!-- 联机：决定能不能连上的四项，逐项讲清 -->
    <SettingGroup
      title="联机"
      :collapsible="false"
      :extra="onlineActive ? '运行中' : '未启动'"
    >
      <div class="mp-row">
        <div class="mp-main">
          <div class="mp-title">房间码</div>
          <div class="mp-sub">双方必须完全一致，大小写不影响。</div>
        </div>
        <div class="mp-code-row">
          <input
            v-model="code"
            class="setting-input mp-code mono"
            placeholder="8 位房间码"
            :disabled="onlineActive"
          />
          <button type="button" class="mp-act" :disabled="onlineActive" @click="code = generateRoomCode()">
            生成
          </button>
          <button type="button" class="mp-act" :disabled="!code" @click="copyCode(code)">复制</button>
        </div>
      </div>

      <div class="mp-row">
        <div class="mp-main">
          <div class="mp-title">身份</div>
          <div class="mp-sub">{{ roleHint }}</div>
        </div>
        <div class="mp-seg">
          <button
            type="button"
            :class="['mp-seg-btn', role === 'host' ? 'on' : '']"
            :disabled="onlineActive"
            @click="role = 'host'"
          >
            开服方
          </button>
          <button
            type="button"
            :class="['mp-seg-btn', role === 'guest' ? 'on' : '']"
            :disabled="onlineActive"
            @click="role = 'guest'"
          >
            加入方
          </button>
        </div>
      </div>

      <div v-if="role === 'guest'" class="mp-row">
        <div class="mp-main">
          <div class="mp-title">对方地址</div>
          <div class="mp-sub">主机虚拟地址:端口，如 10.126.126.1:25565。</div>
        </div>
        <input
          v-model="target"
          class="setting-input mp-target mono"
          placeholder="10.126.126.1:25565"
          :disabled="onlineActive"
        />
      </div>

      <div class="mp-row">
        <div class="mp-main">
          <div class="mp-title">启停</div>
          <div class="mp-sub">启动会弹一次管理员授权。</div>
          <div class="mp-state">
            <span :class="['mp-dot', starting || runtime?.running ? 'on' : 'off']"></span>
            <span class="mp-state-text">{{
              starting
                ? '正在启动，等虚拟网卡就绪…'
                : runtime?.hint || (statusError ? '状态查询失败' : '未查询')
            }}</span>
            <span
              v-if="!starting && runtime?.running && runtime?.networkName"
              class="mono mp-state-net"
            >
              {{ runtime.networkName }}
            </span>
          </div>
          <div v-if="runtime?.error" class="mp-error">{{ runtime.error }}</div>
          <div v-else-if="!runtime && statusError" class="mp-error">{{ statusError }}</div>
        </div>
        <button
          v-if="starting"
          type="button"
          class="mp-act primary"
          disabled
        >
          启动中…
        </button>
        <button
          v-else-if="!onlineActive"
          type="button"
          class="mp-act primary"
          :disabled="!canStart || busy"
          @click="handleStart"
        >
          启动联机
        </button>
        <button v-else type="button" class="mp-act danger" :disabled="busy" @click="handleStop">
          {{ busy ? '停止中…' : '停止' }}
        </button>
      </div>

      <details class="mp-advanced" @toggle="handleToggleAdvanced">
        <summary>
          <AlxIcon name="settings" :size="14" />
          <span>高级：中继地址、参数预览、进程日志</span>
        </summary>
        <div class="mp-adv-body">
          <div class="mp-field">
            <label class="mp-label">中继 / 对等节点</label>
            <div class="mp-inline">
              <input
                v-model="relay"
                class="setting-input mono"
                placeholder="tcp://1.2.3.4:11010（留空 = 仅局域网内互找）"
                :disabled="onlineActive"
              />
              <button type="button" class="mp-act" :disabled="relaySaving" @click="handleSaveRelay">
                保存
              </button>
            </div>
            <p class="mp-hint">跨网段才需要填，双方填同一台。</p>
          </div>

          <div class="mp-field">
            <div class="mp-inline mp-inline-start">
              <label class="mp-check">
                <input v-model="elevate" type="checkbox" :disabled="onlineActive" />
                <span>以管理员身份启动（建虚拟网卡必需）</span>
              </label>
            </div>
            <p class="mp-hint">关掉不弹 UAC，但虚拟网卡建不成，只用于排障。</p>
          </div>

          <div class="mp-field">
            <label class="mp-label">参数预览</label>
            <pre class="mp-pre mono">{{ commandPreview }}</pre>
          </div>

          <div class="mp-field">
            <div class="mp-inline">
              <label class="mp-label">进程日志</label>
              <button
                type="button"
                class="mp-act mp-act-sm"
                @click="loadOnlineLog(60, pendingRoomId)"
              >
                刷新
              </button>
            </div>
            <pre class="mp-pre mono mp-pre-log">{{
              logs.length ? logs.join('\n') : '暂无日志'
            }}</pre>
          </div>
        </div>
      </details>
    </SettingGroup>

    <!-- 房间记录：只是房间码备忘，不再画不存在的节点/端口 -->
    <SettingGroup title="房间记录" :collapsible="false" :extra="`${store.rooms.length} 个`">
      <div v-if="!store.rooms.length" class="mp-empty">
        <div class="mp-empty-icon"><AlxIcon name="server" :size="22" /></div>
        <div class="mp-empty-title">还没有房间</div>
        <p class="mp-empty-desc">记一条房间，房间码就不用每次重打。</p>
        <button type="button" class="mp-act" @click="openRoomModal">新建房间</button>
      </div>

      <div v-else class="mp-rooms">
        <div v-for="r in store.rooms" :key="r.id" class="mp-room">
          <div class="mp-room-icon"><AlxIcon name="server" :size="16" /></div>
          <div class="mp-room-main">
            <div class="mp-room-head">
              <span class="mp-room-name">{{ r.name }}</span>
              <span v-if="r.mine" class="tag">我的</span>
            </div>
            <div class="mp-room-meta mono">{{ r.code }}</div>
          </div>
          <div class="mp-room-actions">
            <button type="button" class="mp-act mp-act-sm" @click="useRoomCode(r)">用这个码</button>
            <button type="button" class="mp-act mp-act-sm" @click="copyCode(r.code)">复制</button>
            <button type="button" class="mp-act mp-act-sm danger" @click="handleRemoveRoom(r)">删除</button>
          </div>
        </div>
        <div class="mp-rooms-foot">
          <button type="button" class="mp-act" @click="openRoomModal">新建房间</button>
        </div>
      </div>
    </SettingGroup>

    <AlxModal :open="roomModalOpen" title="新建房间" @close="roomModalOpen = false">
      <div class="mp-form">
        <div class="mp-field">
          <label class="mp-label">名称</label>
          <input v-model="roomForm.name" class="setting-input" type="text" placeholder="我的房间" />
        </div>
        <div class="mp-field">
          <label class="mp-label">房间码</label>
          <div class="mp-inline">
            <input v-model="roomForm.code" class="setting-input mono" type="text" placeholder="8 位" />
            <button type="button" class="mp-act" @click="roomForm.code = generateRoomCode()">
              生成
            </button>
          </div>
          <p class="mp-hint">想加入别人的房间，就把他给你的码填在这里。</p>
        </div>
      </div>

      <template #actions>
        <button type="button" class="mp-act" @click="roomModalOpen = false">取消</button>
        <button type="button" class="mp-act primary" @click="submitRoom">保存</button>
      </template>
    </AlxModal>
  </div>
</template>

<style scoped>
/* 行：左说明 + 右操作；行间一条细线，行内不画框 */
.mp-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  padding: 12px 16px;
}
.mp-row + .mp-row,
.mp-advanced {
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
  font-size: 13px;
  font-weight: 600;
  color: var(--text-main);
}
.mp-sub {
  margin-top: 4px;
  max-width: 620px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-sub);
}
.mp-hint {
  margin: 6px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-sub);
  opacity: 0.85;
}
.mono {
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Consolas, monospace);
}

/* 按钮：与输入框同高，hover/按下都有反馈 */
.mp-act {
  flex: none;
  height: 32px;
  padding: 0 14px;
  border: 1px solid var(--border-light);
  border-radius: 6px;
  background: var(--bg-color);
  color: var(--text-main);
  font-family: inherit;
  font-size: 12px;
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
  opacity: 0.5;
  cursor: default;
}
.mp-act-sm {
  height: 28px;
  padding: 0 10px;
  font-size: 11px;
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

/* 房间码一行：输入框吃掉剩余宽度 */
.mp-code-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  width: 300px;
  max-width: 46%;
}
.mp-code-row .mp-code {
  flex: 1;
  min-width: 0;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.mp-target {
  flex: none;
  width: 220px;
  max-width: 40%;
  height: 32px;
}

/* 身份切换：两段式，选中实心 */
.mp-seg {
  display: inline-flex;
  flex: none;
  padding: 2px;
  border: 1px solid var(--border-light);
  border-radius: 7px;
  background: var(--icon-bg);
}
.mp-seg-btn {
  height: 26px;
  padding: 0 12px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-sub);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition:
    background var(--alx-dur-hover),
    color var(--alx-dur-hover);
}
.mp-seg-btn.on {
  background: var(--bg-color);
  color: var(--text-main);
  box-shadow: 0 1px 2px rgb(0 0 0 / 12%);
}
.mp-seg-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

/* 运行状态：一个圆点 + 一句话 */
.mp-state {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  font-size: 12px;
  color: var(--text-sub);
}
.mp-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--border-light);
}
.mp-dot.on {
  background: #16a34a;
  box-shadow: 0 0 0 3px color-mix(in srgb, #16a34a 20%, transparent);
}
.mp-state-net {
  font-size: 11px;
  opacity: 0.8;
}
.mp-error {
  margin-top: 8px;
  padding: 7px 10px;
  border: 1px solid color-mix(in srgb, #e5484d 40%, transparent);
  border-radius: 6px;
  background: color-mix(in srgb, #e5484d 8%, transparent);
  color: #e5484d;
  font-size: 12px;
  line-height: 1.5;
}

/* 高级折叠 */
.mp-advanced summary {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 16px;
  color: var(--text-sub);
  font-size: 12px;
  cursor: pointer;
  list-style: none;
  transition: color var(--alx-dur-hover);
}
.mp-advanced summary::-webkit-details-marker {
  display: none;
}
.mp-advanced summary:hover {
  color: var(--text-main);
}
.mp-adv-body {
  padding: 4px 16px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.mp-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.mp-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-sub);
}
.mp-inline {
  display: flex;
  align-items: center;
  gap: 6px;
}
.mp-inline-start {
  justify-content: flex-start;
}
.mp-check {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--text-main);
  cursor: pointer;
}
.mp-check input {
  width: 14px;
  height: 14px;
  accent-color: var(--text-main);
}
.mp-inline .setting-input {
  flex: 1;
  min-width: 0;
}
.mp-pre {
  margin: 0;
  padding: 9px 10px;
  border: 1px solid var(--border-light);
  border-radius: 6px;
  background: var(--icon-bg);
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-main);
  white-space: pre-wrap;
  word-break: break-all;
}
.mp-pre-log {
  max-height: 180px;
  overflow: auto;
  color: var(--text-sub);
}

.tag-ok {
  color: #16a34a;
  border-color: color-mix(in srgb, #16a34a 40%, transparent);
}
.tag-idle {
  color: var(--text-sub);
}

/* 空态：居中，只留一个入口 */
.mp-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 30px 16px 26px;
  text-align: center;
}
.mp-empty-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: 10px;
  background: var(--icon-bg);
  color: var(--text-sub);
}
.mp-empty-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-main);
}
.mp-empty-desc {
  margin: 0 0 6px;
  font-size: 12px;
  color: var(--text-sub);
}

/* 房间行：卡片之间 8px，不贴不散 */
.mp-rooms {
  display: flex;
  flex-direction: column;
  padding: 4px 16px 14px;
}
.mp-room {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border-light);
  border-radius: 8px;
}
.mp-room + .mp-room {
  margin-top: 8px;
}
.mp-room-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 7px;
  background: var(--icon-bg);
  color: var(--text-sub);
  flex: none;
}
.mp-room-main {
  flex: 1;
  min-width: 0;
}
.mp-room-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-main);
}
.mp-room-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mp-room-meta {
  margin-top: 2px;
  font-size: 11px;
  letter-spacing: 0.08em;
  color: var(--text-sub);
}
.mp-room-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.mp-rooms-foot {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
}

.mp-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

@media (prefers-reduced-motion: reduce) {
  .mp-act,
  .mp-seg-btn {
    transition: none;
  }
}
</style>

