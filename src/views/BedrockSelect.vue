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
import { openDialog } from '../lib/dialogs'
import { confirmDialog } from '../lib/dialog'
import { extrasPatch, readExtras, type SettingsExtras } from './SettingsModel'
import { t } from '../lib/i18n'
import { bedrockRowIcon } from '../lib/bedrockIcons'
import type { BedrockPackage, GameInstance } from '../lib/bindings'

const store = useAppStore()

/** 通道名（正式 / Beta / 预览）。 */
function channelLabel(channel: string): string {
  if (channel === 'beta') return t('bc.channelBeta')
  return channel === 'preview' ? t('bc.channelPreview') : t('bc.channelRelease')
}

/** 当前选中的实例 id（写进界面偏好，和启动页共用同一份；失效时回落最新实例）。 */
const activeInstanceId = computed(() => {
  const extras = readExtras(store.settings)
  if (extras.bedrockInstanceId) {
    const hit = store.bedrockInstances.find((i) => i.id === extras.bedrockInstanceId)
    if (hit) return hit.id
  }
  if (extras.bedrockInstance) return ''
  return store.bedrockInstances[0]?.id ?? ''
})

/** 当前选中的本机版本键（新值存 pkg.id，兼容旧包族名）。 */
const activePackageId = computed(() => {
  const extras = readExtras(store.settings)
  if (activeInstanceId.value) return ''
  const picked = extras.bedrockInstance
  const hit =
    sortedPackages.value.find((p) => p.id === picked) ??
    sortedPackages.value.find((p) => p.packageFamily === picked)
  return hit?.id ?? sortedPackages.value[0]?.id ?? ''
})

/** 外部本机包按版本号逐段降序（1.21.114.1 > 1.21.99.2）。
 *  只列系统注册的外部版本（managed=false）——启动器自己下载的版本已经自动成了实例，
 *  不能在这里再以「本机版本（共用存档）」重复出现。 */
const sortedPackages = computed(() =>
  [...store.bedrockPackages]
    .filter((p) => !p.managed)
    .sort((a, b) => {
      const pa = a.version.split('.').map((n) => Number(n) || 0)
      const pb = b.version.split('.').map((n) => Number(n) || 0)
      for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pb[i] ?? 0) - (pa[i] ?? 0)
        if (d !== 0) return d
      }
      return 0
    }),
)

/** 启动器已下载、但对应实例被删掉的本地版本：单独给「重新建实例」入口，避免下过却被藏起来。 */
const orphanLocalPackages = computed(() => {
  const used = new Set(
    store.bedrockInstances.map((i) => i.loaderVersion).filter((v): v is string => !!v),
  )
  return store.bedrockPackages
    .filter((p) => p.managed && p.localId && !used.has(p.localId))
    .sort((a, b) => compareVersionsDesc(a.version, b.version))
})

