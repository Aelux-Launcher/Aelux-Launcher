<script setup lang="ts">
/**
 * 导出整合包：把当前实例按所选内容 / 格式打包成整合包。
 *
 * 表单布局对齐 PCL / HMCL / CurseForge / Modrinth 的导出习惯：
 *   · 基本信息：整合包名称、版本号、导出格式；
 *   · 导出内容：Mod 与配置为必选（默认勾选且不可取消），其余内容按需勾选；
 *   · 保存位置：默认 `.minecraft/exports`，可另选其他文件夹并记住选择；
 *   · 点击「开始导出」先经二级锁确认（名称 / 版本 / 内容 / 完整路径）。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { call } from '../../lib/bridge'
import { openDialog } from '../../lib/dialogs'
import { confirmDialog } from '../../lib/dialog'
import { toast } from '../../lib/toast'
import { useAppStore } from '../../stores/app'
import type { GameInstance } from '../../lib/types'
import AlxIcon from '../../components/AlxIcon.vue'
import AlxSelect from '../../components/AlxSelect.vue'
import SettingGroup from '../../components/SettingGroup.vue'
import { versionSummary } from '../instanceMeta'

const props = defineProps<{ instance: GameInstance }>()

const store = useAppStore()

/** 记住用户另选的导出目录（空 = 使用默认位置）。 */
const EXPORT_DIR_KEY = 'modpack-export-dir'

type PackFormat = 'aelux' | 'curseforge' | 'modrinth'

interface FormatOption {
  key: PackFormat
  label: string
  ext: string
}

/** 导出格式清单：Aelux 完整快照 / CurseForge / Modrinth（后两者无法声明 OptiFine 依赖）。 */
const FORMATS: FormatOption[] = [
  { key: 'aelux', label: 'Aelux 整合包 (.zip)', ext: 'zip' },
  { key: 'curseforge', label: 'CurseForge 整合包 (.zip)', ext: 'zip' },
  { key: 'modrinth', label: 'Modrinth 整合包 (.mrpack)', ext: 'mrpack' },
]

interface ContentItem {
  key: string
  label: string
  desc: string
}

/** 必选内容：Mod 与配置是整合包核心，始终打包（勾选框默认选中且禁用）。 */
const REQUIRED_CONTENT: ContentItem[] = [
  { key: 'mods', label: 'Mod 文件', desc: 'mods 目录（必选）' },
  { key: 'config', label: '配置', desc: 'config 目录（必选）' },
]

/** 可选内容：默认全部不勾选，按需添加。 */
const OPTIONAL_CONTENT: ContentItem[] = [
  { key: 'resourcepacks', label: '资源包', desc: 'resourcepacks 目录' },
  { key: 'shaderpacks', label: '光影包', desc: 'shaderpacks 目录' },
  { key: 'options', label: '游戏选项', desc: 'options.txt（键位 / 音量 / 视频设置）' },
  { key: 'servers', label: '服务器列表', desc: 'servers.dat' },
  { key: 'saves', label: '存档', desc: 'saves 目录' },
  { key: 'screenshots', label: '截图', desc: 'screenshots 目录' },
  { key: 'schematics', label: '原理图', desc: 'schematics 目录' },
]

const loaderKey = computed(() => (props.instance.loader || 'vanilla').toLowerCase())
/** OptiFine 无法写入 CurseForge / Modrinth 的加载器依赖：只保留 Aelux 格式。 */
const allowStandardFormats = computed(() => loaderKey.value !== 'optifine')

const name = ref(props.instance.name)
const version = ref('1.0.0')
const format = ref<PackFormat>('aelux')
const selectedOptional = ref<string[]>([])

const formatOptions = computed(() =>
  FORMATS.filter((f) => allowStandardFormats.value || f.key === 'aelux').map((f) => ({
    value: f.key,
    label: f.label,
  })),
)

const currentFormat = computed(
  () => FORMATS.find((f) => f.key === format.value) ?? FORMATS[0],
)

