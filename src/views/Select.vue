<script setup lang="ts">
/**
 * 版本选择页（副页面）：
 *   侧栏 = 文件夹列表（见 SideNav 的子页面板）；本页内容 = 按加载器分组的版本，
 *   当前文件夹显示内核实例，其它文件夹显示扫描到的本地版本（只读）。
 */
import { computed, ref, watch } from 'vue'
import { useAppStore } from '../stores/app'
import AlxIcon from '../components/AlxIcon.vue'
import AlxModal from '../components/AlxModal.vue'
import { toast } from '../lib/toast'
import { call } from '../lib/bridge'
import { loaderIconUrl } from '../lib/loaderIcons'
import {
  INSTANCE_CATEGORY_OPTIONS,
  instanceBlockIconUrl,
  instanceCategoryLabel,
} from '../lib/instanceUi'
import type { GameInstance, ScannedVersion } from '../lib/types'

const store = useAppStore()

/** 清单版本类型 → 中文（快照 = 预览版，旧版统一归为远古版）。 */
const KIND_LABEL: Record<string, string> = {
  release: '正式版',
  snapshot: '快照版',
  old_beta: '远古版',
  old_alpha: '远古版',
}

const LOADER_ORDER = ['vanilla', 'fabric', 'forge', 'neoforge', 'quilt'] as const

const LOADER_TITLE: Record<(typeof LOADER_ORDER)[number], string> = {
  vanilla: '原版版本',
  fabric: 'Fabric 版本',
  forge: 'Forge 版本',
  neoforge: 'NeoForge 版本',
  quilt: 'Quilt 版本',
}

const LOADER_SHORT: Record<string, string> = {
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
}

/** 验证方式（跟随当前账户；未登录时跟随偏好设置）。 */
function verifyLabel(): string {
  const type = store.session?.type ?? (store.loginMode === 'official' ? 'microsoft' : store.loginMode)
  if (type === 'microsoft') return '正版验证'
  if (type === 'third') return 'Authlib 验证'
  return '离线验证'
}

/** 加载器段：`Forge_54.1.17`（loaderVersion 缺失时从包名后缀解析）。 */
function loaderText(instance: GameInstance): string {
  const key = instance.loader || 'vanilla'
  if (key === 'vanilla') return ''
  const label = LOADER_SHORT[key] ?? key
  const lv =
    instance.loaderVersion ||
    (instance.name.includes('_') ? instance.name.slice(instance.name.lastIndexOf('_') + 1) : '')
  return lv ? `${label} ${lv}` : label
}

/** 实例行副文本：自定义描述优先，否则 `正式版 1.21.4, Fabric 0.20.1, 离线验证`。 */
function instanceDesc(instance: GameInstance): string {
  const custom = store.instanceUiOf(instance.id).description?.trim()
  if (custom) return custom
  const entry = store.versions.find((v) => v.id === instance.version)
  const kind = entry ? (KIND_LABEL[entry.kind] ?? entry.kind) : ''
  return [kind ? `${kind} ${instance.version}` : instance.version, loaderText(instance), verifyLabel()]
    .filter(Boolean)
    .join(', ')
}

/** 实例图标：个性化里选了方块图标就显示方块，自动回落到加载器图标；缺素材回退矢量图标。 */
function instanceIconSrc(instance: GameInstance): string | null {
  const custom = instanceBlockIconUrl(store.instanceUiOf(instance.id).icon)
  if (custom) return custom
  return loaderIconUrl(instance.loader || 'vanilla')
}

function loaderIcon(instance: GameInstance): string {
  const key = instance.loader || 'vanilla'
  return key === 'vanilla' ? 'minecraft' : key
}

/** 人工分类下拉过滤：all = 全部分类（含未分类）。 */
const categoryFilter = ref('all')

/** 当前列表里实际出现的人工分类（没有实例用到的分类不显示筛选项）。 */
const categoryFilterOptions = computed(() => {
  const used = new Set<string>()
  for (const i of store.instances) {
    const cat = store.instanceUiOf(i.id).category ?? 'auto'
    if (instanceCategoryLabel(cat)) used.add(cat)
  }
  return INSTANCE_CATEGORY_OPTIONS.filter((o) => o.value !== 'auto' && used.has(o.value))
})