function compareVersionsDesc(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number(n) || 0)
  const pb = b.split('.').map((n) => Number(n) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] ?? 0) - (pa[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/* ------------------------------ 分组与折叠 ------------------------------ */

const groups = computed(() =>
  [
    { key: 'instances', title: 'bc.groupInstances', count: store.bedrockInstances.length },
    { key: 'saved', title: 'bc.groupSaved', count: orphanLocalPackages.value.length },
    { key: 'packages', title: 'bc.groupPackages', count: sortedPackages.value.length },
  ].filter((g) => g.count > 0),
)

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

/** 本机外部版本行副文本：来源（系统注册）+ 共用存档提示。 */
function packageDesc(pkg: BedrockPackage): string {
  return [pkg.gdk ? 'GDK' : 'UWP', '系统已装', t('bc.sharedSave')].join(' · ')
}

/* ------------------------------ 空态导入 ------------------------------ */

const importingPortable = ref(false)

/** 空态/导入入口：把已解包的 GDK 目录登记成便携实例（不复制游戏文件）。 */
async function importPortableDir() {
  if (importingPortable.value) return
  const picked = await openDialog({ directory: true, multiple: false })
  const path = typeof picked === 'string' ? picked : Array.isArray(picked) ? picked[0] ?? '' : ''
  if (!path) return
  importingPortable.value = true
  try {
    const inst = await store.importBedrockPortable(path)
    if (!inst) return
    await saveExtras({ bedrockInstanceId: inst.id, bedrockInstance: '' })
    void store.refreshBedrockMount(inst.id)
    store.setView('home')
  } finally {
    importingPortable.value = false
  }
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
async function choosePackage(pkg: BedrockPackage) {
  await saveExtras({ bedrockInstance: pkg.id, bedrockInstanceId: '' })
  store.setView('home')
}

/* ------------------------------ 行尾操作 ------------------------------ */

/** 用这个本机版本建一个实例（名字默认「正式版 1.26.71.1」）。
 *  建完列表里立刻多一行并选中它，不再额外弹「已创建」——结果本来就看得见。 */
async function createInstanceFrom(pkg: BedrockPackage) {
  const name = `${channelLabel(pkg.channel)} ${pkg.version}`
  const inst = await store.createBedrockInstance(name, pkg.packageFamily, pkg.localId || undefined)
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

onMounted(() => {
  void store.refreshBedrock()
  void store.refreshBedrockInstances()
  for (const inst of store.bedrockInstances) void store.refreshBedrockMount(inst.id)
})
</script>

<template>
  <div class="page-view active sub-page bedrock-sub-page">
    <!-- 一个基岩版都没有：整页居中空态，主/次两个出口 -->
    <div
      v-if="!store.bedrockInstances.length && !sortedPackages.length && !orphanLocalPackages.length"
      class="empty-state bedrock-empty-page"
    >
      <div class="empty-state-icon">
        <AlxIcon name="info" :size="28" />
      </div>
      <div class="empty-title">{{ t('bc.noBedrock') }}</div>
      <div class="empty-desc">{{ t('bc.noBedrockDesc') }}</div>
      <div class="empty-actions">
        <button type="button" class="btn-download" @click="goDownload">{{ t('bc.goDownload') }}</button>
        <button
          type="button"
          class="btn-sub"
          :disabled="importingPortable"
          @click="importPortableDir"
        >
          {{ t('bedrock.importGdk') }}
        </button>
      </div>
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
          <span>{{ t(g.title) }}（{{ g.count }}）</span>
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

      <!-- 已下载但还没建实例的本地版本（删除实例后仍可一键重建） -->
      <div
        v-for="g in groups.filter((x) => x.key === 'saved')"
        :key="g.key"
        class="version-card version-group"
        :class="{ open: isGroupOpen(g.key) }"
      >
        <button type="button" class="version-group-header" @click="toggleGroup(g.key)">
          <span>{{ t(g.title) }}（{{ g.count }}）</span>
          <AlxIcon name="chevron-down" :size="18" class="version-group-chevron" />
        </button>
        <div class="version-group-body">
          <div class="version-group-inner" :inert="!isGroupOpen(g.key)">
            <div
              v-for="pkg in orphanLocalPackages"
              :key="pkg.id"
              class="list-item list-clickable"
              :title="pkg.installLocation"
              @click="createInstanceFrom(pkg)"
            >
              <div class="item-left">
                <div class="item-icon">
                  <img :src="bedrockRowIcon(pkg.channel)" width="20" height="20" alt="" />
                </div>
                <div class="item-info">
                  <div class="item-title">{{ channelLabel(pkg.channel) }} {{ pkg.version }}</div>
                  <div class="item-desc">本地版本库 · 尚未创建实例</div>
                </div>
              </div>
              <div class="item-actions" @click.stop>
                <button
                  type="button"
                  class="item-action"
                  :title="t('bc.createFromVersion')"
                  @click="createInstanceFrom(pkg)"
                >
                  <AlxIcon name="plus" :size="16" />
                </button>
              </div>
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
          <span>{{ t(g.title) }}（{{ g.count }}）</span>
          <AlxIcon name="chevron-down" :size="18" class="version-group-chevron" />
        </button>
        <div class="version-group-body">
          <div class="version-group-inner" :inert="!isGroupOpen(g.key)">
            <div
              v-for="pkg in sortedPackages"
              :key="pkg.id"
              class="list-item list-clickable"
              :title="pkg.installLocation"
              @click="choosePackage(pkg)"
            >
              <div class="item-left">
                <div class="item-icon">
                  <img :src="bedrockRowIcon(pkg.channel)" width="20" height="20" alt="" />
                </div>
                <div class="item-info">
                  <div class="item-title">
                    {{ channelLabel(pkg.channel) }} {{ pkg.version }}
                    <span v-if="activePackageId === pkg.id" class="run-badge">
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