function setFormat(value: string) {
  if (value === 'aelux' || value === 'curseforge' || value === 'modrinth') {
    format.value = value
  }
}

function toggleOptional(key: string) {
  const next = new Set(selectedOptional.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  selectedOptional.value = [...next]
}

// 切换实例：只重置表单内容（导出目录记忆沿用）
watch(
  () => props.instance.id,
  () => {
    name.value = props.instance.name
    version.value = '1.0.0'
    selectedOptional.value = []
    lastPath.value = ''
  },
)

watch(allowStandardFormats, (allow) => {
  if (!allow && format.value !== 'aelux') format.value = 'aelux'
})

/** 默认导出目录（内核给出）与用户自定义目录（KV 记忆）。 */
const defaultDir = ref('')
const customDir = ref('')
const destDir = computed(() => customDir.value || defaultDir.value)
const destDirPreview = computed(() => destDir.value || '.minecraft/exports')

async function loadDirs() {
  try {
    defaultDir.value = await call<string>('default_modpack_export_dir')
  } catch {
    defaultDir.value = ''
  }
  try {
    const saved = await call<string | null>('kv_get', { key: EXPORT_DIR_KEY })
    customDir.value = saved?.trim() ?? ''
  } catch {
    customDir.value = ''
  }
}

onMounted(() => {
  void loadDirs()
})

/** 与内核一致的文件名清洗：保留中文等 Unicode 字符，只去掉 Windows 非法字符。 */
function sanitizeStem(raw: string, fallback: string): string {
  const text = raw.trim() || fallback.trim()
  let out = ''
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code < 0x20 || '<>:"/\\|?*'.includes(ch)) continue
    out += ch
    if (out.length >= 80) break
  }
  const cleaned = out.trim().replace(/[. ]+$/g, '')
  return cleaned || 'modpack'
}

const effectiveName = computed(
  () => name.value.trim() || props.instance.name || '整合包',
)
const effectiveVersion = computed(() => version.value.trim() || '1.0.0')

const exportFileName = computed(
  () =>
    `${sanitizeStem(name.value, props.instance.name || '整合包')}-${sanitizeStem(
      version.value,
      '1.0.0',
    )}.${currentFormat.value.ext}`,
)

const exportFullPath = computed(() => {
  const dir = destDir.value.replace(/[\\/]+$/, '')
  if (!dir) return exportFileName.value
  const sep = dir.includes('\\') ? '\\' : '/'
  return `${dir}${sep}${exportFileName.value}`
})

/** 选择另存位置（文件夹选择器），并记住到本地 KV。 */
async function chooseDestDir() {
  try {
    const picked = await openDialog({
      title: '选择整合包导出位置',
      directory: true,
      multiple: false,
      defaultPath: destDir.value || undefined,
    })
    if (typeof picked !== 'string' || !picked) return
    customDir.value = picked
    await call('kv_set', { key: EXPORT_DIR_KEY, value: picked }).catch(() => {})
  } catch (e) {
    toast.error(`选择导出位置失败：${(e as Error).message}`)
  }
}

/** 恢复默认导出位置（`.minecraft/exports`）。 */
async function resetDestDir() {
  customDir.value = ''
  await call('kv_remove', { key: EXPORT_DIR_KEY }).catch(() => {})
}

const exporting = ref(false)
/** 最近一次导出的落盘路径（成功后才显示打开文件夹按钮）。 */
const lastPath = ref('')