// 分类被取消 / 实例被删后，选中的筛选项不存在了就回到「全部」
watch(categoryFilterOptions, (opts) => {
  if (categoryFilter.value !== 'all' && !opts.some((o) => o.value === categoryFilter.value)) {
    categoryFilter.value = 'all'
  }
})

/** 按分类筛选后的实例。 */
const filteredInstances = computed(() => {
  if (categoryFilter.value === 'all') return store.instances
  return store.instances.filter(
    (i) => (store.instanceUiOf(i.id).category ?? 'auto') === categoryFilter.value,
  )
})

/** 收藏状态（持久化在实例外观偏好里，store 统一持有）。 */
function isFavorite(id: string): boolean {
  return !!store.instanceUiOf(id).favorite
}

/** 分类标签文案（auto 返回空串）。 */
function categoryLabel(id: string): string {
  return instanceCategoryLabel(store.instanceUiOf(id).category)
}

/** 按加载器分组的实例（空组隐藏）；收藏夹固定在最顶部；分类筛选在其之前生效。 */
const instanceGroups = computed(() => {
  const pool = filteredInstances.value
  const favorited = pool.filter((i) => isFavorite(i.id))
  const groups = LOADER_ORDER.map((key) => ({
    key: key as string,
    title: LOADER_TITLE[key],
    items: pool.filter((i) => (i.loader || 'vanilla') === key),
  })).filter((g) => g.items.length > 0)
  return favorited.length
    ? [{ key: 'favorites', title: '收藏夹', items: favorited }, ...groups]
    : groups
})

/** 分组折叠状态（默认全部展开，收起后记住）。 */
const collapsedGroups = ref(new Set<string>())

function isGroupOpen(key: string): boolean {
  return !collapsedGroups.value.has(key)
}

function toggleGroup(key: string) {
  const s = collapsedGroups.value
  if (s.has(key)) s.delete(key)
  else s.add(key)
}

/* ------------------------------ 文件夹扫描 ------------------------------ */

/** 当前文件夹（侧栏选中项）。 */
const currentFolder = computed(
  () => store.gameFolders.find((f) => f.id === store.selectedFolderId) ?? null,
)
const isCurrentFolder = computed(() => currentFolder.value?.type === 'current')
const scanState = computed(() => store.folderScans[store.selectedFolderId] ?? null)
const scannedVersions = computed(() => scanState.value?.items ?? [])
const scanLoading = computed(() => scanState.value?.loading ?? false)
const scanError = computed(() => scanState.value?.error ?? null)

const LOADER_SET = new Set<string>(LOADER_ORDER)

function normalizeLoader(loader: string): string {
  return LOADER_SET.has(loader) ? loader : 'vanilla'
}

/** 外部文件夹版本按加载器分组（空组隐藏）。 */
const scannedGroups = computed(() =>
  LOADER_ORDER.map((key) => ({
    key: key as string,
    title: LOADER_TITLE[key],
    items: scannedVersions.value.filter((v) => normalizeLoader(v.loader) === key),
  })).filter((g) => g.items.length > 0),
)

/** 扫描版本副文本：`正式版 1.21.4, Fabric 0.16.9`。 */
function scannedDesc(v: ScannedVersion): string {
  const kind = KIND_LABEL[v.kind] ?? v.kind ?? ''
  const key = normalizeLoader(v.loader)
  const label = LOADER_SHORT[key] ?? key
  const loaderText = key === 'vanilla' ? '' : v.loaderVersion ? `${label} ${v.loaderVersion}` : label
  return [kind ? `${kind} ${v.version}` : v.version, loaderText].filter(Boolean).join(', ')
}

/** 打开外部版本的目录（外部版本本身只读，启动前需先导入为实例）。 */
async function openScannedVersion(v: ScannedVersion) {
  try {
    await call('open_folder_in_explorer', { path: v.path })
  } catch (e) {
    toast.error(`打开失败：${(e as Error).message}`)
  }
}

/** 把外部文件夹里扫到的版本导入为实例：只复制版本 json/jar，其余资源首次启动自动补齐。 */
async function importScannedVersion(v: ScannedVersion) {
  const folder = store.gameFolders.find((f) => f.id === store.selectedFolderId)
  if (!folder?.path) {
    toast.error('该文件夹路径不可用，无法导入')
    return
  }
  try {
    await call('import_scanned_version', { folder: folder.path, versionId: v.id })
    await store.refreshInstances()
    toast.success(`已导入 ${v.id}，可在「当前文件夹」里启动`)
  } catch (e) {
    toast.error(`导入失败：${(e as Error).message}`)
  }
}

