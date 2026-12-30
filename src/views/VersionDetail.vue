<script setup lang="ts">
/**
 * 版本详情页（副页面，原版下载二级页）：
 *   顶部卡片 = 返回 + 版本图标 + 版本号；下方加载器行（可展开看版本列表）；
 *   底部「开始下载」执行原版安装（任务进度见任务管理页）。
 * 不做「已安装」禁用：同版本可反复下载，最多是命名问题。
 * props 由 App.vue 的舞台层按路由参数注入。
 */
import { computed, ref } from 'vue'
import { useAppStore } from '../stores/app'
import { toast } from '../lib/toast'
import { call } from '../lib/bridge'
import AlxIcon from '../components/AlxIcon.vue'
import { loaderIconUrl } from '../lib/loaderIcons'
import { versionIconKey, versionRowIcon } from '../lib/versionIcons'

const props = defineProps<{ versionId: string }>()

const store = useAppStore()

/** 当前版本的清单条目（用于取 kind；未加载到清单时按版本号兜底）。 */
const versionEntry = computed(() => store.versions.find((v) => v.id === props.versionId))

/** 未选加载器时的版本分类图标：正式版 / 快照 / 远古 / 愚人节。 */
const versionIconSrc = computed(() =>
  versionRowIcon(versionIconKey(props.versionId, versionEntry.value?.kind)),
)

/** 顶部图标：优先跟随已选加载器，未选加载器时按版本分类（远古版显示远古图标）。 */
const heroIcon = computed(() => {
  const loader = primarySelection.value ?? (selectedVersions.value.optifine ? 'optifine' : '')
  return (loader && loaderIconUrl(loader)) || versionIconSrc.value
})

/** 可叠加的加载器（有品牌图标则用位图，缺素材回退内置矢量图标）。 */
const LOADERS = [
  { key: 'forge', name: 'Forge', icon: 'forge', img: loaderIconUrl('forge') },
  { key: 'neoforge', name: 'NeoForge', icon: 'neoforge', img: loaderIconUrl('neoforge') },
  { key: 'fabric', name: 'Fabric', icon: 'fabric', img: loaderIconUrl('fabric') },
  { key: 'quilt', name: 'Quilt', icon: 'quilt', img: loaderIconUrl('quilt') },
  { key: 'optifine', name: 'OptiFine', icon: 'optifine', img: loaderIconUrl('optifine') },
] as const

type LoaderKey = (typeof LOADERS)[number]['key']

/** 展开状态（点击加载器行展开其版本列表）。 */
const expandedLoaders = ref(new Set<string>())
const selectedVersions = ref<Partial<Record<LoaderKey, string>>>({})
/** 前置 API（Fabric API / QSL）的选中版本；空 = 不安装。 */
const modApiSelection = ref<Partial<Record<'fabric' | 'quilt', string>>>({})
const expandedModApi = ref(new Set<string>())

type PrimaryLoaderKey = Exclude<LoaderKey, 'optifine'>

const primarySelection = computed(() =>
  (['forge', 'neoforge', 'fabric', 'quilt'] as PrimaryLoaderKey[]).find((key) => selectedVersions.value[key]),
)

/** OptiFine 仅在较早版本的安装流程中展示；高版本统一标记为不可添加。 */
const optiFineSupported = computed(() => {
  const [major, minor] = props.versionId.split('.').map(Number)
  return major === 1 && Number.isFinite(minor) && minor <= 16
})

/** 加载器显示名（包名后缀用正式写法）。 */
const LOADER_NAMES: Record<LoaderKey, string> = {
  forge: 'Forge',
  neoforge: 'NeoForge',
  fabric: 'Fabric',
  quilt: 'Quilt',
  optifine: 'OptiFine',
}

/**
 * 包名 = 版本号-加载器_加载器版本（如 `1.21.4-Forge_54.1.17`，Fabric 为 `26.3-Fabric_0.20.1`）。
 * 未选加载器时就是纯版本号；该名字同时作为实例 / 文件夹名。
 */
const packageName = computed(() => {
  const parts: string[] = [props.versionId]
  const primary = primarySelection.value
  const primaryVersion = primary ? selectedVersions.value[primary] : undefined
  if (primary && primaryVersion) parts.push(`${LOADER_NAMES[primary]}_${primaryVersion}`)
  const optifineVersion = selectedVersions.value.optifine
  if (optifineVersion) parts.push(`OptiFine_${optifineVersion}`)
  return parts.join('-')
})

function isUnavailable(key: LoaderKey): boolean {
  if (key === 'optifine') return !optiFineSupported.value
  return Boolean(primarySelection.value && primarySelection.value !== key)
}

