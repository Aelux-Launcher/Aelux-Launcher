<script setup lang="ts">
/**
 * 自动安装：按加载器逐行列出安装状态 ——
 * 已安装显示版本号（可卸载 / 更换版本），未安装显示「未安装」，
 * 与当前加载器不同的加载器可直接安装并替换（安装前在确认框里说明）。
 *
 * 安装 / 更换 / 卸载全部走内核 `set_instance_loader`：
 *   · 更换 = 安装新加载器并回写实例元数据
 *   · 卸载 = 切回 vanilla（保留游戏本体）
 *
 * 只列内核安装器真正支持的加载器（Minecraft / Forge / NeoForge / Fabric / Quilt / OptiFine）。
 */
import { computed, ref } from 'vue'
import { toast } from '../../lib/toast'
import { confirmDialog } from '../../lib/dialog'
import { useAppStore } from '../../stores/app'
import type { GameInstance } from '../../lib/types'
import AlxIcon from '../../components/AlxIcon.vue'
import AlxModal from '../../components/AlxModal.vue'
import AlxSelect from '../../components/AlxSelect.vue'
import PickLoader from '../../components/PickLoader.vue'
import { loaderIconUrl } from '../../lib/loaderIcons'

const props = defineProps<{ instance: GameInstance }>()

const store = useAppStore()

/** 加载器清单行。 */
interface LoaderEntry {
  key: string
  label: string
  icon: string
}

/** 自动安装列表（游戏本体 + 内核真正能装的加载器）。 */
const LOADERS: LoaderEntry[] = [
  { key: 'minecraft', label: 'Minecraft', icon: 'minecraft' },
  { key: 'forge', label: 'Forge', icon: 'forge' },
  { key: 'neoforge', label: 'NeoForge', icon: 'neoforge' },
  { key: 'fabric', label: 'Fabric', icon: 'fabric' },
  { key: 'quilt', label: 'Quilt', icon: 'quilt' },
  { key: 'optifine', label: 'OptiFine', icon: 'optifine' },
]

/** 当前实例使用的加载器（空 / vanilla 视为原版）。 */
const currentLoader = computed(() => props.instance.loader || 'vanilla')

/** 当前加载器的显示名（用于状态与确认文案）。 */
const currentLabel = computed(() => {
  const key = currentLoader.value
  if (key === 'vanilla') return '原版'
  return LOADERS.find((l) => l.key === key)?.label ?? key
})

/** 正在安装的加载器（按钮禁用 + 状态提示）。 */
const busy = ref<string | null>(null)

/** 版本选择弹窗状态。 */
interface LoaderPicker {
  loader: LoaderEntry
  versions: string[]
  /** 当前已安装版本（未安装为空） */
  current: string
  selected: string
  loading: boolean
  /** 加载失败 / 没有可用版本时的提示 */
  error: string
  /** true = 接口失败（红色），false = 单纯没有可用版本（灰色） */
  failed: boolean
}
const picker = ref<LoaderPicker | null>(null)

/** 请求序号：关闭弹窗或重试时递增，晚到的旧请求结果直接丢弃，避免串台 / 重复弹窗。 */
let pickerSeq = 0

/** 加载器 → 位图图标键（Minecraft 本体复用原版素材）。 */
const LOADER_ICON_KEY: Record<string, string> = {
  minecraft: 'vanilla',
}

function loaderIconSrc(key: string): string | null {
  return loaderIconUrl(LOADER_ICON_KEY[key] ?? key)
}

/** 该加载器当前已安装的版本（未安装返回空串）。 */
function installedVersion(key: string): string {
  if (key === 'minecraft') return props.instance.version
  if (key === currentLoader.value) return props.instance.loaderVersion || ''
  return ''
}

/** 目标版本下拉选项（当前版本标注为重装 / 修复）。 */
const pickerOptions = computed(() =>
  (picker.value?.versions ?? []).map((v) => ({
    value: v,
    label:
      picker.value?.current && v === picker.value.current
        ? `${v}（当前版本 · 重装/修复）`
        : v,
  })),
)

