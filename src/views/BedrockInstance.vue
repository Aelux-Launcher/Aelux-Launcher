<script setup lang="ts">
/**
 * 基岩版实例内容页（世界 / 资源包 / 行为包 / 模组）。
 *
 * 四类内容的目录布局由内核 `bedrock_content` 定义，都在实例目录里：
 *   minecraftWorlds/                   世界
 *   games/com.mojang/resource_packs/   资源包
 *   games/com.mojang/behavior_packs/   行为包
 *   mods/                              .mcmod 解包产物
 * 页面只做「列出来 + 导入 / 删除 / 启停 / 打开目录」，读写全在内核。
 * 版式对齐 Java 版的实例内容面板：加载用挥镐动画、仅加载/空态撑满剩余高度、
 * 空态给出「去下载 / 从文件导入 / 打开文件夹」指引。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useAppStore } from '../stores/app'
import { toast } from '../lib/toast'
import { confirmDialog } from '../lib/dialog'
import { t } from '../lib/i18n'
import { openDialog } from '../lib/dialogs'
import type { BedrockContentItem, BedrockContentKind } from '../lib/types'
import AlxIcon from '../components/AlxIcon.vue'
import AlxSearchBar from '../components/AlxSearchBar.vue'
import PickLoader from '../components/PickLoader.vue'
import SettingGroup from '../components/SettingGroup.vue'
import { formatContentSize, formatModifiedAgo } from './instanceMeta'

const props = defineProps<{ instanceId: string; tab: string }>()

const store = useAppStore()

/** 分段定义：key 与内核的 kind 白名单一致。 */
const KINDS: Array<{
  key: BedrockContentKind
  label: string
  icon: string
  /** 空态说明：这一栏收什么、从哪来 */
  empty: string
  /** 导入对话框的扩展名 */
  extensions: string[]
  acceptLabel: string
}> = [
  {
    key: 'worlds',
    label: 'bc.tabWorlds',
    icon: 'globe',
    empty: 'bc.emptyWorlds',
    extensions: ['mcworld', 'mctemplate'],
    acceptLabel: 'bc.acceptWorlds',
  },
  {
    key: 'resourcepacks',
    label: 'bc.tabResourcePacks',
    icon: 'image',
    empty: 'bc.emptyResourcePacks',
    extensions: ['mcpack', 'mcaddon'],
    acceptLabel: 'bc.acceptResourcePacks',
  },
  {
    key: 'behaviorpacks',
    label: 'bc.tabBehaviorPacks',
    icon: 'puzzle',
    empty: 'bc.emptyBehaviorPacks',
    extensions: ['mcpack', 'mcaddon'],
    acceptLabel: 'bc.acceptBehaviorPacks',
  },
  {
    key: 'mods',
    label: 'bc.tabMods',
    icon: 'package',
    empty: 'bc.emptyMods',
    extensions: ['mcmod'],
    acceptLabel: 'bc.acceptMods',
  },
]

const kind = computed<BedrockContentKind>(
  () => KINDS.find((k) => k.key === props.tab)?.key ?? 'worlds',
)
const current = computed(() => KINDS.find((k) => k.key === kind.value) ?? KINDS[0])

const instance = computed(() => store.bedrockInstances.find((i) => i.id === props.instanceId))

const items = computed<BedrockContentItem[]>(() => store.bedrockContentOf(props.instanceId, kind.value))

/** 正在读取本地内容清单（首帧即加载态，避免先闪空态再出挥镐动画）。 */
const loading = ref(true)
let loadSeq = 0

const query = ref('')
const rows = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return items.value
  return items.value.filter(
    (i) => i.name.toLowerCase().includes(q) || i.dirName.toLowerCase().includes(q),
  )
})

const importing = ref(false)

/** 读四类内容（数量徽标要一起显示，顺带把当前分段刷好）；读完淡入列表。 */
async function loadAll(opts: { minMs?: number } = {}) {
  if (!props.instanceId) return
  const seq = ++loadSeq
  const started = performance.now()
  loading.value = true
  try {
    // 直接打开这个地址时 store 里还没有实例清单，先补一次再读内容
    if (!store.bedrockInstances.some((i) => i.id === props.instanceId)) {
      await store.refreshBedrockInstances()
    }
    await store.refreshBedrockContentAll(props.instanceId)
  } finally {
    const remain = (opts.minMs ?? 0) - (performance.now() - started)
    if (remain > 0) await new Promise((resolve) => setTimeout(resolve, remain))
    if (seq === loadSeq) loading.value = false
  }
}

