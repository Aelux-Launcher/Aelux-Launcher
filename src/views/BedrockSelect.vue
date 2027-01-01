<script setup lang="ts">
/**
 * 基岩版实例选择页（副页面）。
 *
 * 版式与 Java 版「实例选择」（views/Select.vue）完全一套：
 *   分组折叠卡（version-card version-group）+ 行式列表（list-item）+ 行尾操作，
 *   点击行即选中并回到启动页，行尾按钮做管理 / 设置 / 删除。
 *
 * 分组只有两个（基岩版没有加载器概念）：
 *   实例（独立存档）—— 每个实例一套自己的存档 / 资源包目录，启动前挂到游戏数据位置；
 *   本机版本（共用存档）—— 系统里已经装好的商店包，直接用系统共用存档启动。
 */
import { computed, onMounted, ref } from 'vue'
import { useAppStore } from '../stores/app'
import AlxIcon from '../components/AlxIcon.vue'
import { toast } from '../lib/toast'
import { call } from '../lib/bridge'
import { confirmDialog } from '../lib/dialog'
import { extrasPatch, readExtras, type SettingsExtras } from './SettingsModel'
import { t } from '../lib/i18n'
import { bedrockRowIcon } from '../lib/bedrockIcons'
import type { BedrockPackage, GameInstance } from '../lib/bindings'

const store = useAppStore()

/** 通道名（正式 / 预览）。 */
function channelLabel(channel: string): string {
  return channel === 'preview' ? t('bc.channelPreview') : t('bc.channelRelease')
}

/** 当前选中的实例 id（写进界面偏好，和启动页共用同一份）。 */
const activeInstanceId = computed(() => readExtras(store.settings).bedrockInstanceId)

/** 当前选中的本机包族名（选「本机版本」时才有值）。 */
const activePackageFamily = computed(() => {
  const extras = readExtras(store.settings)
  if (extras.bedrockInstanceId) return ''
  return extras.bedrockInstance || sortedPackages.value[0]?.packageFamily || ''
})

/** 本机包按版本号逐段降序（1.21.114.1 > 1.21.99.2）。 */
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

/* ------------------------------ 分组与折叠 ------------------------------ */

const groups = computed(() => [
  { key: 'instances', title: 'bc.groupInstances', count: store.bedrockInstances.length },
  { key: 'packages', title: 'bc.groupPackages', count: sortedPackages.value.length },
])

const collapsedGroups = ref(new Set<string>())

function isGroupOpen(key: string): boolean {
  return !collapsedGroups.value.has(key)
}

function toggleGroup(key: string) {
  const s = collapsedGroups.value
  if (s.has(key)) s.delete(key)
  else s.add(key)
}

/* ------------------------------ 行内文案 ------------------------------ */

/** 实例行副文本：`独立存档 · 启动时挂上`；已是当前项时不再重复「当前生效」。 */
function instanceDesc(inst: GameInstance): string {
  const mount = store.bedrockMounts[inst.id]
  const portable = mount?.portable || inst.versionId === 'portable'
  const head = portable ? t('bc.portableTag') : t('bc.soloSave')
  if (portable && mount && !mount.gameExe) return [head, t('bc.portableMissing')].join(' · ')
  const state = mount ? (mount.active ? t('bc.mountNowActive') : t('bc.mountOnLaunch')) : t('bc.loading')
  if (activeInstanceId.value === inst.id && mount?.active) return head
  return [head, state].join(' · ')
}

/** 本机版本行副文本：`GDK · 共用存档`（通道与版本号已在标题里）。 */
function packageDesc(pkg: BedrockPackage): string {
  return [pkg.gdk ? 'GDK' : 'UWP', t('bc.sharedSave')].join(' · ')
}

/* ------------------------------ 选中 ------------------------------ */

async function saveExtras(patch: Partial<SettingsExtras>) {
  const extras = readExtras(store.settings)
  try {
    await store.saveSettings(extrasPatch({ ...extras, ...patch }))
  } catch (e) {
    toast.error(t('bc.saveChoiceFailed', { error: (e as Error).message }))
  }
}