/** 弹窗标题下方的说明：按「已安装 / 替换 / 全新安装」给出准确上下文。 */
const pickerLead = computed(() => {
  const p = picker.value
  if (!p) return ''
  const label = p.loader.label
  if (p.current) {
    return `当前已安装 ${label} ${p.current}。选择当前版本可重新安装（修复），也可以升级或降级。`
  }
  if (currentLoader.value !== 'vanilla' && currentLoader.value !== p.loader.key) {
    return `当前加载器为 ${currentLabel.value}，安装 ${label} 会替换它（游戏本体、存档与 Mod 文件保留）。选择要安装的版本。`
  }
  return `尚未安装 ${label}，选择要安装的版本。`
})

function pickSelected(version: string) {
  if (picker.value) picker.value.selected = version
}

/** 列表行：已安装显示版本号，未安装可装的显示「未安装」，安装会替换其它加载器时提前说明。 */
const rows = computed(() =>
  LOADERS.map((l) => {
    const installed = l.key === 'minecraft' || l.key === currentLoader.value
    const replacing = !installed && currentLoader.value !== 'vanilla'
    let state = replacing ? `未安装（将替换 ${currentLabel.value}）` : '未安装'
    if (busy.value === l.key) {
      state = '安装中…'
    } else if (installed) {
      state =
        l.key === 'minecraft'
          ? props.instance.version
          : props.instance.loaderVersion || '已安装'
    }
    return { ...l, installed, replacing, state }
  }),
)

/**
 * 操作前的兜底检查，避免傻瓜式误操作：
 *   · 本地已有加载器操作在跑；
 *   · 别的入口正在安装 / 补全文件；
 *   · 实例游戏正在运行（文件被占用，内核也会拒绝）。
 */
function ensureCanModify(action: string): boolean {
  if (busy.value) {
    toast.warning('正在处理上一个加载器操作，请稍候')
    return false
  }
  if (store.installing) {
    toast.warning('已有安装任务在进行，请等待完成')
    return false
  }
  if (store.runningInstances.some((r) => r.instanceId === props.instance.id)) {
    toast.warning(`该版本正在运行，请先结束游戏再${action}`)
    return false
  }
  return true
}

/** 拉取版本列表并写入弹窗状态（带序号校验，丢弃过期结果）。 */
async function loadPickerVersions(seq: number, row: LoaderEntry, current: string, force = false) {
  const base = picker.value
  if (!base || seq !== pickerSeq) return
  picker.value = { ...base, loading: true, error: '', failed: false, versions: [], selected: '' }
  await store.loadLoaderVersions(row.key, props.instance.version, force)
  if (seq !== pickerSeq || !picker.value) return
  const st = store.loaderVersions[`${row.key}:${props.instance.version}`]
  if (st?.error) {
    picker.value = {
      loader: row,
      versions: [],
      current,
      selected: '',
      loading: false,
      error: `获取 ${row.label} 版本列表失败：${st.error}`,
      failed: true,
    }
    return
  }
  const list = st?.versions ?? []
  // 当前版本始终可选：即使清单里没有，也允许重装 / 修复
  const versions = current && !list.includes(current) ? [current, ...list] : list
  picker.value = {
    loader: row,
    versions,
    current,
    selected: versions.includes(current) ? current : (versions[0] ?? ''),
    loading: false,
    error: versions.length ? '' : `没有可用的 ${row.label} 版本`,
    failed: false,
  }
}

/** 弹窗内重试加载版本列表（网络失败 / 列表为空兜底）。 */
async function retryPicker() {
  const p = picker.value
  if (!p || p.loading) return
  const seq = ++pickerSeq
  await loadPickerVersions(seq, p.loader, p.current, true)
}

/** 安装 / 更换加载器：先拉版本列表，再弹窗选版本（默认当前版本 = 重装修复）。 */
async function chooseLoaderVersion(row: LoaderEntry) {
  if (row.key === 'minecraft') {
    await reinstallGame()
    return
  }
  if (!ensureCanModify('更改加载器')) return
  const current = installedVersion(row.key)
  const seq = ++pickerSeq
  picker.value = {
    loader: row,
    versions: [],
    current,
    selected: '',
    loading: true,
    error: '',
    failed: false,
  }
  await loadPickerVersions(seq, row, current)
}