/** 这一类内容在下载页对应的分类（模组没有线上分类，就不给下载入口）。 */
const BEDROCK_DL_CAT: Partial<Record<BedrockContentKind, string>> = {
  worlds: 'bc-world',
  resourcepacks: 'bc-resourcepack',
  behaviorpacks: 'bc-behaviorpack',
}
const downloadCat = computed(() => BEDROCK_DL_CAT[kind.value] ?? '')

function goDownload() {
  if (downloadCat.value) void store.routerPush(`/download/${downloadCat.value}`)
}

onMounted(() => void loadAll({ minMs: 420 }))

watch(
  () => props.tab,
  () => {
    query.value = ''
  },
)

watch(
  () => props.instanceId,
  async (id) => {
    query.value = ''
    if (!id) return
    await loadAll({ minMs: 420 })
  },
)

/* ------------------------------ 导入 ------------------------------ */

async function importFiles() {
  if (importing.value) return
  const picked = await openDialog({
    multiple: true,
    filters: [{ name: current.value.acceptLabel, extensions: current.value.extensions }],
  })
  const files = Array.isArray(picked) ? picked : picked ? [picked] : []
  if (files.length === 0) return
  importing.value = true
  try {
    let done = 0
    for (const file of files) {
      try {
        const added = await store.importBedrockContent(props.instanceId, file)
        done += added.length
      } catch (e) {
        toast.warning(t('bc.importFailed', { error: (e as Error).message }))
      }
    }
    if (done > 0) toast.success(t('bc.importedCount', { n: done }))
  } finally {
    importing.value = false
  }
}

/* ------------------------------ 行内操作 ------------------------------ */

async function toggleEnabled(item: BedrockContentItem) {
  try {
    await store.setBedrockContentEnabled(props.instanceId, item.dirName, !item.enabled)
  } catch (e) {
    toast.error(t('bc.toggleFailed', { error: (e as Error).message }))
  }
}

async function remove(item: BedrockContentItem) {
  const ok = await confirmDialog({
    title: t('bc.deleteContentTitle'),
    message: t('bc.deleteContentMessage', { name: item.name, path: item.path }),
    confirmText: t('bc.delete'),
    danger: true,
  })
  if (!ok) return
  try {
    await store.deleteBedrockContent(props.instanceId, kind.value, item.dirName)
    toast.success(t('bc.deleted', { name: item.name }))
  } catch (e) {
    toast.error(t('bc.deleteFailed', { error: (e as Error).message }))
  }
}

async function openDir(which: BedrockContentKind) {
  try {
    await store.openBedrockContentDir(props.instanceId, which)
  } catch (e) {
    toast.error(t('bc.openFolderFailed', { error: (e as Error).message }))
  }
}

/** 副信息：包版本、世界目录名这类补充，和名字重复时不重复显示。 */
function subText(item: BedrockContentItem): string {
  const bare = item.dirName.replace(/\.disabled$/, '')
  if (item.detail && item.detail !== item.name) return item.detail
  return bare === item.name ? '' : bare
}
</script>

