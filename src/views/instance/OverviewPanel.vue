<script setup lang="ts">
/**
 * 概览面板：版本信息 + 个性化 + 快捷方式 + 高级管理。
 *
 * 实例设置（登录方式 / Java 路径）来自 store 的 instanceSettings，
 * 外观偏好（图标 / 分类 / 收藏 / 描述）来自 store 的响应式 instanceUiMap；
 * 修改版本名走内核真实重命名（版本文件夹及其中版本文件一并改名）。
 */
import { computed, ref } from 'vue'
import { useAppStore } from '../../stores/app'
import { toast } from '../../lib/toast'
import { confirmDialog } from '../../lib/dialog'
import type { GameInstance } from '../../lib/types'
import AlxIcon from '../../components/AlxIcon.vue'
import { loaderIconUrl } from '../../lib/loaderIcons'
import {
  INSTANCE_CATEGORY_OPTIONS,
  INSTANCE_ICON_OPTIONS,
  instanceBlockIconUrl,
  instanceCategoryLabel,
  normalizeInstanceIcon,
} from '../../lib/instanceUi'
import AlxModal from '../../components/AlxModal.vue'
import AlxSelect from '../../components/AlxSelect.vue'
import SettingGroup from '../../components/SettingGroup.vue'
import {
  openInstanceFolder,
  summarizeInstance,
  type InstanceSettings,
  type InstanceUi,
} from '../instanceMeta'

const props = defineProps<{
  instance: GameInstance
  /** 该实例的设置（来自 store.instanceSettings） */
  settings: InstanceSettings
  /** 外观偏好 */
  ui: InstanceUi
  /** 写回外观偏好 */
  setUi: (p: InstanceUi) => void
}>()

const store = useAppStore()

/** 加载器 → 卡片图标（原版用方块，加载器用各自标识）。 */
const LOADER_ICON: Record<string, string> = {
  vanilla: 'minecraft',
  fabric: 'fabric',
  forge: 'forge',
  neoforge: 'neoforge',
  quilt: 'quilt',
  optifine: 'optifine',
}

/** 当前实例自动图标：按加载器区分，未知加载器回落到原版。 */
const loaderIcon = computed(() => LOADER_ICON[props.instance.loader] ?? 'minecraft')

/** 位图图标键：旧版加载器复用 Fabric 图标，缺素材时回退矢量图标。 */
const loaderIconSrc = computed(() => {
  const key = props.instance.loader || 'vanilla'
  const mapped = key === 'liteloader' || key === 'legacyfabric' ? 'fabric' : key
  return loaderIconUrl(mapped)
})

/** 个性化图标：选了方块就用方块，自动 / 未选回落到加载器图标。 */
const customIconSrc = computed(() => instanceBlockIconUrl(props.ui.icon))
/** 下拉当前值：旧值 stone 归一成 cobble，其余未知值回落到 auto。 */
const iconSelectValue = computed(() => normalizeInstanceIcon(props.ui.icon))

/** 分类标签：auto 不显示，其余显示中文分类名。 */
const categoryLabel = computed(() => instanceCategoryLabel(props.ui.category))
/** 分类下拉当前值：未知值回落到 auto，避免下拉显示空白。 */
const categorySelectValue = computed(() => {
  const key = props.ui.category ?? 'auto'
  return INSTANCE_CATEGORY_OPTIONS.some((o) => o.value === key) ? key : 'auto'
})

/** 全局登录方式 → 实例登录方式取值（登录方式为「跟随全局设置」时使用）。 */
const GLOBAL_LOGIN: Record<string, InstanceSettings['serverLogin']> = {
  official: 'official',
  third: 'authlib',
  offline: 'offline',
}

/** 副文本里实际生效的登录方式：登录统一由全局账号管理，实例侧不再单独设置。 */
const effectiveLogin = computed(() => GLOBAL_LOGIN[store.loginMode] ?? 'official')

/** 版本信息卡片的描述：自定义描述优先，留空回落到自动摘要。 */
const descriptionText = computed(() => {
  const custom = props.ui.description?.trim()
  return custom || summarizeInstance(props.instance, effectiveLogin.value)
})

const editName = ref(false)
const editDesc = ref(false)
const nameDraft = ref('')
const descDraft = ref('')
const nameError = ref('')
const naming = ref(false)
const confirmDelete = ref(false)
const deleting = ref(false)
const exporting = ref(false)
const completing = ref(false)

/** 展示名：实例真实名称（改名后内核返回的新名称）。 */
const displayName = computed(() => props.instance.name)

/** 删除提示里显示的版本文件夹名。 */
const versionFolderLabel = computed(
  () => props.instance.versionId || props.instance.name,
)

/** 打开版本设置 → 快捷方式里的目录（不存在时由内核自动创建再打开）。 */
async function openSubFolder(sub: string, label: string) {
  try {
    await openInstanceFolder(props.instance.id, sub)
  } catch (e) {
    toast.error(`打开${label}失败：${(e as Error).message}`)
  }
}

