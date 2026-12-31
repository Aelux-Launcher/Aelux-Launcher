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
  () => (KINDS.find((k) => k.key === props.tab)?.key ?? 'worlds'),
)
const current = computed(() => KINDS.find((k) => k.key === kind.value) ?? KINDS[0])

const instance = computed(() => store.bedrockInstances.find((i) => i.id === props.instanceId))

const items = computed<BedrockContentItem[]>(() => store.bedrockContentOf(props.instanceId, kind.value))

const query = ref('')
const rows = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return items.value
  return items.value.filter(
    (i) => i.name.toLowerCase().includes(q) || i.dirName.toLowerCase().includes(q),
  )
})

const loading = computed(() => store.bedrockContentLoading)
const importing = ref(false)

/** 读四类内容（数量徽标要一起显示，顺带把当前分段刷好）。 */
async function loadAll() {
  if (!props.instanceId) return
  // 直接打开这个地址时 store 里还没有实例清单，先补一次再读内容
  if (!store.bedrockInstances.some((i) => i.id === props.instanceId)) {
    await store.refreshBedrockInstances()
  }
  await store.refreshBedrockContentAll(props.instanceId)
}

async function reloadCurrent() {
  await store.refreshBedrockContent(props.instanceId, kind.value, true)
}

onMounted(loadAll)

watch(
  () => props.instanceId,
  async (id) => {
    query.value = ''
    if (!id) return
    await loadAll()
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
    <div v-if="!instance" class="empty-state">
      <AlxIcon name="alert-circle" :size="32" />
      <span>{{ t('bc.instanceMissing') }}</span>
    </div>

    <template v-else>
      <!-- 实例抬头：名字 + 版本，避免进了内容页不知道看的是哪个实例 -->
      <div class="bedrock-content-head">
        <span class="bedrock-content-name">{{ instance.name }}</span>
        <span class="bedrock-content-ver">{{ instance.version || t('bc.bedrockFallback') }}</span>
      </div>

      <!-- 搜索 + 工具行（与实例各管理页同一套版式） -->
      <div class="panel-toolbar">
        <AlxSearchBar v-model="query" :placeholder="t('bc.searchPlaceholder')" />
        <div class="panel-actions">
          <button type="button" class="btn-sub" :disabled="loading" @click="reloadCurrent">
            {{ t('common.refresh') }}
          </button>
          <button type="button" class="btn-sub" @click="openDir(kind)">{{ t('bc.openFolder') }}</button>
          <button type="button" class="btn-sub" :disabled="importing" @click="importFiles">
            {{ importing ? t('bc.importing') : t('bc.importLabel', { label: t(current.acceptLabel) }) }}
          </button>
        </div>
      </div>

      <SettingGroup class="bedrock-content-group" title="" :collapsible="false">
        <template #head>
          <div class="bedrock-content-kind">
            <AlxIcon :name="current.icon" :size="16" />
            <span>{{ t(current.label) }}</span>
            <span class="bedrock-content-count">{{ t('bc.itemCount', { n: rows.length }) }}</span>
          </div>
        </template>

        <div v-if="rows.length === 0" class="empty-state">
          <AlxIcon :name="current.icon" :size="32" />
          <span>{{ loading ? t('bc.reading') : t(current.empty) }}</span>
        </div>

        <template v-else>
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

            <div class="mod-row-actions">
              <button
                v-if="item.kind === 'mods'"
                type="button"
                class="icon-btn"
                :title="item.enabled ? t('bc.disableHint') : t('bc.enableHint')"
                @click.stop="toggleEnabled(item)"
              >
                <AlxIcon :name="item.enabled ? 'power' : 'check'" :size="16" />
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
        </template>
      </SettingGroup>
    </template>
  </div>
</template>

<style scoped>
.bedrock-content-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 12px;
  min-width: 0;
}

.bedrock-content-name {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-main);
}

.bedrock-content-ver {
  font-size: 12px;
  color: var(--text-sub);
}

.bedrock-content-group :deep(.setting-group-body) > .resource-item + .resource-item {
  margin-top: 8px;
}

/* 卡片头：当前这一类 + 条数（切换交给左侧栏，页内不再重复一排分段按钮） */
.bedrock-content-kind {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-sub);
}

.bedrock-content-count {
  color: var(--text-sub);
  opacity: 0.75;
}
</style>