/** 重新扫描当前文件夹。 */
async function retryScan() {
  try {
    await store.scanFolder(store.selectedFolderId, true)
  } catch (e) {
    toast.error(`扫描失败：${(e as Error).message}`)
  }
}

watch(
  () => store.selectedFolderId,
  (id) => {
    const folder = store.gameFolders.find((f) => f.id === id)
    if (folder && folder.type !== 'current' && folder.path) {
      void store.scanFolder(id).catch(() => {})
    }
  },
  { immediate: true },
)

/** 点击实例卡片 → 选中该实例并返回启动页；版本设置走行尾齿轮按钮。 */
async function selectInstance(id: string) {
  await store.selectInstance(id)
  store.setView('home')
}

/** 空态里的「去下载页安装版本」入口（与首页主按钮一致）。 */
function goDownload() {
  store.setNav('download', 'original')
  store.setView('download')
}

/* ------------------------------ 运行状态（多开） ------------------------------ */

/** 该实例是否正在启动（内核窗口出现前的阶段）。 */
function isLaunching(id: string): boolean {
  const state = store.launchStateOf(id)
  return !!state && !state.done
}

/** 该实例的游戏进程是否在运行。 */
function isRunning(id: string): boolean {
  return store.runningInstances.some((r) => r.instanceId === id)
}

/** 该实例在跑的进程数（多开同一实例会有多个）。 */
function runningCount(id: string): number {
  return store.runningInstances.filter((r) => r.instanceId === id).length
}

/** 行内结束：启动中 → 取消启动；运行中 → 结束游戏进程（与首页同一个入口）。 */
async function stopInRow(instance: GameInstance) {
  const ok = await store.stopInstance(instance.id)
  if (ok) toast.success(`已结束 ${instance.name}`)
}

/* ------------------------------ 行尾操作 ------------------------------ */

/** 切换收藏（写回本地 KV，store 负责持久化与提示）。 */
async function toggleFavorite(instance: GameInstance) {
  await store.updateInstanceUi(instance.id, { favorite: !isFavorite(instance.id) })
}

/** 删除确认（二级锁）：行尾删除按钮先弹窗，确认后才真正删除。 */
const pendingDelete = ref<GameInstance | null>(null)
const deleting = ref(false)

function askDelete(instance: GameInstance) {
  pendingDelete.value = instance
}

async function confirmDelete() {
  const inst = pendingDelete.value
  if (!inst || deleting.value) return
  deleting.value = true
  try {
    await store.deleteInstance(inst.id)
    pendingDelete.value = null
    toast.success(`已删除 ${inst.name}`)
  } catch (e) {
    toast.error(`删除失败：${(e as Error).message}`)
  } finally {
    deleting.value = false
  }
}

/** 行尾设置按钮 → 该实例的「版本设置 → 版本概览」页。 */
function openSettings(instance: GameInstance) {
  store.openSubPage({ kind: 'instance', instanceId: instance.id, tab: 'overall' })
}
</script>

