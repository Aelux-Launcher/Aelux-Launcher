<script setup lang="ts">
/**
 * 导出整合包：把当前实例打成 ZIP 快照（内核 modpack::export_modpack）。
 *
 * 这里只放真实生效的内容：
 *   · 内核固定打包 mods / config / resourcepacks / shaderpacks / saves
 *     + options.txt / servers.dat + aelux.modpack.json 清单，
 *     不支持自定义包名、版本号、格式或按项勾选，所以界面上不摆这些开关；
 *   · 导出完成后给出落盘路径，并能直接打开所在文件夹。
 */
import { ref } from 'vue'
import { call } from '../../lib/bridge'
import { toast } from '../../lib/toast'
import { useAppStore } from '../../stores/app'
import type { GameInstance } from '../../lib/types'
import AlxIcon from '../../components/AlxIcon.vue'
import SettingGroup from '../../components/SettingGroup.vue'
import { EXPORT_ITEMS, versionSummary } from '../instanceMeta'

const props = defineProps<{ instance: GameInstance }>()

const store = useAppStore()

const exporting = ref(false)
/** 最近一次导出的落盘路径（成功后才显示打开文件夹按钮）。 */
const lastPath = ref('')

/** 开始导出：内核打包当前实例的内容快照。 */
async function startExport() {
  if (exporting.value) return
  exporting.value = true
  try {
    const path = await store.exportModpack(props.instance.id)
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
  <SettingGroup title="导出整合包" :collapsible="false">
    <p class="setting-note">
      把当前实例打成 ZIP 快照，可在「实例选择 → 导入整合包」还原成新实例。
      快照不含游戏本体与依赖库，导入时会按实例的 {{ instance.version }} ·
      {{ versionSummary(instance).join(' / ') }} 重新准备。
    </p>

    <div v-for="item in EXPORT_ITEMS" :key="item.label" class="list-item export-row">
      <div class="item-left">
        <div class="item-icon"><AlxIcon name="check" :size="18" /></div>
        <div class="item-info">
          <div class="item-title">{{ item.label }}</div>
          <div class="item-desc">{{ item.desc }}</div>
        </div>
      </div>
    </div>
  </SettingGroup>

  <div class="export-footer">
    <button type="button" class="btn-download" :disabled="exporting" @click="startExport">
      <AlxIcon name="package" :size="15" class="export-btn-icon" />
      {{ exporting ? '正在导出…' : '开始导出' }}
    </button>
    <button v-if="lastPath" type="button" class="btn-sub" @click="openExportFolder">
      打开所在文件夹
    </button>
  </div>

  <p v-if="lastPath" class="setting-note export-path">{{ lastPath }}</p>
</template>

<style scoped>
.export-row {
  padding: 10px 16px;
}
.export-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  margin-top: 4px;
}
.export-btn-icon {
  vertical-align: -2px;
  margin-right: 6px;
}
.export-path {
  text-align: center;
  word-break: break-all;
}
</style>
