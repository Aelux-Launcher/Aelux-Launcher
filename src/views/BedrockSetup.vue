<script setup lang="ts">
/**
 * 基岩版版本设置页（副页面）。
 *
 * 版式与 Java 版「版本设置 → 版本概览」（views/instance/SetupPanel.vue）一致：
 *   卡片分组（SettingGroup）+ 左标签 / 右控件（setting-row），不再是弹窗里的键值列表。
 *
 * 只放内核真正读取并生效的项：
 *   启动目标（实例 or 本机版本 / 共用存档）、实例目录与存档挂载状态（可立即挂载）、
 *   本机包的通道 / 版本 / 包类型 / 安装位置（可打开目录）。
 * 这里没有内存、Java、窗口大小之类的假开关 —— 基岩版不走 Java 启动链路，内核也没有这些参数。
 */
import { computed, onMounted, ref } from 'vue'
import { useAppStore } from '../stores/app'
import AlxIcon from '../components/AlxIcon.vue'
import AlxSelect from '../components/AlxSelect.vue'
import SettingGroup from '../components/SettingGroup.vue'
import { toast } from '../lib/toast'
import { call } from '../lib/bridge'
import { extrasPatch, readExtras, type SettingsExtras } from './SettingsModel'
import { t } from '../lib/i18n'
import type { BedrockPackage, GameInstance } from '../lib/bindings'

const store = useAppStore()

function channelLabel(channel: string): string {
  return channel === 'preview' ? t('bc.channelPreview') : t('bc.channelRelease')
}

/** 本机包按版本号逐段降序，第一个就是默认启动的那个。 */
const sortedPackages = computed(() =>
  [...store.bedrockPackages].sort((a, b) => {
    const pa = a.version.split('.').map((n) => Number(n) || 0)
    const pb = b.version.split('.').map((n) => Number(n) || 0)
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pb[i] ?? 0) - (pa[i] ?? 0)
      if (d !== 0) return d
    }
    return 0
  }),
)

const activeInstanceId = computed(() => readExtras(store.settings).bedrockInstanceId)

const activeInstance = computed<GameInstance | null>(
  () => store.bedrockInstances.find((i) => i.id === activeInstanceId.value) ?? null,
)

/** 当前生效的本机包：没选实例时，优先用户选过的包族名，否则版本号最高的。 */
const activePackage = computed<BedrockPackage | null>(() => {
  if (activeInstance.value) {
    const family = activeInstance.value.versionId ?? ''
    return store.bedrockPackages.find((p) => p.packageFamily === family) ?? null
  }
  const picked = readExtras(store.settings).bedrockInstance
  return store.bedrockPackages.find((p) => p.packageFamily === picked) ?? sortedPackages.value[0] ?? null
})

/** 该实例的数据目录挂载状态（进页面读一次，操作后刷新）。 */
const mount = computed(() => (activeInstance.value ? store.bedrockMounts[activeInstance.value.id] ?? null : null))

/** 启动目标下拉：实例优先，其次本机版本（共用存档）。 */
const targetOptions = computed(() => [
  ...store.bedrockInstances.map((i) => ({ value: `inst:${i.id}`, label: t('bc.dropdownInstance', { name: i.name }) })),
  ...sortedPackages.value.map((p) => ({
    value: `pkg:${p.packageFamily}`,
    label: t('bc.dropdownShared', { channel: channelLabel(p.channel), version: p.version }),
  })),
])

const targetValue = computed(() => {
  if (activeInstance.value) return `inst:${activeInstance.value.id}`
  return activePackage.value ? `pkg:${activePackage.value.packageFamily}` : ''
})

/** 切换启动目标：写回界面偏好，主按钮立刻跟着变。 */
async function saveExtras(patch: Partial<SettingsExtras>) {
  const extras = readExtras(store.settings)
  try {
    await store.saveSettings(extrasPatch({ ...extras, ...patch }))
  } catch (e) {
    toast.error(t('bc.saveFailed', { error: (e as Error).message }))
  }
}

async function pickTarget(value: string) {
  if (value.startsWith('inst:')) {
    await saveExtras({ bedrockInstanceId: value.slice(5), bedrockInstance: '' })
    void store.refreshBedrockMount(value.slice(5))
    return
  }
  if (value.startsWith('pkg:')) {
    await saveExtras({ bedrockInstanceId: '', bedrockInstance: value.slice(4) })
  }
}

/** 立即把实例目录挂成当前游戏数据（只挂载，不启动）。 */
const mounting = ref(false)
async function mountNow() {
  const inst = activeInstance.value
  if (!inst || mounting.value) return
  mounting.value = true
  try {
    const state = await call<null | Record<string, unknown>>('bedrock_instance_mount', { id: inst.id })
    void state
    await store.refreshBedrockMount(inst.id)
    toast.success(t('bc.mountDone'))
  } catch (e) {
    toast.error(t('bc.mountFailed', { error: (e as Error).message }))
  } finally {
    mounting.value = false
  }
}

/** 打开实例目录 / 本机包安装位置 / 游戏数据目录。 */
async function openDir(path: string | undefined) {
  if (!path) {
    toast.error(t('bc.pathNotReady'))
    return
  }
  try {
    await call('open_folder_in_explorer', { path })
  } catch (e) {
    toast.error(t('bc.openDirFailed', { error: (e as Error).message }))
  }
}

/** 管理这个实例的内容（世界 / 资源包 / 行为包 / 模组）。 */
function manageContent() {
  const inst = activeInstance.value
  if (!inst) return
  void store.routerPush(`/bedrock/${inst.id}/worlds`)
}