<template>
  <div class="page-view active sub-page">
    <!-- 当前文件夹：内核管理的实例 -->
    <template v-if="isCurrentFolder">
      <div v-if="store.instances.length === 0" class="empty-state">
        <AlxIcon name="info" :size="32" />
        <div>当前文件夹还没有实例：可以直接导入整合包，或去下载页安装一个版本</div>
        <div class="empty-actions">
          <button
            type="button"
            class="btn-download"
            :disabled="!!store.installing"
            @click="store.importModpack()"
          >
            导入整合包
          </button>
          <button type="button" class="btn-sub" @click="goDownload">去下载页安装版本</button>
        </div>
      </div>

      <!-- 人工分类筛选：只在有实例设置了分类时出现 -->
      <div
        v-if="store.instances.length > 0 && categoryFilterOptions.length > 0"
        class="instance-category-filter"
      >
        <button
          type="button"
          class="category-chip"
          :class="{ active: categoryFilter === 'all' }"
          @click="categoryFilter = 'all'"
        >
          全部分类
        </button>
        <button
          v-for="c in categoryFilterOptions"
          :key="c.value"
          type="button"
          class="category-chip"
          :class="{ active: categoryFilter === c.value }"
          @click="categoryFilter = c.value"
        >
          {{ c.label }}
        </button>
      </div>
      <div v-if="store.instances.length > 0 && filteredInstances.length === 0" class="empty-state">
        <AlxIcon name="info" :size="28" />
        <div>该分类下还没有版本</div>
      </div>

      <!-- 实例按加载器分组 -->
      <div
        v-for="g in instanceGroups"
        :key="g.key"
        class="version-card version-group"
        :class="{ open: isGroupOpen(g.key) }"
      >
        <button type="button" class="version-group-header" @click="toggleGroup(g.key)">
          <span>{{ g.title }}（{{ g.items.length }}）</span>
          <AlxIcon name="chevron-down" :size="18" class="version-group-chevron" />
        </button>
        <div class="version-group-body">
          <div class="version-group-inner" :inert="!isGroupOpen(g.key)">
            <div
              v-for="i in g.items"
              :key="i.id"
              class="list-item list-clickable"
              @click="selectInstance(i.id)"
            >
              <div class="item-left">
                <div class="item-icon">
                  <img
                    v-if="instanceIconSrc(i)"
                    :src="instanceIconSrc(i) || ''"
                    width="20"
                    height="20"
                    alt=""
                  />
                  <AlxIcon v-else :name="loaderIcon(i)" :size="20" />
                </div>
                <div class="item-info">
                  <div class="item-title">
                    {{ i.name }}
                    <span v-if="categoryLabel(i.id)" class="instance-cat-tag">{{ categoryLabel(i.id) }}</span>
                    <span v-if="isLaunching(i.id)" class="run-badge run-badge-launch">启动中</span>
                    <span v-else-if="isRunning(i.id)" class="run-badge">
                      游戏中{{ runningCount(i.id) > 1 ? ` ×${runningCount(i.id)}` : '' }}
                    </span>
                  </div>
                  <div class="item-desc" :title="instanceDesc(i)">{{ instanceDesc(i) }}</div>
                </div>
              </div>
              <div class="item-actions" @click.stop>
                <button
                  v-if="isLaunching(i.id) || isRunning(i.id)"
                  type="button"
                  class="item-action danger"
                  :title="isLaunching(i.id) ? '取消启动' : '结束游戏'"
                  @click="stopInRow(i)"
                >
                  <AlxIcon name="power" :size="16" />
                </button>
                <button
                  type="button"
                  class="item-action"
                  :class="{ active: isFavorite(i.id) }"
                  :title="isFavorite(i.id) ? '取消收藏' : '收藏'"
                  @click="toggleFavorite(i)"
                >
                  <AlxIcon :name="isFavorite(i.id) ? 'star-filled' : 'star'" :size="16" />
                </button>
                <button type="button" class="item-action" title="版本设置" @click="openSettings(i)">
                  <AlxIcon name="settings" :size="16" />
                </button>
                <button type="button" class="item-action danger" title="删除实例" @click="askDelete(i)">
                  <AlxIcon name="trash" :size="16" />
                </button>
              </div>
            </div>
            <div v-if="g.items.length === 0" class="version-group-empty">暂无实例</div>
          </div>
        </div>
      </div>
    </template>

    <!-- 外部文件夹：扫描 versions 目录得到的本地版本（只读） -->
    <template v-else>
      <div v-if="scanLoading && scannedVersions.length === 0" class="empty-state">
        <AlxIcon name="refresh" :size="32" class="spinning" />
        <div>正在扫描文件夹…</div>
      </div>

      <div v-else-if="scanError" class="empty-state">
        <AlxIcon name="info" :size="32" />
        <div>{{ scanError }}</div>
        <button type="button" class="btn-sub" @click="retryScan">重新扫描</button>
      </div>

      <div v-else-if="scannedVersions.length === 0" class="empty-state">
        <AlxIcon name="folder" :size="32" />
        <div>该文件夹下没有找到可用的 Minecraft 版本</div>
        <button type="button" class="btn-sub" @click="retryScan">重新扫描</button>
      </div>

      <template v-else>
        <div class="folder-hint">
          外部文件夹中的版本仅供查看，点击版本行可在资源管理器中打开版本目录。
        </div>

        <div
          v-for="g in scannedGroups"
          :key="'scan-' + g.key"
          class="version-card version-group"
          :class="{ open: isGroupOpen('scan-' + g.key) }"
        >
          <button
            type="button"
            class="version-group-header"
            @click="toggleGroup('scan-' + g.key)"
          >
            <span>{{ g.title }}（{{ g.items.length }}）</span>
            <AlxIcon name="chevron-down" :size="18" class="version-group-chevron" />
          </button>
          <div class="version-group-body">
            <div class="version-group-inner" :inert="!isGroupOpen('scan-' + g.key)">
              <div
                v-for="v in g.items"
                :key="v.path"
                class="list-item list-clickable"
                :title="v.path"
                @click="openScannedVersion(v)"
              >
                <div class="item-left">
                  <div class="item-icon">
                    <img
                      v-if="loaderIconUrl(normalizeLoader(v.loader))"
                      :src="loaderIconUrl(normalizeLoader(v.loader)) || ''"
                      width="20"
                      height="20"
                      alt=""
                    />
                    <AlxIcon v-else name="minecraft" :size="20" />
                  </div>
                  <div class="item-info">
                    <div class="item-title">{{ v.id }}</div>
                    <div class="item-desc">{{ scannedDesc(v) }}</div>
                  </div>
                </div>
                <div class="item-actions" @click.stop>
                  <button
                    type="button"
                    class="item-action"
                    title="导入为实例"
                    @click="importScannedVersion(v)"
                  >
                    <AlxIcon name="download" :size="16" />
                  </button>
                  <button
                    type="button"
                    class="item-action"
                    title="打开版本文件夹"
                    @click="openScannedVersion(v)"
                  >
                    <AlxIcon name="folder" :size="16" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>
    </template>

    <!-- 删除确认（二级锁） -->
    <AlxModal
      :open="pendingDelete !== null"
      title="删除实例"
      variant="danger"
      @close="pendingDelete = null"
    >      <p class="modal-note">
        确定要删除「{{ pendingDelete?.name }}」吗？该实例独占的版本文件夹（含存档、Mod、配置等全部文件）会一并删除，此操作不可撤销。
      </p>
      <template #actions>
        <button type="button" class="btn-sub" @click="pendingDelete = null">取消</button>
        <button type="button" class="btn-download" :disabled="deleting" @click="confirmDelete">
          删除
        </button>
      </template>
    </AlxModal>
  </div>