/** 导出启动脚本：二级锁确认后由内核生成完整 JVM/游戏参数的可执行脚本。 */
async function exportLaunchScript() {
  if (exporting.value) return
  const ok = await confirmDialog({
    title: '导出启动脚本',
    message:
      '将在版本文件夹内生成可直接运行的启动脚本（Windows 为 launch.bat，其他系统为 launch.sh），并自动补齐缺失的依赖与 Java。脚本会带上当前账号的登录令牌，可能随登录状态失效，请勿分享给他人。',
    confirmText: '导出',
  })
  if (!ok) return
  exporting.value = true
  try {
    await store.exportLaunchScript(props.instance.id)
  } finally {
    exporting.value = false
  }
}

/** 补全文件：二级锁确认后按版本清单重新校验并补齐缺失 / 损坏的客户端、依赖库与资源。 */
async function completeFiles() {
  if (completing.value) return
  if (store.installing) {
    toast.warning('已有安装任务在进行，请等待完成')
    return
  }
  if (store.runningInstances.some((r) => r.instanceId === props.instance.id)) {
    toast.warning('该版本正在运行，请先结束游戏再补全文件')
    return
  }
  const ok = await confirmDialog({
    title: '补全文件',
    message:
      '将按版本清单校验该版本的客户端核心、依赖库、natives 与资源文件，缺失或损坏的文件会重新下载补齐。是否继续？',
    confirmText: '开始补全',
  })
  if (!ok) return
  completing.value = true
  try {
    // 走 store 统一入口：挂「准备清单」占位行 + 卡死看门狗，失败弹窗说明
    const result = await store.runInstanceInstall(props.instance.id, '游戏文件', 'install')
    if (!result) return
    toast.success(
      result.files > 0
        ? `文件已补全：本次写入 ${result.files} 个文件`
        : '版本文件完整，无需补全',
    )
  } finally {
    completing.value = false
  }
}

async function handleDelete() {
  if (deleting.value) return
  deleting.value = true
  try {
    await store.deleteInstance(props.instance.id)
    confirmDelete.value = false
    toast.success(`已删除版本「${displayName.value}」及其版本文件夹`)
    store.closeSubPage()
  } catch (e) {
    toast.error(`删除失败：${(e as Error).message}`)
  } finally {
    deleting.value = false
  }
}

/** 打开「修改版本名」弹窗：每次都以当前真实名称作为草稿。 */
function openNameModal() {
  nameDraft.value = props.instance.name
  nameError.value = ''
  editName.value = true
}

/** 确定修改版本名：调用内核真实重命名（文件夹 + JSON/jar/natives + 版本 id）。 */
async function confirmName() {
  if (naming.value) return
  const next = nameDraft.value.trim()
  if (!next) {
    nameError.value = '版本名不能为空'
    return
  }
  if (next === props.instance.name) {
    editName.value = false
    return
  }
  naming.value = true
  nameError.value = ''
  try {
    await store.renameInstance(props.instance.id, next)
    editName.value = false
    toast.success(`版本已重命名为「${next}」`)
  } catch (e) {
    nameError.value = (e as Error).message
  } finally {
    naming.value = false
  }
}

/** 打开「修改版本描述」弹窗：以当前已保存描述为草稿。 */
function openDescModal() {
  descDraft.value = props.ui.description ?? ''
  editDesc.value = true
}

/** 确定修改版本描述（留空恢复默认摘要）。 */
function confirmDesc() {
  props.setUi({ description: descDraft.value.trim() })
  editDesc.value = false
  toast.success(descDraft.value.trim() ? '版本描述已更新' : '已恢复默认版本描述')
}
</script>