/** 选中一个实例：主按钮立刻改成启动它，包选择清空。 */
async function chooseInstance(id: string) {
  await saveExtras({ bedrockInstanceId: id, bedrockInstance: '' })
  void store.refreshBedrockMount(id)
  store.setView('home')
}

/** 选中一个本机版本：清掉实例选择，用系统共用存档启动。 */
async function choosePackage(packageFamily: string) {
  await saveExtras({ bedrockInstance: packageFamily, bedrockInstanceId: '' })
  store.setView('home')
}

/* ------------------------------ 行尾操作 ------------------------------ */

/** 用这个本机版本建一个实例（名字默认「正式版 1.26.7101.0」）。
 *  建完列表里立刻多一行并选中它，不再额外弹「已创建」——结果本来就看得见。 */
async function createInstanceFrom(pkg: BedrockPackage) {
  const name = `${channelLabel(pkg.channel)} ${pkg.version}`
  const inst = await store.createBedrockInstance(name, pkg.packageFamily)
  if (!inst) return
  await saveExtras({ bedrockInstanceId: inst.id, bedrockInstance: '' })
  void store.refreshBedrockMount(inst.id)
}

/** 管理这个实例的内容（世界 / 资源包 / 行为包 / 模组）。 */
async function manageInstance(inst: GameInstance) {
  if (activeInstanceId.value !== inst.id) await saveExtras({ bedrockInstanceId: inst.id, bedrockInstance: '' })
  void store.routerPush(`/bedrock/${inst.id}/worlds`)
}

/** 行尾齿轮 → 版本设置页（先把该实例选上，设置页才对着它）。 */
async function openSetup(inst: GameInstance) {
  if (activeInstanceId.value !== inst.id) await saveExtras({ bedrockInstanceId: inst.id, bedrockInstance: '' })
  store.openSubPage({ kind: 'bedrockSetup' })
}

/** 打开本机包的安装位置。 */
async function openPackageDir(pkg: BedrockPackage) {
  try {
    await call('open_folder_in_explorer', { path: pkg.installLocation })
  } catch (e) {
    toast.error(t('bc.openDirFailed', { error: (e as Error).message }))
  }
}

/** 删除实例（二级确认）：存档与资源包目录会一起删掉。 */
async function removeInstance(inst: GameInstance) {
  const ok = await confirmDialog({
    title: t('bc.deleteTitle'),
    message: t('bc.deleteMessage', { name: inst.name }),
    confirmText: t('bc.delete'),
    danger: true,
  })
  if (!ok) return
  await store.deleteBedrockInstance(inst.id)
  if (activeInstanceId.value === inst.id) await saveExtras({ bedrockInstanceId: '' })
}

/** 去下载页装一个基岩版（本机一个都没有时的出口）。 */
function goDownload() {
  store.setView('download')
}

/* ------------------------------ 文件夹 ------------------------------ */

/**
 * 实例选择页底部的「文件夹」清单：基岩版的存档与内容都藏在商店包的数据目录下，
 * 想自己放存档 / 资源包 / 皮肤时，得能看见这些路径并且直接打开。
 * （版本设置页只负责设置当前选中的实例，不再重复这一份清单。）
 */
const installerDir = ref('')

/** 当前选中实例的数据挂载状态（没选实例时为空）。 */
const activeMount = computed(() =>
  activeInstanceId.value ? store.bedrockMounts[activeInstanceId.value] ?? null : null,
)

/** 游戏实际读的数据目录：实例挂载优先，其次选中的本机包。 */
const dataDir = computed(() => {
  const inst = store.bedrockInstances.find((i) => i.id === activeInstanceId.value)
  if (inst) {
    const mount = store.bedrockMounts[inst.id]
    return mount?.localState ?? ''
  }
  const pkg =
    sortedPackages.value.find((p) => p.packageFamily === activePackageFamily.value) ??
    sortedPackages.value[0]
  return pkg?.localState ?? ''
})