/** 关闭版本弹窗：选版本阶段还没改动任何文件，直接关闭即可（不再叠一层确认框，避免「重复取消」）。 */
function closePicker() {
  pickerSeq++
  picker.value = null
}

/** 应用所选加载器版本：二级锁确认（说明重装 / 换版本 / 替换加载器）后走内核安装。 */
async function applyLoader() {
  const target = picker.value
  if (!target || target.loading || target.failed || !target.selected) return
  if (!ensureCanModify('更改加载器')) return
  const version = target.selected
  const label = target.loader.label
  const repairing = !!target.current && version === target.current
  const switchingVersion = !!target.current && version !== target.current
  const replacing = !target.current && currentLoader.value !== 'vanilla' && currentLoader.value !== target.loader.key
  const oldLoaderLabel = currentLabel.value
  const oldVersion = target.current

  let title: string
  let message: string
  if (repairing) {
    title = `重新安装 ${label} ${version}`
    message = `将重新下载并覆盖当前 ${label} ${version} 的文件，用于修复加载器损坏。存档与 Mod 不受影响。确定继续？`
  } else if (switchingVersion) {
    title = `切换 ${label} 版本`
    message = `将 ${label} 从 ${oldVersion} 切换到 ${version}。更换加载器版本可能导致存档异常或部分 Mod 不兼容，建议先备份存档。确定继续？`
  } else if (replacing) {
    title = `安装 ${label} ${version}`
    message = `当前已安装 ${oldLoaderLabel}，安装 ${label} ${version} 会替换加载器。游戏本体、存档与 Mod 文件会保留，但原 ${oldLoaderLabel} 的 Mod 可能无法在新加载器下使用；建议先备份存档。确定继续？`
  } else {
    title = `安装 ${label} ${version}`
    message = `将下载并安装 ${label} ${version} 及其依赖库。确定继续？`
  }

  const ok = await confirmDialog({
    title,
    message,
    confirmText: '继续',
    danger: true,
  })
  if (!ok) return

  pickerSeq++
  picker.value = null
  busy.value = target.loader.key
  try {
    // 走 store 统一入口：任务页有「准备清单」+ 实时进度，失败由弹窗说明
    const result = await store.runInstanceInstall(
      props.instance.id,
      `${label} ${version}`,
      'loader',
      target.loader.key,
      version,
    )
    if (!result) return
    await store.refreshInstances().catch(() => {})
    const installed = result.loaderVersion ?? version
    toast.success(
      repairing
        ? `${label} ${version} 已重新安装（修复）`
        : replacing
          ? `${label} ${installed} 已安装，原 ${oldLoaderLabel} 已替换`
          : switchingVersion
            ? `${label} 已从 ${oldVersion} 切换到 ${installed}`
            : `${label} ${installed} 已安装`,
    )
  } finally {
    busy.value = null
  }
}

/** 重装游戏本体（版本文件缺失 / 损坏时使用；二级锁防误操作）。 */
async function reinstallGame() {
  if (!ensureCanModify('重新安装游戏本体')) return
  const ok = await confirmDialog({
    title: '重新安装游戏本体',
    message:
      '将重新下载并覆盖游戏本体文件，用于修复缺失或损坏的版本文件。存档与 Mod 不受影响，但建议先备份存档。确定继续？',
    confirmText: '重新安装',
    danger: true,
  })
  if (!ok) return
  busy.value = 'minecraft'
  try {
    const result = await store.runInstanceInstall(props.instance.id, '游戏本体', 'install')
    if (!result) return
    toast.success('游戏本体已重新安装')
  } finally {
    busy.value = null
  }
}