/** 开始导出（二级锁）：先确认名称 / 版本 / 内容 / 路径，再调用内核。 */
async function requestExport() {
  if (exporting.value) return
  if (!destDir.value) {
    await loadDirs()
    if (!destDir.value) {
      toast.error('无法获取默认导出位置，请点「更改位置」选择文件夹')
      return
    }
  }
  const included = [
    ...REQUIRED_CONTENT.map((i) => i.label),
    ...OPTIONAL_CONTENT.filter((i) => selectedOptional.value.includes(i.key)).map((i) => i.label),
  ]
  const ok = await confirmDialog({
    title: '确认导出整合包',
    message: `将「${effectiveName.value}」v${effectiveVersion.value} 导出为 ${currentFormat.value.label}，保存到 ${exportFullPath.value}；包含：${included.join('、')}。如已有同名文件会被覆盖，确定继续？`,
    confirmText: '开始导出',
  })
  if (!ok) return
  exporting.value = true
  try {
    const path = await store.exportModpack(props.instance.id, {
      name: effectiveName.value,
      version: effectiveVersion.value,
      format: format.value,
      include: selectedOptional.value,
      destDir: customDir.value || undefined,
    })
    if (path) lastPath.value = path
  } finally {
    exporting.value = false
  }
}

/** 打开导出文件所在文件夹。 */
async function openExportFolder() {
  const path = lastPath.value
  if (!path) return
  const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  try {
    await call('open_folder_in_explorer', { path: idx > 0 ? path.slice(0, idx) : path })
  } catch (e) {
    toast.error(`打开失败：${(e as Error).message}`)
  }
}
</script>

<template>
  <SettingGroup
    title="基本信息"
    :collapsible="false"
    :extra="`${instance.version} · ${versionSummary(instance).join(' / ')}`"
  >
    <div class="export-section-body export-form-grid">
      <label class="export-field export-field-name">
        <span class="export-field-label">整合包名称</span>
        <input
          v-model="name"
          class="dialog-input"
          type="text"
          maxlength="80"
          :placeholder="instance.name"
        />
      </label>
      <label class="export-field export-field-version">
        <span class="export-field-label">整合包版本</span>
        <input
          v-model="version"
          class="dialog-input"
          type="text"
          maxlength="40"
          placeholder="1.0.0"
        />
      </label>
      <div
        class="export-field export-field-format"
        :title="
          allowStandardFormats
            ? ''
            : 'OptiFine 加载器无法写入 CurseForge / Modrinth 依赖，仅支持 Aelux 整合包格式'
        "
      >
        <span class="export-field-label">导出格式</span>
        <AlxSelect :model-value="format" :options="formatOptions" @update:model-value="setFormat" />
      </div>
    </div>
  </SettingGroup>

  <SettingGroup
    title="导出内容"
    :collapsible="false"
    :extra="`必选 ${REQUIRED_CONTENT.length} 项 · 可选已选 ${selectedOptional.length} / ${OPTIONAL_CONTENT.length}`"
  >
    <div class="export-section-body">
      <div class="export-options-grid">
        <label
          v-for="item in REQUIRED_CONTENT"
          :key="item.key"
          class="export-check is-required"
          :title="item.desc"
        >
          <input type="checkbox" checked disabled />
          <span class="export-check-label">{{ item.label }}</span>
          <span class="export-check-tag">必选</span>
        </label>
        <label
          v-for="item in OPTIONAL_CONTENT"
          :key="item.key"
          class="export-check"
          :title="item.desc"
        >
          <input
            type="checkbox"
            :checked="selectedOptional.includes(item.key)"
            @change="toggleOptional(item.key)"
          />
          <span class="export-check-label">{{ item.label }}</span>
        </label>
      </div>
    </div>
  </SettingGroup>

  <SettingGroup title="保存位置" :collapsible="false">
    <div class="export-section-body">
      <div class="export-dest-row">
        <div class="export-path-box" :title="destDirPreview">
          <AlxIcon name="folder" :size="15" />
          <span class="export-path-text">{{ destDirPreview }}</span>
        </div>
        <button type="button" class="btn-sub export-dest-btn" @click="chooseDestDir">
          更改位置
        </button>
        <button
          v-if="customDir"
          type="button"
          class="btn-sub export-dest-btn"
          @click="resetDestDir"
        >
          恢复默认
        </button>
      </div>
      <div class="export-file-line" :title="exportFullPath">
        <span class="export-file-label">文件名</span>
        <span class="export-file-name">{{ exportFileName }}</span>
      </div>
    </div>
  </SettingGroup>

  <div class="export-footer">
    <button
      type="button"
      class="btn-download export-submit"
      :disabled="exporting"
      @click="requestExport"
    >
      <AlxIcon name="package" :size="15" class="export-btn-icon" />
      {{ exporting ? '正在导出…' : '开始导出' }}
    </button>
    <button
      v-if="lastPath"
      type="button"
      class="btn-sub export-open-btn"
      @click="openExportFolder"
    >
      打开所在文件夹
    </button>
  </div>

  <div v-if="lastPath" class="export-result" :title="lastPath">
    <AlxIcon name="check" :size="14" />
    <span class="export-result-label">已导出</span>
    <span class="export-result-path">{{ lastPath }}</span>
  </div>