/** 该加载器组的加载状态（store 缓存按 `loader:mcVersion` 维度）。 */
function loaderState(key: LoaderKey) {
  return store.loaderVersions[`${key}:${props.versionId}`]
}

function toggleLoader(key: LoaderKey) {
  if (isUnavailable(key)) return
  const s = expandedLoaders.value
  if (s.has(key)) {
    s.delete(key)
  } else {
    s.add(key)
    void store.loadLoaderVersions(key, props.versionId)
  }
}

/** 加载器行右侧提示文案。 */
function loaderHint(key: LoaderKey): string {
  const selected = selectedVersions.value[key]
  if (selected) return selected
  if (isUnavailable(key)) return key === 'optifine' ? '此版本不建议使用' : '与已选加载器不兼容'
  const st = loaderState(key)
  if (!st) return '可以添加'
  if (st.loading) return '加载中…'
  if (st.error) return '加载失败'
  return '可以添加'
}

/** 点击版本行即完成选择；Forge / NeoForge / Fabric 互斥。 */
function selectLoaderVersion(loader: LoaderKey, version: string) {
  if (isUnavailable(loader)) return
  const next = { ...selectedVersions.value, [loader]: version }
  if (loader !== 'optifine') {
    for (const primary of ['forge', 'neoforge', 'fabric', 'quilt'] as PrimaryLoaderKey[]) {
      if (primary !== loader) delete next[primary]
    }
    // 切换主加载器时，前置 API 选择随旧加载器一起清空
    modApiSelection.value = {}
    expandedModApi.value = new Set()
  }
  selectedVersions.value = next
  expandedLoaders.value = new Set()
  if (hasModApi(loader)) void ensureModApi(loader)
}

function clearLoader(loader: LoaderKey) {
  const next = { ...selectedVersions.value }
  delete next[loader]
  selectedVersions.value = next
  const apiNext = { ...modApiSelection.value }
  delete apiNext[loader as 'fabric' | 'quilt']
  modApiSelection.value = apiNext
  expandedModApi.value = new Set()
}

function hasModApi(loader: LoaderKey): loader is 'fabric' | 'quilt' {
  return loader === 'fabric' || loader === 'quilt'
}

function apiLabel(loader: LoaderKey) {
  return loader === 'fabric' ? 'Fabric API' : 'QSL/QFAPI'
}

/** 前置 API 在 Modrinth 的项目键。 */
function modApiKey(loader: 'fabric' | 'quilt'): 'fabric-api' | 'qsl' {
  return loader === 'fabric' ? 'fabric-api' : 'qsl'
}

function modApiState(loader: LoaderKey) {
  if (!hasModApi(loader)) return undefined
  return store.modApiVersions[`${modApiKey(loader)}:${props.versionId}`]
}

/** 展开前置 API 列表；首次自动选中当前支持的最新版本（内核已按新→旧排序）。 */
async function ensureModApi(loader: LoaderKey) {
  if (!hasModApi(loader)) return
  await store.loadModApiVersions(modApiKey(loader), props.versionId)
  // 等待期间用户可能已取消该加载器：只在加载器仍被选中时补默认选择。
  if (!selectedVersions.value[loader] || modApiSelection.value[loader]) return
  const latest = modApiState(loader)?.versions[0]
  if (latest) modApiSelection.value = { ...modApiSelection.value, [loader]: latest }
}

function toggleModApi(loader: LoaderKey) {
  if (!hasModApi(loader)) return
  const s = expandedModApi.value
  if (s.has(loader)) {
    s.delete(loader)
  } else {
    s.add(loader)
    void ensureModApi(loader)
  }
}

/** 前置 API 行右侧提示：展示实际选中的版本，而不是「自动」。 */
function apiHint(loader: LoaderKey) {
  const selected = hasModApi(loader) ? modApiSelection.value[loader] : undefined
  if (selected) return selected
  const st = modApiState(loader)
  if (!st) return '可以添加'
  if (st.loading) return '加载中…'
  if (st.error) return '加载失败'
  if (st.versions.length === 0) return '暂无可用版本'
  return '可以添加'
}

function isModApiSelected(loader: LoaderKey) {
  return hasModApi(loader) && !!modApiSelection.value[loader]
}

function isModApiVersion(loader: LoaderKey, version: string) {
  return hasModApi(loader) && modApiSelection.value[loader] === version
}

function selectModApiVersion(loader: LoaderKey, version: string) {
  if (!hasModApi(loader)) return
  modApiSelection.value = { ...modApiSelection.value, [loader]: version }
  expandedModApi.value = new Set()
}

