<script setup lang="ts">
/**
 * 资源包管理：搜索 + 工具行 + 启用开关的资源包列表。
 *
 * 清单来自内核 `list_content`（resourcepacks 目录 + pack.mcmeta 解析），
 * 启用状态通过 `.disabled` 后缀落到磁盘，删除与导入都会真实操作文件。
 */
import { computed, ref, watch } from 'vue'
import { useAppStore } from '../../stores/app'
import { toast } from '../../lib/toast'
import { openDialog } from '../../lib/dialogs'
import type { GameInstance } from '../../lib/types'
import AlxIcon from '../../components/AlxIcon.vue'
import AlxModal from '../../components/AlxModal.vue'
import AlxSearchBar from '../../components/AlxSearchBar.vue'
import AlxToggle from '../../components/AlxToggle.vue'
import PickLoader from '../../components/PickLoader.vue'
import SettingGroup from '../../components/SettingGroup.vue'
import {
  deleteLocalContent,
  formatContentSize,
  formatModifiedAgo,
  importLocalContent,
  loadLocalContent,
  openFolderInExplorer,
  resolveInstanceDir,
  setContentEnabled,
  type LocalContent,
} from '../instanceMeta'

const props = defineProps<{ instance: GameInstance }>()

const store = useAppStore()

const packs = ref<LocalContent[]>([])
const query = ref('')
/** 待删除资源包（删除走弹窗确认）。 */
const removeTarget = ref<LocalContent | null>(null)
/** 正在读取本地资源包（显示挥镐加载动画）。 */
const loading = ref(false)
let loadSeq = 0

/**
 * 读取实例的 resourcepacks 目录。
 * 进入 / 切换实例时至少露出一次挥镐动画（minMs），读完淡入列表；
 * 自己操作后的静默刷新（silent）直接换内容，不闪加载态。
 */
async function loadPacks(opts: { minMs?: number; silent?: boolean } = {}) {
  const { minMs = 0, silent = false } = opts
  const seq = ++loadSeq
  const started = performance.now()
  if (!silent) loading.value = true
  let list: LocalContent[] = []
  let failed: unknown = null
  try {
    list = await loadLocalContent(props.instance.id, 'resourcepacks')
  } catch (e) {
    failed = e
  }
  const remain = minMs - (performance.now() - started)
  if (remain > 0) await new Promise((resolve) => setTimeout(resolve, remain))
  if (seq !== loadSeq) return
  if (failed) {
    packs.value = []
    toast.warning(`读取资源包列表失败：${(failed as Error).message}`)
  } else {
    packs.value = list
  }
  if (!silent) loading.value = false
}

watch(
  () => props.instance.id,
  async () => {
    await loadPacks({ minMs: 420 })
  },
  { immediate: true },
)

// 侧栏「刷新」：重新读取资源包清单。
watch(
  () => store.instanceReloads.resourcepack ?? 0,
  async (tick) => {
    if (!tick) return
    query.value = ''
    removeTarget.value = null
    await loadPacks({ minMs: 260 })
  },
)

/** 过滤后的资源包列表。 */
const rows = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  return packs.value.filter(
    (p) =>
      !keyword ||
      p.name.toLowerCase().includes(keyword) ||
      p.fileName.toLowerCase().includes(keyword) ||
      (p.description ?? '').toLowerCase().includes(keyword),
  )
})

/** 已启用数量。 */
const enabledCount = computed(() => packs.value.filter((p) => p.enabled).length)

/** 启用 / 禁用（`.disabled` 重命名）。 */
async function togglePack(pack: LocalContent) {
  const next = !pack.enabled
  try {
    await setContentEnabled(props.instance.id, 'resourcepacks', pack.fileName, next)
    pack.enabled = next
  } catch (e) {
    toast.warning(`操作失败：${(e as Error).message}`)
  }
}

/** 删除资源包文件。 */
async function confirmRemove() {
  const target = removeTarget.value
  if (!target) return
  try {
    await deleteLocalContent(props.instance.id, 'resourcepacks', target.fileName)
    await loadPacks({ silent: true })
    toast.success(`已删除资源包「${target.name}」`)
  } catch (e) {
    toast.warning(`删除失败：${(e as Error).message}`)
  }
  removeTarget.value = null
}