</template>

<style scoped>
/* 卡片内容左右留白与 SettingGroup 标题对齐（标题 padding 16px） */
.export-section-body {
  padding: 4px 16px 0;
}

/* 基本信息：名称 / 版本 / 格式三列一行，输入框统一 38px 与弹窗一致 */
.export-form-grid {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1.35fr);
  gap: 12px;
}
.export-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.export-field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-sub);
}
.export-field :deep(.alx-select) {
  width: 100%;
}
.export-field :deep(.alx-select-trigger) {
  height: 38px;
  background: var(--bg-color);
}

/* 导出内容：两列紧凑复选网格（不再用大号 list-item 卡片） */
.export-options-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px 12px;
}
.export-check {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 13px;
  color: var(--text-main);
  cursor: pointer;
  user-select: none;
  transition: background var(--alx-dur-hover);
}
.export-check:hover {
  background: var(--hover-bg);
}
.export-check.is-required {
  cursor: default;
}
.export-check.is-required:hover {
  background: transparent;
}
.export-check input {
  appearance: none;
  -webkit-appearance: none;
  flex: none;
  width: 16px;
  height: 16px;
  margin: 0;
  border: 1.5px solid var(--border-light);
  border-radius: 4px;
  background: var(--bg-color);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition:
    background var(--alx-dur-hover),
    border-color var(--alx-dur-hover);
}
.export-check input:hover {
  border-color: var(--text-sub);
}
.export-check input:checked {
  background: var(--text-main);
  border-color: var(--text-main);
}
.export-check input:checked::after {
  content: '';
  width: 4px;
  height: 8px;
  border: solid var(--bg-color);
  border-width: 0 2px 2px 0;
  transform: translateY(-1px) rotate(45deg);
}
.export-check input:disabled {
  cursor: default;
  opacity: 1;
}
.export-check-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.export-check-tag {
  flex: none;
  padding: 1px 6px;
  border: 1px solid var(--border-light);
  border-radius: 999px;
  background: var(--hover-bg);
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-sub);
}

/* 保存位置：路径框 + 更改位置 / 恢复默认 + 文件名预览 */
.export-dest-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.export-path-box {
  flex: 1 1 auto;
  min-width: 0;
  height: 38px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--border-light);
  border-radius: 6px;
  background: var(--hover-bg);
  color: var(--text-main);
}
.export-path-box :deep(svg) {
  flex: none;
  color: var(--text-sub);
}
.export-path-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}
.export-dest-btn {
  flex: none;
  height: 38px;
  padding: 0 14px;
}
.export-file-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  min-width: 0;
  font-size: 12px;
  color: var(--text-sub);
}
.export-file-label {
  flex: none;
  font-weight: 600;
}
.export-file-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-main);
}

/* 底部动作行 + 上次导出结果 */
.export-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  margin-top: 2px;
}
.export-submit {
  min-width: 148px;
  height: 38px;
}
.export-btn-icon {
  vertical-align: -2px;
  margin-right: 6px;
}
.export-open-btn {
  height: 38px;
}
.export-result {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 0;
  margin-top: 8px;
  padding: 0 16px;
  font-size: 12px;
  color: var(--text-sub);
}
.export-result :deep(svg) {
  flex: none;
  color: var(--text-main);
}
.export-result-label {
  flex: none;
}
.export-result-path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-main);
}
</style>