/** 点 X = 不安装。 */
function clearModApi(loader: LoaderKey) {
  if (!hasModApi(loader)) return
  const next = { ...modApiSelection.value }
  delete next[loader]
  modApiSelection.value = next
  expandedModApi.value = new Set()
}

function openLoaderChangelog(loader: LoaderKey) {
  const urls: Record<LoaderKey, string> = {
    forge: 'https://files.minecraftforge.net/',
    neoforge: 'https://neoforged.net/',
    fabric: 'https://fabricmc.net/develop/',
    quilt: 'https://quiltmc.org/',
    optifine: 'https://optifine.net/changelog',
  }
  void call('open_external', { url: urls[loader] }).catch(() => toast.error('无法打开更新日志'))
}

/** 本页版本自己的下载状态：只有「这一个版本」在下载时才显示下载中，别的版本在下载不影响本页。 */
const installingThis = computed(() => store.installing === props.versionId)
const queuedThis = computed(() => store.queuedVersionIds.includes(props.versionId))
const queuePosition = computed(() => {
  const idx = store.queuedVersionIds.indexOf(props.versionId)
  return idx < 0 ? 0 : idx + 1
})

function goBack() {
  store.pageBack()
}

/** 开始下载：加入安装队列（同版本不会重复入队），并立即回到首页。 */
/** 另存为：保存该版本的客户端 jar（加载器版本自动取底层原版 jar）。 */
async function saveClientJar() {
  try {
    const path = await store.saveVersionClient(props.versionId)
    if (path) toast.success(`客户端已保存到 ${path}`)
  } catch (e) {
    toast.error(`另存为失败：${(e as Error).message}`)
  }
}

function startDownload() {
  if (installingThis.value || queuedThis.value) return
  const primary = primarySelection.value
  const loader = primary ?? (selectedVersions.value.optifine ? 'optifine' : 'vanilla')
  const loaderVersion = primary
    ? selectedVersions.value[primary]
    : selectedVersions.value.optifine
  const modApi =
    (loader === 'fabric' || loader === 'quilt') && modApiSelection.value[loader]
      ? {
          api: modApiKey(loader),
          version: modApiSelection.value[loader],
        }
      : undefined
  const name = packageName.value
  const res = store.enqueueInstall(props.versionId, { name, loader, loaderVersion, modApi })
  if (res.status === 'duplicate') {
    toast.info(`${name} 已在下载队列中（第 ${res.position} 位）`)
  } else if (res.status === 'running') {
    if (store.installQueueLength > 0) toast.info(`已开始下载 ${name}，队列中还排着 ${store.installQueueLength} 个`)
    else toast.success(`开始下载 ${name}`)
  } else {
    toast.success(`已将 ${name} 加入下载队列（第 ${res.position} 位）`)
  }
  store.setView('home')
}
</script>

