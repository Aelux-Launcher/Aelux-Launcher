/**
 * 基岩版版本设置页（副页面）。
 *
 * 这里是「设置当前选中的这个实例」，不是选版本的地方：
 *   当前实例（实例名 / 启动的商店包 / 实例目录）、启动选项（存档隔离）、
 *   游戏数据（挂载目录与挂载状态）、本机版本（包类型与安装位置）。
 * 切换实例在「实例选择」和首页右栏做，页内不再放一份多版本下拉。
 */
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useAppStore } from '../stores/app'
import AlxIcon from '../components/AlxIcon.vue'
import AlxSelect from '../components/AlxSelect.vue'
import SettingGroup from '../components/SettingGroup.vue'
import { toast } from '../lib/toast'
import { call, kvGet } from '../lib/bridge'
import { openDialog } from '../lib/dialogs'
import { readExtras } from './SettingsModel'
import { t } from '../lib/i18n'
import type { BedrockPackage, BedrockSkin, GameInstance } from '../lib/bindings'

const store = useAppStore()

function channelLabel(channel: string): string {
  if (channel === 'beta') return t('bc.channelBeta')
  return channel === 'preview' ? t('bc.channelPreview') : t('bc.channelRelease')
}

function packTypeLabel(pkg: BedrockPackage): string {
  return pkg.gdk ? 'GDK（MSIXVC）' : 'UWP（appx）'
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

/** 当前生效的本机包：实例绑定的本地版本 id 优先，否则用户选过的版本键，最后取版本最高的。 */
const activePackage = computed<BedrockPackage | null>(() => {
  if (activeInstance.value) {
    const localId = activeInstance.value.loaderVersion ?? ''
    if (localId && localId !== 'portable') {
      const bound = store.bedrockPackages.find((p) => p.localId === localId)
      if (bound) return bound
    }
    const family = activeInstance.value.versionId ?? ''
    return store.bedrockPackages.find((p) => p.packageFamily === family) ?? null
  }
  const picked = readExtras(store.settings).bedrockInstance
  return (
    store.bedrockPackages.find((p) => p.id === picked) ??
    store.bedrockPackages.find((p) => p.packageFamily === picked) ??
    sortedPackages.value[0] ??
    null
  )
})

/** 该实例的数据目录挂载状态（进页面读一次，操作后刷新）。 */
const mount = computed(() =>
  activeInstance.value ? store.bedrockMounts[activeInstance.value.id] ?? null : null,
)

/** 读不到挂载状态的原因：界面直接显示，不再无限「获取中」。 */
const mountError = computed(() =>
  activeInstance.value ? store.bedrockMountErrors[activeInstance.value.id] ?? '' : '',
)

/* --------------------------- GDK 便携版实例 --------------------------- */

/** 是不是 GDK 便携实例（直接跑解包目录里的 exe，不绑商店包）。 */
const isPortable = computed(
  () => !!mount.value?.portable || activeInstance.value?.versionId === 'portable',
)

/** 解包目录（从主程序路径取父目录；目录被挪走时为空）。 */
const portableDir = computed(() => {
  const exe = mount.value?.gameExe ?? ''
  if (!exe) return ''
  const idx = Math.max(exe.lastIndexOf('\\'), exe.lastIndexOf('/'))
  return idx > 0 ? exe.slice(0, idx) : exe
})

/* ------------------------------ 版本隔离 ------------------------------ */

/** 全局隔离模式（与内核同一个 kv 键）。 */
const globalIsolation = ref('all')

const GLOBAL_ISOLATION_LABEL: Record<string, string> = {
  off: '关闭',
  modded: '隔离可安装 Mod 的版本',
  nonRelease: '隔离非正式版',
  moddedNonRelease: '隔离可安装 Mod 的版本与非正式版',
  all: '隔离所有版本',
}

/** 单版本隔离：follow 跟随全局 / on 强制隔离 / off 强制共用存档。 */
const instanceIsolation = computed(() => activeInstance.value?.id ?? '')

const isolationChoice = ref<'follow' | 'on' | 'off'>('follow')

const ISOLATION_OPTIONS = [
  { value: 'follow', label: '跟随全局设置' },
  { value: 'on', label: '开启隔离' },
  { value: 'off', label: '关闭隔离' },
]

const isolationDesc = computed(() => {
  if (isolationChoice.value === 'on') return '这个实例用自己的存档与内容目录'
  if (isolationChoice.value === 'off') return '与系统里其它版本共用存档'
  const global = GLOBAL_ISOLATION_LABEL[globalIsolation.value] ?? '关闭'
  return `跟随全局：${global}`
})

/** 读隔离偏好（全局在 `isolation:global`，单版本在 `instance-settings:<id>`）。 */
async function loadIsolation() {
  try {
    const raw = await kvGet('isolation:global')
    const key = String(raw ?? '').trim()
    if (key) globalIsolation.value = key
  } catch {
    globalIsolation.value = 'all'
  }
  const id = instanceIsolation.value
  if (!id) {
    isolationChoice.value = 'follow'
    return
  }
  try {
    const saved = await kvGet(`instance-settings:${id}`)
    const parsed = saved ? (JSON.parse(saved) as Record<string, unknown>) : {}
    const value = String(parsed.isolation ?? 'follow')
    isolationChoice.value = value === 'on' || value === 'off' ? value : 'follow'
  } catch {
    isolationChoice.value = 'follow'
  }
}

/** 写回单版本隔离：读改写整份 instance-settings，别把其它字段冲掉。 */
async function setInstanceIsolation(value: string) {
  const id = instanceIsolation.value
  isolationChoice.value = value === 'on' || value === 'off' ? value : 'follow'
  if (!id) return
  try {
    const raw = await kvGet(`instance-settings:${id}`)
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    parsed.isolation = isolationChoice.value
    await call('kv_set', {
      key: `instance-settings:${id}`,
      value: JSON.stringify(parsed),
    })
  } catch (e) {
    toast.error(t('bc.saveFailed', { error: (e as Error).message }))
  }
}

/* ------------------------------ 目录与挂载 ------------------------------ */

/** 立即把实例目录挂成当前游戏数据（只挂载，不启动）。 */
const mounting = ref(false)
async function mountNow() {
  const inst = activeInstance.value
  if (!inst || mounting.value) return
  mounting.value = true
  try {
    await call<null | Record<string, unknown>>('bedrock_instance_mount', { id: inst.id })
    await store.refreshBedrockMount(inst.id)
  } catch (e) {
    toast.error(t('bc.mountFailed', { error: (e as Error).message }))
  } finally {
    mounting.value = false
  }
}

/** 摘掉挂载：游戏数据目录还给系统共用存档（有备份就还原原名）。 */
const unmounting = ref(false)
async function unmountNow() {
  const inst = activeInstance.value
  if (!inst || unmounting.value) return
  unmounting.value = true
  try {
    await call<null | Record<string, unknown>>('bedrock_instance_unmount', { id: inst.id })
    await store.refreshBedrockMount(inst.id)
  } catch (e) {
    toast.error(t('bc.unmountFailed', { error: (e as Error).message }))
  } finally {
    unmounting.value = false
  }
}

/** 去「实例选择」：没选实例时唯一的去处。 */
function goInstanceSelect() {
  store.openSubPage({ kind: 'bedrockSelect' })
}

/* -------------------------------- 皮肤 -------------------------------- */

/** 皮肤包写到这个包族的 LocalState 里；没绑实例时内核取本机第一个包。 */
const skinFamily = computed(() => activePackage.value?.packageFamily ?? null)

const skins = ref<BedrockSkin[]>([])
const skinBusy = ref(false)

/** 皮肤站账户（外置登录 third）：按 UUID 才能查到它的令牌。 */
const skinAccounts = computed(() => store.accounts.filter((a) => a.type === 'third'))
const skinAccount = ref('')

async function loadSkins() {
  try {
    skins.value = await call<BedrockSkin[]>('bedrock_skin_list', {
      packageFamily: skinFamily.value,
    })
  } catch {
    skins.value = []
  }
  if (!skinAccount.value && skinAccounts.value.length === 1) {
    skinAccount.value = skinAccounts.value[0].uuid
  }
}

/** 从本地 PNG 导入：文件名当皮肤名，游戏里按这个名字显示。 */
async function importSkinFromFile() {
  if (skinBusy.value) return
  const picked = await openDialog({
    title: '选择皮肤图片',
    filters: [{ name: '皮肤图片', extensions: ['png'] }],
  })
  if (typeof picked !== 'string') return
  const name = (picked.split(/[\\/]/).pop() ?? '').replace(/\.png$/i, '') || '自定义皮肤'
  skinBusy.value = true
  try {
    await call('bedrock_skin_import_file', {
      packageFamily: skinFamily.value,
      path: picked,
      name,
      slim: false,
    })
    await loadSkins()
  } catch (e) {
    toast.error(`导入失败：${(e as Error).message}`)
  } finally {
    skinBusy.value = false
  }
}

/** 从皮肤站账户拉这个角色的皮肤导进来（只搬皮肤图片，不改登录身份）。 */
async function importSkinFromAccount() {
  if (skinBusy.value || !skinAccount.value) return
  skinBusy.value = true
  try {
    await call('bedrock_skin_import_account', {
      packageFamily: skinFamily.value,
      accountId: skinAccount.value,
    })
    await loadSkins()
  } catch (e) {
    toast.error(`导入失败：${(e as Error).message}`)
  } finally {
    skinBusy.value = false
  }
}

async function removeSkin(skin: BedrockSkin) {
  if (skinBusy.value) return
  skinBusy.value = true
  try {
    await call('bedrock_skin_remove', { packageFamily: skinFamily.value, slug: skin.slug })
    await loadSkins()
  } catch (e) {
    toast.error(`移除失败：${(e as Error).message}`)
  } finally {
    skinBusy.value = false
  }
}

async function openSkinDir() {
  try {
    const path = await call<string>('bedrock_skin_dir', { packageFamily: skinFamily.value })
    await call('open_folder_in_explorer', { path })
  } catch (e) {
    toast.error(t('bc.openDirFailed', { error: (e as Error).message }))
  }
}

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

/* ------------------------------ 文件夹 ------------------------------ */

/** 基岩版安装包目录（`.aelux/installers/bedrock`），进页面取一次。 */
const installerDir = ref('')

function joinPath(base: string, name: string) {
  if (!base) return ''
  return `${base.replace(/[\\/]+$/, '')}\\${name}`
}

/**
 * 版本设置里的「文件夹」清单：基岩版的存档与内容都藏在商店包的数据目录下，
 * 想自己放存档 / 资源包 / 皮肤时必须能看见并直接打开这些路径。
 * （实例选择页只管「选哪个实例」，路径清单留在这里。）
 */
const folderRows = computed(() => {
  const rows: { label: string; hint: string; path: string }[] = []
  if (mount.value?.instanceDir) {
    rows.push({
      label: t('bc.folderInstance'),
      hint: t('bc.folderInstanceHint'),
      path: mount.value.instanceDir,
    })
  }
  const data = mount.value?.localState || activePackage.value?.localState || ''
  rows.push({
    label: t('bc.folderData'),
    hint: t('bc.folderDataHint'),
    path: data,
  })
  rows.push({
    label: t('bc.folderWorlds'),
    hint: t('bc.folderWorldsHint'),
    path: joinPath(data, 'minecraftWorlds'),
  })
  rows.push({
    label: t('bc.folderGames'),
    hint: t('bc.folderGamesHint'),
    path: joinPath(data, 'games'),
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

onMounted(() => {
  void store.refreshBedrock()
  void store.refreshBedrockInstances()
  void loadIsolation()
  void loadSkins()
  void (async () => {
    try {
      installerDir.value = await call<string>('bedrock_installer_dir')
    } catch {
      installerDir.value = ''
    }
  })()
  for (const inst of store.bedrockInstances) void store.refreshBedrockMount(inst.id)
})
</script>

<template>
  <div class="page-view active sub-page bedrock-sub-page">
    <div v-if="!store.bedrockInstances.length && !sortedPackages.length" class="empty-state">
      <AlxIcon name="info" :size="32" />
      <div>{{ t('bc.noBedrock') }}</div>
      <button type="button" class="btn-sub" @click="store.setView('download')">{{ t('bc.goDownload') }}</button>
    </div>

    <template v-else>
      <!-- 当前实例：实例名 / 这个实例要拉起的商店包 / 实例目录 -->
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
            {{ t('bc.launchVersion') }}
            <div class="setting-desc">
              {{
                isPortable
                  ? t('bc.portableTag')
                  : activePackage
                    ? `${channelLabel(activePackage.channel)} · ${packTypeLabel(activePackage)}`
                    : t('bc.loading')
              }}
            </div>
          </div>
          <div class="row-buttons">
            <span class="item-meta">
              {{ isPortable ? activeInstance.version : (activePackage?.version ?? t('bc.loading')) }}
            </span>
            <button
              type="button"
              class="btn-sub"
              @click="openDir(isPortable ? portableDir : activePackage?.installLocation)"
            >
              {{ t('bc.openInstallDir') }}
            </button>
          </div>
        </div>
        <!-- 便携实例额外一行：解包目录在哪（目录被挪走时直接说找不到） -->
        <div v-if="isPortable" class="setting-row">
          <div class="setting-label">
            {{ t('bc.portableDir') }}
            <div class="setting-desc">{{ portableDir || t('bc.portableMissing') }}</div>
          </div>
          <button type="button" class="btn-sub" :disabled="!portableDir" @click="openDir(portableDir)">
            {{ t('bc.openDir') }}
          </button>
        </div>
        <div class="setting-row">
          <div class="setting-label">
            {{ t('bc.instanceDir') }}
            <div class="setting-desc">
              {{ mount?.instanceDir || mountError || t('bc.loading') }}
            </div>
          </div>
          <div class="row-buttons">
            <button
              v-if="mountError"
              type="button"
              class="btn-sub"
              @click="activeInstance && store.refreshBedrockMount(activeInstance.id)"
            >
              重试
            </button>
            <button type="button" class="btn-sub" @click="openDir(mount?.instanceDir)">{{ t('bc.openDir') }}</button>
          </div>
        </div>
      </SettingGroup>

      <!-- 没选实例：只能启动本机包，存档是系统共用的 -->
      <SettingGroup v-else-if="activePackage" :title="t('bc.localVersion')" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            {{ t('bc.versionCode') }}
            <div class="setting-desc">{{ channelLabel(activePackage.channel) }} · {{ packTypeLabel(activePackage) }}</div>
          </div>
          <div class="row-buttons">
            <span class="item-meta">{{ activePackage.version }}</span>
            <button type="button" class="btn-sub" @click="openDir(activePackage.installLocation)">
              {{ t('bc.openInstallDir') }}
            </button>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-label">
            {{ t('bc.sharedSave') }}
            <div class="setting-desc">系统里的存档，直接启动不走实例目录</div>
          </div>
          <button type="button" class="btn-sub" @click="goInstanceSelect">{{ t('bc.groupInstances') }}</button>
        </div>
      </SettingGroup>

      <!-- 启动选项：这个实例用独立存档还是跟系统共用 -->
      <SettingGroup v-if="activeInstance" title="启动选项" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            版本隔离
            <div class="setting-desc">{{ isolationDesc }}</div>
          </div>
          <AlxSelect
            :model-value="isolationChoice"
            :options="ISOLATION_OPTIONS"
            @update:model-value="setInstanceIsolation"
          />
        </div>
      </SettingGroup>

      <!-- 游戏数据：挂载到哪个 LocalState -->
      <SettingGroup v-if="activeInstance" title="游戏数据" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            {{ t('bc.gameDataDir') }}
            <div class="setting-desc">{{ mount?.localState || t('bc.loading') }}</div>
          </div>
          <div class="row-buttons">
            <button
              v-if="!mount?.active"
              type="button"
              class="btn-sub"
              :disabled="mounting || !mount"
              @click="mountNow"
            >
              {{ mounting ? t('bc.mounting') : t('bc.mountNow') }}
            </button>
            <button
              v-else
              type="button"
              class="btn-sub"
              :disabled="unmounting"
              @click="unmountNow"
            >
              {{ unmounting ? t('bc.unmounting') : t('bc.unmountNow') }}
            </button>
            <button type="button" class="btn-sub" @click="openDir(mount?.localState)">{{ t('bc.openDir') }}</button>
          </div>
        </div>
      </SettingGroup>

      <!-- 文件夹：存档 / 内容 / 安装包的实际落地位置，能看见也能直接打开 -->
      <SettingGroup v-if="folderRows.length" :title="t('bc.folders')" :collapsible="false">
        <div v-for="row in folderRows" :key="row.label" class="setting-row">
          <div class="setting-label">
            {{ row.label }}
            <div class="setting-desc path-desc" :title="row.path">{{ row.path }}</div>
          </div>
          <button type="button" class="btn-sub" :title="row.hint" @click="openDir(row.path)">
            {{ t('bc.openDir') }}
          </button>
        </div>
      </SettingGroup>

      <!-- 皮肤：写进游戏的 development_skin_packs，进游戏的角色 → 皮肤里选 -->
      <SettingGroup title="皮肤" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            自定义皮肤
            <div class="setting-desc">
              {{
                skins.length
                  ? `已导入 ${skins.length} 个 · 进游戏「角色 → 皮肤」里选用`
                  : '还没有导入皮肤'
              }}
            </div>
          </div>
          <div class="row-buttons">
            <button
              type="button"
              class="btn-sub"
              :disabled="skinBusy"
              :title="'从本地 PNG 导入（64×64 / 64×32，或 64 的整数倍方图）'"
              @click="importSkinFromFile"
            >
              从图片导入
            </button>
            <AlxSelect
              v-if="skinAccounts.length > 1"
              v-model="skinAccount"
              class="skin-account-select"
              :options="skinAccounts.map((a) => ({ value: a.uuid, label: a.username }))"
            />
            <button
              type="button"
              class="btn-sub"
              :disabled="skinBusy || !skinAccounts.length"
              :title="
                skinAccounts.length
                  ? '把这个皮肤站角色身上的皮肤图片导进来（只搬图片，不改登录身份）'
                  : '还没有皮肤站账户，先在账户页登录外置账户'
              "
              @click="importSkinFromAccount"
            >
              从皮肤站导入
            </button>
            <button type="button" class="btn-sub" @click="openSkinDir">打开目录</button>
          </div>
        </div>
        <div v-for="skin in skins" :key="skin.slug" class="setting-row">
          <div class="setting-label">
            {{ skin.name }}
            <div class="setting-desc">
              {{ skin.source === 'account' ? '皮肤站' : '本地图片' }} ·
              {{ skin.slim ? '纤细模型' : '经典模型' }}
            </div>
          </div>
          <button type="button" class="btn-sub" :disabled="skinBusy" @click="removeSkin(skin)">
            移除
          </button>
        </div>
      </SettingGroup>

      <!-- 本机版本：商店包本身的信息（选没选实例都显示） -->
      <SettingGroup v-if="activeInstance && activePackage" :title="t('bc.localVersion')" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            {{ t('bc.versionCode') }}
            <div class="setting-desc">{{ channelLabel(activePackage.channel) }} · {{ packTypeLabel(activePackage) }}</div>
          </div>
          <div class="row-buttons">
            <span class="item-meta">{{ activePackage.version }}</span>
            <button type="button" class="btn-sub" @click="openDir(activePackage.installLocation)">
              {{ t('bc.openInstallDir') }}
            </button>
          </div>
        </div>
      </SettingGroup>
    </template>
  </div>
</template>

<style scoped>
/* 路径一行显示，超出用省略号（完整路径看 title） */
.path-desc {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* setting-row 右侧放按钮时保持一行、按钮不换行也不被压缩（与其它面板同一手感） */
.row-buttons {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* 按钮不换行、不被压成文字宽：左右留内边距才像个按钮 */
.setting-row .btn-sub {
  flex: 0 0 auto;
  padding: 0 14px;
  white-space: nowrap;
}

/* 路径这类长文本允许折行，别把右侧按钮挤出面板 */
.setting-row > .setting-label {
  min-width: 0;
}

.setting-row .setting-desc {
  word-break: break-all;
  overflow-wrap: anywhere;
}

/* 多个皮肤站账户时的选择器：与按钮同高，不撑宽行 */
.skin-account-select {
  flex: 0 0 auto;
  width: 132px;
}
</style>