/** 卸载加载器（切回原版，游戏本体保留）。 */
async function uninstallLoader(row: LoaderEntry) {
  if (!ensureCanModify('卸载加载器')) return
  const ok = await confirmDialog({
    title: `卸载 ${row.label}`,
    message: `确定卸载 ${row.label}？实例将切回原版启动，游戏本体与存档不受影响，但该加载器下的 Mod 将不再生效。`,
    confirmText: '卸载',
    danger: true,
  })
  if (!ok) return
  busy.value = row.key
  try {
    const result = await store.runInstanceInstall(
      props.instance.id,
      `卸载 ${row.label}`,
      'loader',
      'vanilla',
      null,
    )
    if (!result) return
    await store.refreshInstances().catch(() => {})
    toast.success(`已卸载 ${row.label}，实例切回原版`)
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <div class="setting-group">
    <!-- 加载器列表 -->
    <div v-for="row in rows" :key="row.key" class="install-row">
      <div class="install-icon">
        <img
          v-if="loaderIconSrc(row.key)"
          :src="loaderIconSrc(row.key) || ''"
          width="22"
          height="22"
          alt=""
        />
        <AlxIcon v-else :name="row.icon" :size="22" />
      </div>
      <span class="install-name">{{ row.label }}</span>
      <span :class="['install-state', !row.installed && 'muted']">{{ row.state }}</span>
      <div class="install-actions">
        <button
          v-if="!row.installed"
          type="button"
          class="icon-btn"
          :title="row.replacing ? `安装 ${row.label}（将替换 ${currentLabel}）` : `安装 ${row.label}`"
          :disabled="busy !== null"
          @click="chooseLoaderVersion(row)"
        >
          <AlxIcon name="plus" :size="16" />
        </button>
        <template v-else>
          <button
            v-if="row.key !== 'minecraft'"
            type="button"
            class="icon-btn"
            :title="`卸载 ${row.label}`"
            :disabled="busy !== null"
            @click="uninstallLoader(row)"
          >
            <AlxIcon name="x" :size="16" />
          </button>
          <button
            type="button"
            class="icon-btn"
            :title="row.key === 'minecraft' ? '重新安装游戏本体' : `更换 ${row.label} 版本`"
            :disabled="busy !== null"
            @click="chooseLoaderVersion(row)"
          >
            <AlxIcon name="refresh" :size="16" />
          </button>
        </template>
      </div>
    </div>
  </div>

  <!-- 加载器版本弹窗：标准「标题 → 说明 → 下拉」布局，默认当前版本（重装 / 修复），也可升降级 -->
  <AlxModal
    :open="picker !== null"
    :title="picker ? `选择 ${picker.loader.label} 版本` : '选择版本'"
    @close="closePicker"
  >
    <template v-if="picker">
      <p class="dialog-message">{{ pickerLead }}</p>

      <!-- 拉取版本列表 -->
      <div v-if="picker.loading" class="loader-picker-status">
        <PickLoader compact text="正在获取版本列表…" :size="32" />
      </div>

      <!-- 拉取失败 / 没有可用版本：给出原因 + 重试兜底 -->
      <div
        v-else-if="picker.error"
        class="loader-picker-status"
        :class="{ 'is-error': picker.failed }"
      >
        <span class="loader-picker-error">{{ picker.error }}</span>
        <button type="button" class="btn-sub loader-picker-retry" @click="retryPicker">
          重试
        </button>
      </div>

      <!-- 版本下拉：撑满内容宽度 -->
      <div v-else class="loader-picker-field">
        <AlxSelect
          :model-value="picker.selected"
          :options="pickerOptions"
          placeholder="选择版本"
          :max-height="260"
          @update:model-value="pickSelected"
        />
      </div>
    </template>

    <template #actions>
      <button type="button" class="btn-sub" @click="closePicker">取消</button>
      <button
        type="button"
        class="btn-download"
        :disabled="!picker || picker.loading || picker.failed || !picker.selected"
        @click="applyLoader"
      >
        开始安装
      </button>
    </template>
  </AlxModal>
</template>

<style scoped>
/* 弹窗内容布局：说明（dialog-message）→ 状态框 / 全宽下拉，统一 8px 节奏 */
.loader-picker-field {
  display: flex;
  flex-direction: column;
}
.loader-picker-field :deep(.alx-select) {
  width: 100%;
}
.loader-picker-status {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 76px;
  padding: 12px 14px;
  border: 1px solid var(--border-light);
  border-radius: 8px;
  background: var(--hover-bg);
  color: var(--text-sub);
  font-size: 13px;
  line-height: 1.6;
  text-align: center;
}
.loader-picker-status.is-error {
  color: var(--danger);
}
.loader-picker-error {
  min-width: 0;
  word-break: break-word;
  text-align: left;
}
.loader-picker-retry {
  flex: none;
  height: 30px;
  padding: 0 14px;
}
</style>