<template>
  <!-- ---------------------- 版本信息 ---------------------- -->
  <SettingGroup title="版本信息" :collapsible="false">
    <div class="setting-row">
      <div class="item-left">
        <div class="item-icon">
          <img v-if="customIconSrc" :src="customIconSrc" width="20" height="20" alt="" />
          <img v-else-if="loaderIconSrc" :src="loaderIconSrc" width="20" height="20" alt="" />
          <AlxIcon v-else :name="loaderIcon" :size="20" />
        </div>
        <div class="item-info">
          <div class="item-title">
            {{ displayName }}
            <span v-if="categoryLabel" class="instance-cat-tag">{{ categoryLabel }}</span>
          </div>
          <div class="item-desc" :title="descriptionText">{{ descriptionText }}</div>
        </div>
      </div>
    </div>
  </SettingGroup>

  <!-- ---------------------- 个性化 ---------------------- -->
  <SettingGroup title="个性化" :collapsible="false">
    <div class="setting-row">
      <div class="setting-label">图标</div>
      <AlxSelect
        :model-value="iconSelectValue"
        :options="INSTANCE_ICON_OPTIONS"
        :max-height="360"
        @update:model-value="(v: string) => setUi({ icon: v })"
      />
    </div>
    <div class="setting-row">
      <div class="setting-label">分类</div>
      <AlxSelect
        :model-value="categorySelectValue"
        :options="INSTANCE_CATEGORY_OPTIONS"
        @update:model-value="(v: string) => setUi({ category: v })"
      />
    </div>
    <div class="setting-row actions">
      <button type="button" class="btn-sub" @click="openNameModal">修改版本名</button>
      <button type="button" class="btn-sub" @click="openDescModal">修改版本描述</button>
      <button type="button" class="btn-sub" @click="setUi({ favorite: !ui.favorite })">
        {{ ui.favorite ? '取消收藏' : '加入收藏夹' }}
      </button>
    </div>
  </SettingGroup>

  <!-- ---------------------- 快捷方式 ---------------------- -->
  <SettingGroup title="快捷方式" :collapsible="false">
    <div class="setting-row actions">
      <button type="button" class="btn-sub" @click="openSubFolder('version', '版本文件夹')">
        版本文件夹
      </button>
      <button type="button" class="btn-sub" @click="openSubFolder('saves', '存档文件夹')">
        存档文件夹
      </button>
      <button type="button" class="btn-sub" @click="openSubFolder('mods', 'Mod 文件夹')">
        Mod 文件夹
      </button>
      <button type="button" class="btn-sub" @click="openSubFolder('screenshots', '截图文件夹')">
        截图文件夹
      </button>
    </div>
  </SettingGroup>

  <!-- ---------------------- 高级管理 ---------------------- -->
  <SettingGroup title="高级管理" :collapsible="false">
    <div class="setting-row actions">
      <button type="button" class="btn-sub" :disabled="exporting" @click="exportLaunchScript">
        {{ exporting ? '正在导出…' : '导出启动脚本' }}
      </button>
      <button type="button" class="btn-sub" :disabled="completing" @click="completeFiles">
        {{ completing ? '正在补全…' : '补全文件' }}
      </button>
      <button type="button" class="btn-download btn-danger" @click="confirmDelete = true">
        删除版本
      </button>
    </div>
  </SettingGroup>

  <!-- ---------------------- 弹窗：修改版本名 ---------------------- -->
  <AlxModal :open="editName" title="修改版本名" @close="editName = false">
    <div class="dialog-field">
      <label class="dialog-field-label" for="instance-name-draft">新的版本名</label>
      <input
        id="instance-name-draft"
        v-model="nameDraft"
        class="dialog-input"
        maxlength="64"
        placeholder="输入新的版本名"
        autocomplete="off"
        @keydown.enter.prevent="confirmName"
      />
    </div>
    <p v-if="nameError" class="dialog-error">{{ nameError }}</p>
    <p class="dialog-message dialog-message--last">
      会同时重命名版本文件夹（versions/…）及其中版本文件，并更新游戏内的版本标识；正在运行或与其他版本重名时无法修改。
    </p>
    <template #actions>
      <button type="button" class="btn-sub" :disabled="naming" @click="editName = false">取消</button>
      <button type="button" class="btn-download" :disabled="naming" @click="confirmName">
        {{ naming ? '正在重命名…' : '确定' }}
      </button>
    </template>
  </AlxModal>

  <!-- ---------------------- 弹窗：修改版本描述 ---------------------- -->
  <AlxModal :open="editDesc" title="修改版本描述" @close="editDesc = false">
    <div class="dialog-field">
      <label class="dialog-field-label" for="instance-desc-draft">新的版本描述</label>
      <textarea
        id="instance-desc-draft"
        v-model="descDraft"
        class="dialog-textarea"
        rows="4"
        maxlength="200"
        placeholder="输入版本描述（留空恢复默认摘要）"
      ></textarea>
    </div>
    <p class="dialog-message dialog-message--last">
      描述会显示在版本信息卡片与版本列表中，留空则恢复自动生成的版本摘要。
    </p>
    <template #actions>
      <button type="button" class="btn-sub" @click="editDesc = false">取消</button>
      <button type="button" class="btn-download" @click="confirmDesc">确定</button>
    </template>
  </AlxModal>

  <!-- ---------------------- 弹窗：删除确认（二级锁） ---------------------- -->
  <AlxModal
    :open="confirmDelete"
    title="删除版本"
    variant="danger"
    @close="confirmDelete = false"
  >
    <p class="dialog-message">
      确定要删除「{{ displayName }}」吗？将永久删除版本文件夹
      <code>versions\{{ versionFolderLabel }}</code> 及其中全部内容（存档、Mod、配置等），此操作不可撤销。
    </p>
    <p class="dialog-message dialog-message--last">
      只删除该版本独占的文件夹，不会影响其它版本或共享的 libraries / assets。
    </p>
    <template #actions>
      <button type="button" class="btn-sub" :disabled="deleting" @click="confirmDelete = false">
        取消
      </button>
      <button type="button" class="btn-download btn-danger" :disabled="deleting" @click="handleDelete">
        {{ deleting ? '正在删除…' : '永久删除' }}
      </button>
    </template>
  </AlxModal>
</template>