/** 打开实例的 resourcepacks 目录。 */
async function openPackFolder() {
  try {
    const dir = await resolveInstanceDir(props.instance.id)
    await openFolderInExplorer(`${dir}/resourcepacks`)
  } catch (e) {
    toast.warning(`资源包文件夹尚未生成：${(e as Error).message}`)
  }
}

/** 从本地文件导入资源包（.zip）。 */
async function importPack() {
  try {
    const picked = await openDialog({
      multiple: true,
      filters: [{ name: '资源包', extensions: ['zip'] }],
    })
    const files = Array.isArray(picked) ? picked : picked ? [picked] : []
    if (files.length === 0) return
    for (const file of files) {
      await importLocalContent(props.instance.id, 'resourcepacks', file)
    }
    await loadPacks({ silent: true })
    toast.success(`已导入 ${files.length} 个资源包`)
  } catch (e) {
    toast.warning(`导入失败：${(e as Error).message}`)
  }
}
</script>

<template>
  <!-- 搜索 + 工具行 -->
  <div class="panel-toolbar">
    <AlxSearchBar v-model="query" placeholder="搜索资源包" />
    <div class="panel-actions">
      <button type="button" class="btn-sub" @click="openPackFolder">打开文件夹</button>
      <button type="button" class="btn-sub" @click="importPack">从文件导入</button>
      <button type="button" class="btn-sub" @click="store.routerPush('/download/resourcepack')">
        下载新资源包
      </button>
    </div>
  </div>

  <!-- 资源包列表 -->
  <SettingGroup
    class="panel-fill-group"
    :class="{ 'is-stateful': loading || rows.length === 0 }"
    title="资源包列表"
    :collapsible="false"
    :extra="`已启用 ${enabledCount} / ${packs.length}`"
  >
    <Transition name="panel-swap" mode="out-in">
      <PickLoader
        v-if="loading"
        key="loading"
        class="panel-state"
        text="正在读取资源包…"
        :size="56"
      />
      <div v-else-if="rows.length === 0" key="empty" class="panel-state empty-state">
        <template v-if="packs.length === 0">
          <AlxIcon name="shirt" :size="32" />
          <div class="panel-empty-title">还没有资源包</div>
          <div class="panel-empty-desc">去下载资源包，或从本地文件导入到当前实例</div>
          <div class="panel-empty-actions">
            <button
              type="button"
              class="btn-download"
              @click="store.routerPush('/download/resourcepack')"
            >
              去下载资源包
            </button>
            <button type="button" class="btn-sub" @click="importPack">从文件导入</button>
            <button type="button" class="btn-sub" @click="openPackFolder">打开文件夹</button>
          </div>
        </template>
        <template v-else>
          <AlxIcon name="search" :size="32" />
          <div class="panel-empty-title">没有符合条件的资源包</div>
          <div class="panel-empty-actions">
            <button type="button" class="btn-sub" @click="query = ''">清除搜索</button>
          </div>
        </template>
      </div>
      <div v-else key="list" class="panel-list">
        <div v-for="p in rows" :key="p.id" class="list-item">
          <div class="item-left">
            <div class="item-icon">
              <img v-if="p.icon" :src="p.icon" alt="" aria-hidden="true" draggable="false" />
              <AlxIcon v-else name="shirt" :size="20" />
            </div>
            <div class="item-info">
              <div class="item-title">{{ p.name }}</div>
              <div class="item-desc">{{ p.description || p.fileName }}</div>
            </div>
          </div>
          <div class="item-right">
            <span class="item-meta">{{ formatContentSize(p.sizeBytes) }}</span>
            <span class="item-meta">{{ formatModifiedAgo(p.modifiedSecs) }}</span>
            <AlxToggle :model-value="p.enabled" @update:model-value="togglePack(p)" />
            <button type="button" class="icon-btn" title="删除资源包" @click="removeTarget = p">
              <AlxIcon name="trash" :size="16" />
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </SettingGroup>

  <!-- 删除确认 -->
  <AlxModal :open="removeTarget !== null" title="删除资源包" @close="removeTarget = null">
    确定删除资源包「{{ removeTarget?.name }}」？资源包文件将一并移除，此操作不可撤销。
    <template #actions>
      <button type="button" class="btn-download btn-danger" @click="confirmRemove">删除</button>
      <button type="button" class="btn-sub" @click="removeTarget = null">取消</button>
    </template>
  </AlxModal>
</template>