<template>
  <div class="page-view active sub-page version-detail-page">
    <!-- 可滚动内容与固定操作区分离：展开大量版本时，主按钮始终可见。 -->
    <div class="version-detail-scroll">
      <!-- 顶部：返回 + 版本号 -->
      <div class="version-hero">
        <button type="button" class="icon-btn" title="返回" @click="goBack">
          <AlxIcon name="arrow-left" :size="18" />
        </button>
        <div class="item-icon">
          <img :src="heroIcon" width="24" height="24" alt="" />
        </div>
        <div class="version-hero-name">{{ packageName }}</div>
      </div>

      <!-- 加载器列表（可展开） -->
      <template v-for="l in LOADERS" :key="l.key">
        <div
          class="loader-group"
          :class="{
            open: expandedLoaders.has(l.key),
            selected: !!selectedVersions[l.key],
            unavailable: isUnavailable(l.key),
            'has-mod-api': hasModApi(l.key) && !!selectedVersions[l.key],
          }"
        >
          <button type="button" class="loader-item" :disabled="isUnavailable(l.key)" @click="toggleLoader(l.key)">
            <img v-if="l.img" :src="l.img" width="22" height="22" class="loader-brand-icon" alt="" />
            <AlxIcon v-else :name="l.icon" :size="22" class="loader-brand-icon" />
            <span class="loader-name">{{ l.name }}</span>
            <span class="loader-hint">{{ loaderHint(l.key) }}</span>
            <AlxIcon
              v-if="selectedVersions[l.key]"
              name="x"
              :size="18"
              class="loader-cancel-icon"
              title="取消选择"
              @click.stop="clearLoader(l.key)"
            />
            <AlxIcon name="chevron-right" :size="18" class="loader-chevron" />
          </button>
          <div class="loader-expand">
            <div class="loader-expand-inner" :inert="!expandedLoaders.has(l.key)">
              <div v-if="loaderState(l.key)?.loading" class="loading-hint">正在获取版本列表…</div>
              <div v-else-if="loaderState(l.key)?.error" class="loader-expand-empty">
                加载失败：{{ loaderState(l.key)?.error }}
              </div>
              <div v-else-if="(loaderState(l.key)?.versions.length ?? 0) === 0" class="loader-expand-empty">
                暂无可用的{{ l.name }}版本
              </div>
              <template v-else>
                <div
                  v-for="lv in loaderState(l.key)?.versions"
                  :key="lv"
                  :class="['list-item', 'loader-version-row', selectedVersions[l.key] === lv && 'selected']"
                  role="button"
                  tabindex="0"
                  @click="selectLoaderVersion(l.key, lv)"
                  @keydown.enter="selectLoaderVersion(l.key, lv)"
                >
                  <div class="item-info">
                    <img v-if="l.img" :src="l.img" width="22" height="22" class="loader-version-icon" alt="" />
                    <AlxIcon v-else :name="l.icon" :size="22" class="loader-version-icon" />
                    <div class="item-title">{{ lv }}</div>
                  </div>
                  <div class="loader-row-actions">
                    <button type="button" class="icon-btn" title="更新日志" @click.stop="openLoaderChangelog(l.key)">
                      <AlxIcon name="info" :size="16" />
                    </button>
                  </div>
                </div>
              </template>
            </div>
          </div>
        </div>

        <!-- 前置 API：与加载器行同尺寸，点开同样是版本下拉 -->
        <div
          v-if="hasModApi(l.key) && selectedVersions[l.key]"
          class="loader-group mod-api-group"
          :class="{ open: expandedModApi.has(l.key), selected: isModApiSelected(l.key) }"
        >
          <button type="button" class="loader-item" @click="toggleModApi(l.key)">
            <img v-if="l.img" :src="l.img" width="22" height="22" class="loader-brand-icon" alt="" />
            <AlxIcon v-else :name="l.icon" :size="22" class="loader-brand-icon" />
            <span class="loader-name">{{ apiLabel(l.key) }}</span>
            <span class="loader-hint">{{ apiHint(l.key) }}</span>
            <AlxIcon
              v-if="isModApiSelected(l.key)"
              name="x"
              :size="18"
              class="loader-cancel-icon"
              title="不安装"
              @click.stop="clearModApi(l.key)"
            />
            <AlxIcon name="chevron-right" :size="18" class="loader-chevron" />
          </button>
          <div class="loader-expand">
            <div class="loader-expand-inner" :inert="!expandedModApi.has(l.key)">
              <div v-if="modApiState(l.key)?.loading" class="loading-hint">正在获取版本列表…</div>
              <div v-else-if="modApiState(l.key)?.error" class="loader-expand-empty">
                加载失败：{{ modApiState(l.key)?.error }}
              </div>
              <div v-else-if="(modApiState(l.key)?.versions.length ?? 0) === 0" class="loader-expand-empty">
                暂无可用的{{ apiLabel(l.key) }}版本
              </div>
              <template v-else>
                <div
                  v-for="av in modApiState(l.key)?.versions"
                  :key="av"
                  :class="['list-item', 'loader-version-row', isModApiVersion(l.key, av) && 'selected']"
                  role="button"
                  tabindex="0"
                  @click="selectModApiVersion(l.key, av)"
                  @keydown.enter="selectModApiVersion(l.key, av)"
                >
                  <div class="item-info">
                    <img v-if="l.img" :src="l.img" width="19" height="19" class="loader-version-icon" alt="" />
                    <AlxIcon v-else :name="l.icon" :size="19" class="loader-version-icon" />
                    <div class="item-title">{{ av }}</div>
                  </div>
                </div>
              </template>
            </div>
          </div>
        </div>
      </template>
    </div>

    <!-- 底部动作 -->
    <div class="version-actions">
      <button type="button" class="version-save-btn" title="把该版本的客户端 jar 另存到指定位置" @click="saveClientJar">
        <AlxIcon name="folder" :size="18" />
        另存为
      </button>
      <button
        type="button"
        class="version-start-btn"
        :disabled="installingThis || queuedThis"
        @click="startDownload"
      >
        <AlxIcon name="download" :size="18" />
        {{
          installingThis
            ? '下载中…'
            : queuedThis
              ? `排队中（第 ${queuePosition} 位）`
              : store.installing
                ? '加入下载队列'
                : '开始下载'
        }}
      </button>
    </div>
  </div>
</template>