function joinPath(base: string, name: string) {
  if (!base) return ''
  return `${base.replace(/[\\/]+$/, '')}\\${name}`
}

const folderRows = computed(() => {
  const rows: { label: string; hint: string; path: string }[] = []
  if (activeMount.value?.instanceDir) {
    rows.push({
      label: t('bc.folderInstance'),
      hint: t('bc.folderInstanceHint'),
      path: activeMount.value.instanceDir,
    })
  }
  rows.push({
    label: t('bc.folderData'),
    hint: t('bc.folderDataHint'),
    path: dataDir.value,
  })
  rows.push({
    label: t('bc.folderWorlds'),
    hint: t('bc.folderWorldsHint'),
    path: joinPath(dataDir.value, 'minecraftWorlds'),
  })
  rows.push({
    label: t('bc.folderGames'),
    hint: t('bc.folderGamesHint'),
    path: joinPath(dataDir.value, 'games'),
  })
  if (installerDir.value) {
    rows.push({
      label: t('bc.folderInstallers'),
      hint: t('bc.folderInstallersHint'),
      path: installerDir.value,
    })
  }
  return rows.filter((r) => r.path)
})

async function openPath(path: string) {
  try {
    await call('open_folder_in_explorer', { path })
  } catch (e) {
    toast.error(t('bc.openDirFailed', { error: (e as Error).message }))
  }
}

onMounted(() => {
  void store.refreshBedrock()
  void store.refreshBedrockInstances()
  for (const inst of store.bedrockInstances) void store.refreshBedrockMount(inst.id)
  void (async () => {
    try {
      installerDir.value = await call<string>('bedrock_installer_dir')
    } catch {
      installerDir.value = ''
    }
  })()
})
</script>