<template>
  <div class="page-view active sub-page instance-page">
    <!-- 实例不存在（可能已被删除） -->
    <div v-if="!instance" class="empty-state bedrock-empty-page">
      <div class="empty-state-icon">
        <AlxIcon name="alert-circle" :size="28" />
      </div>
      <div class="empty-title">{{ t('bc.instanceMissing') }}</div>
      <div class="empty-actions">
        <button type="button" class="btn-sub" @click="store.openSubPage({ kind: 'bedrockSelect' })">
          {{ t('bc.groupInstances') }}
        </button>
      </div>
    </div>

    <template v-else>
      <!-- 搜索 + 工具行（与 Java 版模组/世界管理同一套版式） -->
      <div class="panel-toolbar">
        <AlxSearchBar v-model="query" :placeholder="t('bc.searchPlaceholder')" />
        <div class="panel-actions">
          <button type="button" class="btn-sub" @click="openDir(kind)">{{ t('bc.openFolder') }}</button>
          <button type="button" class="btn-sub" :disabled="importing" @click="importFiles">
            {{ importing ? t('bc.importing') : t('bc.importLabel', { label: t(current.acceptLabel) }) }}
          </button>
          <button v-if="downloadCat" type="button" class="btn-sub" @click="goDownload">
            {{ t('bc.downloadContent') }}
          </button>
        </div>
      </div>

      <!-- 内容列表：标题就是当前这一类，右侧是条数 -->
      <SettingGroup
        class="panel-fill-group mod-list-group"
        :class="{ 'is-stateful': loading || rows.length === 0 }"
        :title="t(current.label)"
        :collapsible="false"
        :extra="t('bc.itemCount', { n: rows.length })"
      >
        <Transition name="panel-swap" mode="out-in">
          <PickLoader
            v-if="loading"
            key="loading"
            class="panel-state"
            :text="t('bc.reading')"
            :size="56"
          />
          <div v-else-if="rows.length === 0" key="empty" class="panel-state empty-state">
            <template v-if="items.length === 0">
              <AlxIcon :name="current.icon" :size="32" />
              <div class="panel-empty-title">{{ t(current.empty) }}</div>
              <div class="panel-empty-desc">
                {{ downloadCat ? t('bc.emptyGuideOnline') : t('bc.emptyGuideLocal') }}
              </div>
              <div class="panel-empty-actions">
                <button v-if="downloadCat" type="button" class="btn-download" @click="goDownload">
                  {{ t('bc.downloadContent') }}
                </button>
                <button type="button" class="btn-sub" :disabled="importing" @click="importFiles">
                  {{ t('bc.importFromFile') }}
                </button>
                <button type="button" class="btn-sub" @click="openDir(kind)">{{ t('bc.openFolder') }}</button>
              </div>
            </template>
            <template v-else>
              <AlxIcon name="search" :size="32" />
              <div class="panel-empty-title">{{ t('bc.noMatch') }}</div>
              <div class="panel-empty-actions">
                <button type="button" class="btn-sub" @click="query = ''">{{ t('bc.clearSearch') }}</button>
              </div>
            </template>
          </div>
          <div v-else key="list" class="panel-list mod-list-body">
            <article
              v-for="item in rows"
              :key="item.dirName"
              class="resource-item mod-row"
              :class="{ 'mod-disabled': item.kind === 'mods' && !item.enabled }"
            >
              <div class="resource-item-icon">
                <img
                  v-if="item.icon"
                  class="resource-item-img"
                  :src="item.icon"
                  alt=""
                  aria-hidden="true"
                  draggable="false"
                />
                <AlxIcon v-else :name="current.icon" :size="26" />
              </div>

              <div class="resource-item-main">
                <span class="resource-item-title">
                  <span class="resource-title-primary">{{ item.name }}</span>
                </span>
                <div v-if="subText(item)" class="resource-item-sub">
                  <span class="resource-item-desc">{{ subText(item) }}</span>
                </div>
                <div class="resource-item-meta">
                  <span class="resource-meta-item">
                    <AlxIcon name="clock" :size="12" />{{ formatModifiedAgo(item.modifiedSecs) }}
                  </span>
                  <span class="resource-meta-item">
                    <AlxIcon name="download" :size="12" />{{ formatContentSize(item.sizeBytes) }}
                  </span>
                  <span
                    v-if="item.kind === 'mods' && !item.enabled"
                    class="resource-meta-item mod-disabled-tag"
                  >
                    {{ t('bc.disabled') }}
                  </span>
                </div>
              </div>

              <!-- 行末操作：hover 淡入，与 Java 版模组行同一套图标 -->
              <div class="mod-row-actions">
                <button
                  v-if="item.kind === 'mods'"
                  type="button"
                  class="icon-btn"
                  :title="item.enabled ? t('bc.disableHint') : t('bc.enableHint')"
                  @click.stop="toggleEnabled(item)"
                >
                  <AlxIcon :name="item.enabled ? 'minus' : 'check'" :size="16" />
                </button>
                <button
                  type="button"
                  class="icon-btn"
                  :title="t('bc.openLocation')"
                  @click.stop="openDir(kind)"
                >
                  <AlxIcon name="folder" :size="16" />
                </button>
                <button
                  type="button"
                  class="icon-btn mod-remove"
                  :title="t('bc.delete')"
                  @click.stop="remove(item)"
                >
                  <AlxIcon name="trash" :size="16" />
                </button>
              </div>
            </article>
          </div>
        </Transition>
      </SettingGroup>
    </template>
  </div>
</template>

<style scoped>
/* 行间距与行末操作样式统一走 theme.css 的 .mod-list-group / .mod-row */
</style>