</template>

<style scoped>
/* 空态入口：导入整合包 / 去下载页 */
.empty-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  margin-top: 14px;
}
.empty-actions .btn-download,
.empty-actions .btn-sub {
  flex: 0 0 auto;
  padding: 0 18px;
}

/* 分类筛选条：紧凑胶囊，和版本列表同一套圆角语言 */
.instance-category-filter {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 0 0 12px 0;
}
.category-chip {
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--border-light);
  border-radius: 14px;
  background: transparent;
  color: var(--text-sub);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color var(--alx-dur-hover),
    border-color var(--alx-dur-hover),
    color var(--alx-dur-hover);
}
.category-chip:hover {
  background: var(--hover-bg);
  color: var(--text-main);
}
.category-chip.active {
  background: var(--text-main);
  border-color: var(--text-main);
  color: var(--bg-color);
  font-weight: 600;
}

/* 外部文件夹只读提示 */
.folder-hint {
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--icon-bg);
  color: var(--text-sub);
  font-size: 12px;
  line-height: 1.5;
}

/* 行尾操作：默认淡显，悬停整行时完全显形；已收藏的星标常显 */
.item-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  opacity: 0.45;
  transition: opacity var(--alx-dur-hover);
}
.list-item:hover .item-actions,
.item-actions:has(.active) {
  opacity: 1;
}
.item-action {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-sub);
  cursor: pointer;
  transition: background var(--alx-dur-hover), color var(--alx-dur-hover);
}
.item-action:hover {
  background: var(--icon-bg);
  color: var(--text-main);
}
.item-action.active {
  color: var(--text-main);
}
.item-action.danger:hover {
  color: #e5484d;
}

/* 运行态徽标：游戏中 = 实心绿点胶囊，启动中 = 描边胶囊（多开时每个实例各显各的） */
.run-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 6px;
  padding: 0 6px;
  height: 18px;
  border-radius: 9px;
  font-size: 11px;
  line-height: 1;
  vertical-align: 1px;
  color: #1a7f37;
  background: rgba(46, 160, 67, 0.14);
  border: 1px solid rgba(46, 160, 67, 0.35);
}
.run-badge::before {
  content: '';
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
}
.run-badge-launch {
  color: var(--text-sub);
  background: transparent;
  border-color: var(--border-light);
}
</style>