<template>
  <div class="page-view active sub-page bedrock-sub-page">
    <!-- 一个基岩版都没有：给出去下载的出口，而不是空列表 -->
    <div
      v-if="!store.bedrockInstances.length && !sortedPackages.length"
      class="empty-state"
    >
      <AlxIcon name="info" :size="32" />
      <div>{{ t('bc.noBedrock') }}</div>
      <button type="button" class="btn-sub" @click="goDownload">{{ t('bc.goDownload') }}</button>
    </div>

    <template v-else>
      <!-- 实例（独立存档） -->
      <div
        v-for="g in groups.filter((x) => x.key === 'instances')"
        :key="g.key"
        class="version-card version-group"
        :class="{ open: isGroupOpen(g.key) }"
      >
        <button type="button" class="version-group-header" @click="toggleGroup(g.key)">
          <span>{{ t(g.title) }} ({{ g.count }})</span>
          <AlxIcon name="chevron-down" :size="18" class="version-group-chevron" />
        </button>
        <div class="version-group-body">
          <div class="version-group-inner" :inert="!isGroupOpen(g.key)">
            <div
              v-for="inst in store.bedrockInstances"
              :key="inst.id"
              class="list-item list-clickable"
              :title="store.bedrockMounts[inst.id]?.instanceDir ?? inst.name"
              @click="chooseInstance(inst.id)"
            >
              <div class="item-left">
                <div class="item-icon">
                  <img :src="bedrockRowIcon('release')" width="20" height="20" alt="" />
                </div>
                <div class="item-info">
                  <div class="item-title">
                    {{ inst.name }}
                    <span v-if="activeInstanceId === inst.id" class="run-badge">{{ t('bc.inUse') }}</span>
                  </div>
                  <div class="item-desc">{{ instanceDesc(inst) }}</div>
                </div>
              </div>
              <div class="item-actions" @click.stop>
                <button type="button" class="item-action" :title="t('bc.manageContent')" @click="manageInstance(inst)">
                  <AlxIcon name="folder" :size="16" />
                </button>
                <button type="button" class="item-action" :title="t('bedrock.instanceSetup')" @click="openSetup(inst)">
                  <AlxIcon name="settings" :size="16" />
                </button>
                <button
                  type="button"
                  class="item-action danger"
                  :title="t('bedrock.deleteInstance')"
                  @click="removeInstance(inst)"
                >
                  <AlxIcon name="trash" :size="16" />
                </button>
              </div>
            </div>
            <div v-if="!store.bedrockInstances.length" class="version-group-empty">
              {{ t('bc.noInstances') }}
            </div>
          </div>
        </div>
      </div>

      <!-- 本机版本（共用存档） -->
      <div
        v-for="g in groups.filter((x) => x.key === 'packages')"
        :key="g.key"
        class="version-card version-group"
        :class="{ open: isGroupOpen(g.key) }"
      >
        <button type="button" class="version-group-header" @click="toggleGroup(g.key)">
          <span>{{ t(g.title) }} ({{ g.count }})</span>
          <AlxIcon name="chevron-down" :size="18" class="version-group-chevron" />
        </button>
        <div class="version-group-body">
          <div class="version-group-inner" :inert="!isGroupOpen(g.key)">
            <div
              v-for="pkg in sortedPackages"
              :key="pkg.packageFamily"
              class="list-item list-clickable"
              :title="pkg.installLocation"
              @click="choosePackage(pkg.packageFamily)"
            >
              <div class="item-left">
                <div class="item-icon">
                  <img :src="bedrockRowIcon(pkg.channel)" width="20" height="20" alt="" />
                </div>
                <div class="item-info">
                  <div class="item-title">
                    {{ channelLabel(pkg.channel) }} {{ pkg.version }}
                    <span v-if="activePackageFamily === pkg.packageFamily" class="run-badge">
                      {{ t('bc.inUse') }}
                    </span>
                  </div>
                  <div class="item-desc">{{ packageDesc(pkg) }}</div>
                </div>
              </div>
              <div class="item-actions" @click.stop>
                <button
                  type="button"
                  class="item-action"
                  :title="t('bc.openInstallDir')"
                  @click="openPackageDir(pkg)"
                >
                  <AlxIcon name="folder" :size="16" />
                </button>
                <button type="button" class="item-action" :title="t('bc.createFromVersion')" @click="createInstanceFrom(pkg)">
                  <AlxIcon name="plus" :size="16" />
                </button>
              </div>
            </div>
            <div v-if="!sortedPackages.length" class="version-group-empty">
              {{ t('bc.noPackages') }}
            </div>
          </div>
        </div>
      </div>

      <!-- 文件夹：存档 / 内容 / 安装包的实际落地位置，能看见也能直接打开 -->
      <div v-if="folderRows.length" class="version-card version-group open">
        <div class="version-group-header static">
          <span>{{ t('bc.folders') }} ({{ folderRows.length }})</span>
        </div>
        <div class="version-group-body">
          <div class="version-group-inner">
            <div v-for="row in folderRows" :key="row.label" class="list-item">
              <div class="item-left">
                <div class="item-icon">
                  <AlxIcon name="folder" :size="18" />
                </div>
                <div class="item-info">
                  <div class="item-title">{{ row.label }}</div>
                  <div class="item-desc path-desc" :title="row.path">{{ row.path }}</div>
                </div>
              </div>
              <div class="item-actions" @click.stop>
                <button type="button" class="item-action" :title="row.hint" @click="openPath(row.path)">
                  <AlxIcon name="folder" :size="16" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
/* 行尾操作：默认淡显，悬停整行时完全显形（与 Java 版实例选择一致） */
.item-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  opacity: 0.45;
  transition: opacity var(--alx-dur-hover);
}
.list-item:hover .item-actions {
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
.item-action.danger:hover {
  color: #e5484d;
}

/* 文件夹卡片的标题不可点（没有折叠行为） */
.version-group-header.static {
  cursor: default;
}
/* 路径一行显示，超出用省略号，title 里给完整路径 */
.path-desc {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 「当前使用」胶囊：与 Java 版的运行态徽标同一规格 */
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
  color: var(--text-sub);
  background: transparent;
  border: 1px solid var(--border-light);
}
</style>