/** 重新读本机包与实例状态（点一次真的重新查系统包信息）。 */
const refreshing = ref(false)
async function refreshAll() {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await store.refreshBedrock()
    await store.refreshBedrockInstances()
    if (activeInstance.value) await store.refreshBedrockMount(activeInstance.value.id)
  } finally {
    refreshing.value = false
  }
}

onMounted(() => {
  void store.refreshBedrock()
  void store.refreshBedrockInstances()
  for (const inst of store.bedrockInstances) void store.refreshBedrockMount(inst.id)
})
</script>

<template>
  <div class="page-view active sub-page bedrock-sub-page">
    <div
      v-if="!store.bedrockInstances.length && !sortedPackages.length"
      class="empty-state"
    >
      <AlxIcon name="info" :size="32" />
      <div>{{ t('bc.noBedrock') }}</div>
      <button type="button" class="btn-sub" @click="store.setView('download')">{{ t('bc.goDownload') }}</button>
    </div>

    <template v-else>
      <!-- 启动目标 -->
      <SettingGroup :title="t('bc.startTarget')" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            {{ t('bc.launchVersion') }}
            <div class="setting-desc">
              {{ t('bc.launchVersionDesc') }}
            </div>
          </div>
          <AlxSelect
            :model-value="targetValue"
            :options="targetOptions"
            @update:model-value="pickTarget"
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            {{ t('bc.launchMode') }}
            <div class="setting-desc">
              {{
                activeInstance
                  ? t('bc.launchModeInstanceDesc')
                  : t('bc.launchModePackageDesc')
              }}
            </div>
          </div>
          <span class="item-meta">{{ activeInstance ? t('bc.modeInstance') : t('bc.modePackage') }}</span>
        </div>
        <div class="setting-row">
          <div class="setting-label">
            {{ t('bc.reload') }}
            <div class="setting-desc">{{ t('bc.reloadDesc') }}</div>
          </div>
          <button type="button" class="btn-sub" :disabled="refreshing" @click="refreshAll">
            {{ refreshing ? t('bc.loading') : t('bc.reload') }}
          </button>
        </div>
      </SettingGroup>

      <!-- 当前实例 -->
      <SettingGroup v-if="activeInstance" :title="t('bc.currentInstance')" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            {{ t('bc.instanceName') }}
            <div class="setting-desc">{{ activeInstance.version }}</div>
          </div>
          <span class="item-meta">{{ activeInstance.name }}</span>
        </div>
        <div class="setting-row">
          <div class="setting-label">
            {{ t('bc.saveIsolation') }}
            <div class="setting-desc">{{ t('bc.saveIsolationDesc') }}</div>
          </div>
          <span class="item-meta">
            {{ mount?.active ? t('bc.isolationActive') : mount ? t('bc.isolationPending') : t('bc.loading') }}
          </span>
        </div>
        <div class="setting-row">
          <div class="setting-label">
            {{ t('bc.instanceDir') }}
            <div class="setting-desc">{{ mount?.instanceDir || t('bc.loading') }}</div>
          </div>
          <div class="row-buttons">
            <button type="button" class="btn-sub" @click="openDir(mount?.instanceDir)">{{ t('bc.openDir') }}</button>
            <button
              type="button"
              class="btn-sub"
              :disabled="mounting || mount?.active"
              @click="mountNow"
            >
              {{ mount?.active ? t('bc.mounted') : mounting ? t('bc.mounting') : t('bc.mountNow') }}
            </button>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-label">
            {{ t('bc.gameDataDir') }}
            <div class="setting-desc">{{ mount?.localState || t('bc.loading') }}</div>
          </div>
          <div class="row-buttons">
            <button type="button" class="btn-sub" @click="openDir(mount?.localState)">{{ t('bc.openDir') }}</button>
            <button type="button" class="btn-sub" @click="manageContent">{{ t('bc.manageContentAction') }}</button>
          </div>
        </div>
      </SettingGroup>

      <!-- 本机版本 -->
      <SettingGroup v-if="activePackage" :title="t('bc.localVersion')" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">{{ t('bc.channel') }}</div>
          <span class="item-meta">{{ channelLabel(activePackage.channel) }}</span>
        </div>
        <div class="setting-row">
          <div class="setting-label">{{ t('bc.versionCode') }}</div>
          <span class="item-meta">{{ activePackage.version }}</span>
        </div>
        <div class="setting-row">
          <div class="setting-label">
            {{ t('bc.packageType') }}
            <div class="setting-desc">
              {{ activePackage.gdk ? t('bc.gdkPackageDesc') : t('bc.uwpPackage') }}
            </div>
          </div>
          <span class="item-meta">{{ activePackage.gdk ? 'GDK（MSIXVC）' : 'UWP（appx）' }}</span>
        </div>
        <div class="setting-row">
          <div class="setting-label">
            {{ t('bc.installLocation') }}
            <div class="setting-desc">{{ activePackage.installLocation }}</div>
          </div>
          <button type="button" class="btn-sub" @click="openDir(activePackage.installLocation)">
            {{ t('bc.openDir') }}
          </button>
        </div>
      </SettingGroup>
    </template>
  </div>
</template>

<style scoped>
/* setting-row 右侧放两个按钮时保持一行、间距一致（与其它面板同一手感） */
.row-buttons {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* 启动目标下拉里有「实例 · 名称」，比全局设置的 200px 要宽一些才放得下 */
.setting-row :deep(.alx-select) {
  width: 300px;
}
</style>
