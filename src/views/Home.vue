<script setup lang="ts">
/**
 * 启动页（设计稿规格：内容靠右）：
 *   登录方式展示（跟随 store 偏好 / 当前会话，本页不选择）
 *   → 档案区（头像 + 玩家名）→ 启动按钮 + 实例选择 / 版本设置副按钮。
 * 启动进度不跳转下载任务页，而是把右栏切换为居中的进度面板；
 * 启动失败用全局弹窗展示原因，面板随即回到常规启动页。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useAppStore } from '../stores/app'
import { toast } from '../lib/toast'
import { promptDialog, confirmDialog } from '../lib/dialog'
import { call } from '../lib/bridge'
import AlxIcon from '../components/AlxIcon.vue'
import AlxModal from '../components/AlxModal.vue'
import AccountAvatar from '../components/AccountAvatar.vue'
import MicrosoftLoginModal from '../components/MicrosoftLoginModal.vue'
import { extrasPatch, readExtras } from './SettingsModel'

/** 登录方式（与 store 偏好一致） */
type LoginMode = 'official' | 'third' | 'offline'

/** 登录方式 → 展示文案（启动页左上角单个徽标） */
const MODE_LABEL: Record<LoginMode, string> = {
  official: '正版',
  third: '外置登录',
  offline: '离线',
}

const SESSION_LABEL: Record<string, string> = {
  microsoft: '正版（微软账号）',
  third: '外置登录',
  offline: '离线',
}

const LOADER_LABEL: Record<string, string> = {
  vanilla: '原版',
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
}

const store = useAppStore()

/** 启动中：只看「当前选中的实例」是否在启动（多开时另一个实例在启动不该锁住本实例的按钮）。 */
const launching = computed(() => {
  const id = store.selectedInstance?.id
  if (!id) return false
  const state = store.launchStateOf(id)
  return !!state && !state.done
})

/**
 * 启动页展示的登录方式：已登录跟随会话类型，未登录跟随偏好设置。
 * 本页只展示不选择——偏好由登录动作 / 设置页更新（store.setLoginMode）。
 */
const displayMode = computed<LoginMode>(() => {
  if (store.session) {
    return store.session.type === 'offline' ? 'offline' : store.session.type === 'third' ? 'third' : 'official'
  }
  return store.loginMode
})

const selected = computed(() => store.selectedInstance)
const selectedLoader = computed(() =>
  selected.value ? (LOADER_LABEL[selected.value.loader ?? 'vanilla'] ?? '原版') : null,
)

/** 第三方登录展示的认证服务器名（默认取列表里的第一台，如 LittleSkin）。 */
const thirdLabel = computed(() => store.authServers[0]?.name ?? '第三方')

/** 登录方式徽标文本：外置登录统一显示「外置登录」，不再区分服务器名。 */
const modeLabel = computed(() => MODE_LABEL[displayMode.value])

async function handleLaunch() {
  if (!selected.value) {
    store.pushLaunchLog('没有可启动的实例，先去下载一个游戏版本。')
    goDownload()
    return
  }
  store.pushLaunchLog(`准备启动 ${selected.value.name}（${selected.value.version}）…`)
  try {
    const r = await store.launchInstance(selected.value.id)
    if (r?.ok) {
      store.pushLaunchLog(`游戏进程已启动${r.pid ? `（pid ${r.pid}）` : ''}。`)
    } else if (r?.cancelled) {
      // 用户主动结束：日志已由 stopInstance 记录，不按失败处理
    } else {
      // 失败弹窗由下方 watch(launch.error) 统一弹出，这里只记日志
      store.pushLaunchLog(`启动失败：${r?.error ?? '未知错误'}`)
    }
  } catch (e) {
    store.pushLaunchLog(`启动异常：${(e as Error).message}`)
  }
}

/** 第三方登录：用已添加的认证服务器（默认第一个）完成外置鉴权。 */
async function handleThirdLogin() {
  if (store.authServers.length === 0) {
    try {
      await store.loadAuthServers()
    } catch {
      /* 列表加载失败时由下方提示 */
    }
  }
  const server = store.authServers[0]
  if (!server) {
    toast.warning('还没有外置登录服务器，请先在账户页添加')
    return
  }
  const input = await promptDialog({
    title: `登录 ${server.name}`,
    message: '使用该认证服务器的账号密码登录。',
    fields: [
      { key: 'username', label: '用户名', placeholder: '游戏账号' },
      { key: 'password', label: '密码', placeholder: '账号密码' },
    ],
    confirmText: '登录',
  })
  if (!input) return
  try {
    await call('authlib_login', {
      serverId: server.id,
      username: input.username,
      password: input.password,
    })
    await store.loadAccounts()
    await store.restoreSession()
  } catch (e) {
    toast.error(`外置登录失败：${(e as Error).message}`)
  }
}

/** 正版登录：先弹窗确认，再走设备码流（避免一点就跳浏览器）。 */
const microsoftModalOpen = ref(false)

function handleOfficialLogin() {
  microsoftModalOpen.value = true
}

async function startMicrosoftLogin() {
  microsoftModalOpen.value = false
  await store.startMicrosoftLogin()
}

/** 离线登录：以昵称派生离线身份。 */
async function offlineLogin() {
  const r = await promptDialog({
    title: '离线登录',
    message: '输入游戏用户名，将以本地身份进入游戏。',
    fields: [{ key: 'username', label: '用户名', placeholder: '例如 Steve' }],
    confirmText: '登录',
  })
  if (!r) return
  const name = r.username.trim()
  if (!name) {
    toast.warning('用户名不能为空')
    return
  }
  try {
    await store.loginOffline(name)
  } catch (e) {
    toast.error((e as Error).message)
  }
}

/** 没有游戏版本时所有入口（主按钮 / 实例选择 / 版本设置）统一落到下载页，不再弹提示。 */
function goDownload() {
  store.setNav('download', 'original')
  store.setView('download')
}

function openSelect() {
  if (!selected.value) {
    goDownload()
    return
  }
  store.openSubPage({ kind: 'select' })
}

/** 没有任何账户时，主按钮改为「添加账户」→ 账户管理页。 */
function openAccounts() {
  store.openSubPage({ kind: 'accounts' })
}

function openInstanceSetup() {
  if (!selected.value) {
    goDownload()
    return
  }
  store.openSubPage({ kind: 'instance', instanceId: selected.value.id, tab: 'overall' })
}

/* ------------------------------ 启动进度 ------------------------------
 * 居中的镐动画 + 「正在启动游戏」 + 实例名 + 细进度条
 * + 三行信息（当前步骤 / 登录方式 / 启动进度）。失败改用全局弹窗展示。 */

/** 启动阶段（与内核 LaunchProgress.stage 一一对应），用于「当前步骤」取名。 */
const LAUNCH_STAGES = [
  { stage: 'prepare', label: '准备启动' },
  { stage: 'version', label: '读取版本信息' },
  { stage: 'natives', label: '补齐 natives' },
  { stage: 'files', label: '检查 / 补全文件' },
  { stage: 'auth', label: '验证账户' },
  { stage: 'java', label: '准备 Java' },
  { stage: 'classpath', label: '组装启动参数' },
  { stage: 'spawn', label: '启动游戏进程' },
  { stage: 'window', label: '等待游戏窗口出现' },
] as const

const launch = computed(() => store.launchProgress)

/**
 * 启动中与启动成功后的收尾（store 保留约 2s 展示「启动完成」）都显示面板；
 * 失败立刻收起面板，改由全局弹窗展示原因。
 */
const showLaunchPanel = computed(() => {
  const state = launch.value
  if (!state) return false
  return !state.error
})

const launchPct = computed(() => {
  const state = launch.value
  if (!state) return 0
  if (state.done && !state.error) return 100
  if (state.total <= 0) return 0
  return Math.min(100, Math.round((state.current / state.total) * 100))
})

/**
 * 没有真实进度数字时（内核只在「补齐文件」等阶段回传 current/total，
 * 准备阶段 current 一直是 0）不假装 0%，改走不确定进度条，
 * 否则玩家会看到一条 40 秒不动的空进度条。
 */
const launchIndeterminate = computed(() => {
  const state = launch.value
  if (!state) return false
  if (state.done) return false
  return state.total <= 0 || state.current <= 0
})

const launchTargetName = computed(() => {
  const id = launch.value?.instanceId
  return store.instances.find((i) => i.id === id)?.name ?? id ?? ''
})

/** 「当前步骤」文案：优先阶段名，未知阶段回退内核消息。 */
const launchStageLabel = computed(() => {
  const state = launch.value
  if (!state) return '准备中'
  if (state.done && !state.error) return '完成'
  return LAUNCH_STAGES.find((s) => s.stage === state.stage)?.label ?? state.message ?? '准备中'
})

/** 面板标题：进程被内核确认拉起后才切到「启动完成」，随后面板自动收起。 */
const launchTitle = computed(() =>
  launch.value?.done && !launch.value?.error ? '启动完成' : '正在启动游戏',
)

/** 启动失败 → 弹窗展示原因；关闭后回到常规启动页，可选择一键重试。
 *  多开时面板可能正显示别的实例，所以重试与收起都按出错的那个实例发，
 *  不能沿用「当前选中实例」（否则会变成重试另一个实例）。 */
const handledLaunchError = ref('')
watch(
  () => launch.value,
  async (state) => {
    const err = state?.error
    if (!state || !err) return
    const id = state.instanceId
    const key = `${id}::${err}`
    if (handledLaunchError.value === key) return
    handledLaunchError.value = key
    const name = store.instances.find((i) => i.id === id)?.name
    const retry = await confirmDialog({
      title: name ? `「${name}」启动失败` : '启动失败',
      message: err,
      confirmText: '重新启动',
      cancelText: '关闭',
    })
    store.dismissLaunch(id)
    if (retry) {
      try {
        await store.launchInstance(id)
      } catch (e) {
        toast.error(`重新启动失败：${(e as Error).message}`)
      }
    }
  },
)

/* ------------------------------ 结束游戏按钮 ------------------------------
 * 底部动作行（与「实例选择 / 版本设置」同一排、同一位置）：
 *   · 当前实例启动中 → 只显示「结束启动」；
 *   · 当前实例有进程在跑 → 先显示「结束游戏」，后面仍是实例选择 / 版本设置；
 *   · 都没有 → 只有实例选择 / 版本设置。
 * 主按钮保持「启动游戏」，同一实例可以反复启动（多开），不再被结束按钮占用。 */

/** 当前实例在跑的进程数（多开可能大于 1）。 */
const runningCount = computed(() => {
  const id = store.selectedInstance?.id
  if (!id) return 0
  return store.runningInstances.filter((r) => r.instanceId === id).length
})

/** 结束按钮作用的对象：只针对当前实例，不再回落到别的运行中实例。 */
const stopTarget = computed(() => {
  const id = store.selectedInstance?.id
  if (!id) return null
  if (launching.value) return id
  return runningCount.value > 0 ? id : null
})

/** 是不是「启动中」那种结束（文案区分：结束启动 / 结束游戏）。 */
const stopIsLaunch = computed(() => launching.value)

async function handleStopGame() {
  const id = stopTarget.value
  if (!id) return
  await store.stopInstance(id)
}

/* ---------------------------- 基岩版右栏 ---------------------------- */
/** 基岩模式下一次刷新本机已装版本与版本清单（手动点刷新才强制走网络）。 */
function refreshBedrockAll(force = false) {
  void store.refreshBedrock()
  void store.refreshBedrockInstances()
  void store.refreshBedrockVersions(force)
}

/** 按版本号降序排（1.21.114.1 > 1.21.99.2，逐段按数字比），首个就是默认启动那个。 */
const bedrockSorted = computed(() =>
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

/** 主按钮启动的那个版本：优先用户在「实例选择」里选过的，否则版本号最高的。 */
const bedrockPrimary = computed(() => {
  const picked = readExtras(store.settings).bedrockInstance
  const hit = picked ? store.bedrockPackages.find((p) => p.packageFamily === picked) : undefined
  return hit ?? bedrockSorted.value[0] ?? null
})

/** 装了两个以上时，其余版本列在主按钮下面单独点。 */
const bedrockOthers = computed(() =>
  bedrockSorted.value.filter((p) => p.packageFamily !== bedrockPrimary.value?.packageFamily),
)

/** 主按钮副标题：说明启动的是哪个版本 / 哪个实例。 */
const bedrockPrimaryLabel = computed(() => {
  const inst = bedrockActiveInstance.value
  if (inst) {
    // 实例名默认就带版本（「正式版 1.26.7101.0」），这里只补实例总数，不重复通道
    const total = store.bedrockInstances.length > 1 ? ` · 共 ${store.bedrockInstances.length} 个实例` : ''
    return `实例 · ${inst.name}${total}`
  }
  const p = bedrockPrimary.value
  if (!p) return ''
  const label = p.channel === 'preview' ? '预览版' : '正式版'
  const more = bedrockOthers.value.length ? ` · 共 ${store.bedrockPackages.length} 个版本` : ''
  return `${label} ${p.version}${more}`
})

/* 基岩版实例：一个实例 = 一套独立目录（存档 / 资源包），启动前挂到游戏数据位置。
 * 没选实例时退回「直接用系统里那个包启动」，两种形态都保留。 */
const bedrockActiveInstance = computed(() => {
  const id = readExtras(store.settings).bedrockInstanceId
  return id ? store.bedrockInstances.find((i) => i.id === id) ?? null : null
})

/** 当前实例的数据目录挂载状态（进弹窗时读一次，避免每次渲染都查磁盘）。 */
const bedrockActiveMount = computed(() => {
  const id = bedrockActiveInstance.value?.id
  return id ? store.bedrockMounts[id] ?? null : null
})

/** 用当前选中的版本创建一个实例（名字默认「正式版 1.21.114.1」这种）。 */
async function createBedrockInstanceFromPrimary() {
  const pkg = bedrockPrimary.value
  if (!pkg) return
  const channel = pkg.channel === 'preview' ? '预览版' : '正式版'
  const inst = await store.createBedrockInstance(`${channel} ${pkg.version}`, pkg.packageFamily)
  if (!inst) return
  const extras = readExtras(store.settings)
  await store
    .saveSettings(extrasPatch({ ...extras, bedrockInstanceId: inst.id, bedrockInstance: '' }))
    .catch((e: unknown) => toast.error(`保存选择失败：${(e as Error).message}`))
  bedrockPickOpen.value = false
  void store.refreshBedrockMount(inst.id)
}

/* 基岩版的「实例选择 / 版本设置」：实例就是本机装的这几个商店包，
 * 选择结果写进界面偏好（bedrockInstance），下次进来还是这个版本。 */
const bedrockPickOpen = ref(false)
const bedrockSetupOpen = ref(false)

function openBedrockPick() {
  if (!store.bedrockPackages.length && !store.bedrockInstances.length) {
    goDownload()
    return
  }
  bedrockPickOpen.value = true
}

function openBedrockSetup() {
  if (!store.bedrockPackages.length && !store.bedrockInstances.length) {
    goDownload()
    return
  }
  const inst = bedrockActiveInstance.value
  if (inst) void store.refreshBedrockMount(inst.id)
  bedrockSetupOpen.value = true
}

/** 选定一个基岩版实例（独立存档）：主按钮立刻改成启动它，包选择清空。 */
async function chooseBedrockInstance(id: string) {
  const extras = readExtras(store.settings)
  await store
    .saveSettings(extrasPatch({ ...extras, bedrockInstanceId: id, bedrockInstance: '' }))
    .catch((e: unknown) => toast.error(`保存选择失败：${(e as Error).message}`))
  void store.refreshBedrockMount(id)
  bedrockPickOpen.value = false
}

/** 选定一个基岩版实例：写进设置，主按钮立刻改成启动它。 */
function chooseBedrockPackage(packageFamily: string) {
  const extras = readExtras(store.settings)
  store
    .saveSettings(extrasPatch({ ...extras, bedrockInstance: packageFamily, bedrockInstanceId: '' }))
    .catch((e: unknown) => toast.error(`保存选择失败：${(e as Error).message}`))
  bedrockPickOpen.value = false
}

/** 进入实例内容页（世界 / 资源包 / 行为包 / 模组），顺手把这个实例选上。 */
function manageBedrockInstance(inst: { id: string }) {
  const extras = readExtras(store.settings)
  if (extras.bedrockInstanceId !== inst.id) {
    store
      .saveSettings(extrasPatch({ ...extras, bedrockInstanceId: inst.id, bedrockInstance: '' }))
      .catch((e: unknown) => toast.error(`保存选择失败：${(e as Error).message}`))
  }
  bedrockPickOpen.value = false
  void store.routerPush(`/bedrock/${inst.id}/worlds`)
}

/** 删除实例：它的存档目录会一起删掉，先要一句确认。 */async function removeBedrockInstance(inst: { id: string; name: string }) {
  const ok = await confirmDialog({
    title: '删除基岩版实例',
    message: `「${inst.name}」的实例目录（存档 / 资源包）会一起删除，删掉无法恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  await store.deleteBedrockInstance(inst.id)
  const extras = readExtras(store.settings)
  if (extras.bedrockInstanceId === inst.id) {
    await store
      .saveSettings(extrasPatch({ ...extras, bedrockInstanceId: '' }))
      .catch(() => undefined)
  }
  bedrockPickOpen.value = false
}

/** 打开这个基岩版实例在磁盘上的安装位置（实例优先，没实例就看包的安装位置）。 */
async function openBedrockInstanceDir() {
  const inst = bedrockActiveInstance.value
  const path = inst ? (bedrockActiveMount.value?.instanceDir ?? '') : bedrockPrimary.value?.installLocation ?? ''
  if (!path) return
  try {
    await call('open_folder_in_explorer', { path })
  } catch (e) {
    toast.error(`打开目录失败：${(e as Error).message}`)
  }
}

/** 主按钮：选中了实例就启动实例（自带存档隔离），否则直接用系统里的包。 */
function launchPrimaryBedrock() {
  const inst = bedrockActiveInstance.value
  if (inst) {
    void store.launchBedrockInstance(inst.id)
    return
  }
  const pkg = bedrockPrimary.value
  if (pkg) void store.launchBedrock(pkg.packageFamily)
}

onMounted(() => {
  // 同步运行中列表：停止按钮的显隐依赖它（启动器重启后仍能结束残留进程）
  void store.refreshRunningInstances()
})

// 平台是异步从设置里读出来的：挂载那一刻可能还是 java，等它真的变成基岩版再读本机包与清单。
watch(
  () => store.platform,
  (p) => {
    if (p === 'bedrock') refreshBedrockAll()
  },
  { immediate: true },
)
</script>

<template>
  <div class="page-view active launch-page">
    <div class="launch-side">
      <!-- 启动进度：启动时右栏内容切换为居中进度面板 -->
      <section v-if="showLaunchPanel" class="launch-progress-panel">
        <div class="launch-hero">
          <div class="launch-hero-icon">
            <!-- 挥镐加载动画：镐子路径与节奏照搬同类启动器的加载控件
                 （抬镐 350ms → 挥下 900ms → 弹性回落 900ms，落镐时迸出火星） -->
            <svg class="launch-pick" viewBox="0 0 60 47" aria-hidden="true">
              <g class="launch-pick-swing">
                <path
                  d="M 963.6 858.2 410.816 305.504 C 508.116 213.304 609.204 196.8 711.104 128.6 837.11367 49.573762 879.34045 50.334062 751.5 49.5 611.3 52 471.8 96.2 353.3 182.4 309.8 155.7 252.1 161.2 214.5 198.9 176.9 236.6 171.3 294.2 198 337.7 111.8 456.3 67.6 595.8 65.1 735.9 63.315254 883.82034 65.077966 837.29308 144.2 695.488 212.4 593.588 228.888 492.4 321.088 395.2 L 873.9 948 c 0.60001 0.59999 1.6 0.6 2.2 0 l 87.5 -87.5 c 0.6 -0.7 0.6 -1.6 0 -2.3 z"
                  transform="translate(11, 6) scale(0.0389)"
                  stroke-width="2"
                  vector-effect="non-scaling-stroke"
                />
              </g>
              <rect x="0" y="45" width="25" height="2" fill="currentColor" stroke="none" />
              <g transform="translate(7, 41) rotate(-45)">
                <path class="launch-spark launch-spark-l" d="M0,0L2,0L1,4" fill="currentColor" stroke="none" />
              </g>
              <g transform="translate(14, 41) rotate(45)">
                <path class="launch-spark launch-spark-r" d="M0,0L2,0L1,4" fill="currentColor" stroke="none" />
              </g>
            </svg>
          </div>
          <div class="launch-hero-title">{{ launchTitle }}</div>
          <div class="launch-hero-name" :title="launchTargetName">{{ launchTargetName }}</div>
          <div class="progress-track launch-hero-bar" :class="{ 'is-indeterminate': launchIndeterminate }">
            <div class="progress-fill" :style="{ width: launchIndeterminate ? '100%' : `${launchPct}%` }" />
          </div>
          <div class="launch-info">
            <div class="launch-info-row">
              <span class="k">当前步骤</span>
              <span class="v" :title="launch?.message || launchStageLabel">
                {{ launchStageLabel }}
              </span>
            </div>
            <div class="launch-info-row">
              <span class="k">登录方式</span>
              <span class="v">{{ modeLabel }}</span>
            </div>
            <div class="launch-info-row">
              <span class="k">启动进度</span>
              <span class="v">{{ launchIndeterminate ? '启动中' : `${launchPct} %` }}</span>
            </div>
          </div>
          <!-- 结束按钮不放这里：统一放在底部动作行（与实例选择 / 版本设置同排） -->
        </div>
      </section>

      <!-- 基岩版右栏：版式与 Java 侧一致（登录方式 → 档案 → 一个主按钮），只放基岩版真正有的东西 -->
      <section v-else-if="store.platform === 'bedrock'" class="launch-side-normal">
        <!-- 登录方式：仅展示已登录时的当前方式；未登录不显示文字，但保留行高 -->
        <div class="login-modes static">
          <button v-if="store.bedrockAccount" type="button" class="active">微软账户</button>
        </div>

        <!-- 档案区：与 Java 侧共用同一个微软账户，80px 头像同一位置 -->
        <div class="profile-section">
          <div class="avatar">
            <AccountAvatar
              v-if="store.bedrockAccount"
              :name="store.bedrockAccount.username"
              :type="store.bedrockAccount.type"
              :size="80"
            />
            <AlxIcon v-else name="user" :size="36" />
          </div>
          <div v-if="store.bedrockAccount">
            <div class="player-name">{{ store.bedrockAccount.username }}</div>
            <div class="player-sub">基岩版</div>
          </div>
        </div>

        <!-- 动作区：永远只有一个主按钮 —— 没装去下载，装了直接启动 -->
        <div class="action-section">
          <div class="action-group">
            <button
              v-if="!store.bedrockPackages.length"
              type="button"
              class="btn-launch"
              @click="store.setView('download')"
            >
              <span class="main-text">下载基岩版</span>
              <span class="sub-text">本机还没装基岩版，去下载页选一个版本</span>
            </button>
            <button
              v-else
              type="button"
              class="btn-launch"
              :title="bedrockPrimary?.installLocation"
              :disabled="!!store.bedrockLaunching"
              @click="launchPrimaryBedrock"
            >
              <span class="main-text">
                {{ store.bedrockLaunching ? '启动中…' : '启动游戏' }}
              </span>
              <span class="sub-text">{{ bedrockPrimaryLabel }}</span>
            </button>
          </div>
          <!-- 装了多个版本：其余版本收成一行小字按钮，点了直接启动那个 -->
          <div v-if="bedrockOthers.length" class="bedrock-alt-versions">
            <button
              v-for="pkg in bedrockOthers"
              :key="pkg.packageFamily"
              type="button"
              class="bedrock-alt-btn"
              :title="pkg.installLocation"
              @click="store.launchBedrock(pkg.packageFamily)"
            >
              {{ pkg.channel === 'preview' ? '预览版' : '正式版' }} {{ pkg.version }}
            </button>
          </div>
        </div>
      </section>

      <div v-else class="launch-side-normal">
        <!-- 登录方式（仅展示已登录时的当前方式；未登录不显示文字，但保留行高） -->
        <div class="login-modes static">
          <button v-if="store.session" type="button" class="active">{{ modeLabel }}</button>
        </div>

        <!-- 档案区（未登录时不显示文字，但保留高度避免跳动） -->
        <div class="profile-section">
          <div class="avatar">
            <AccountAvatar
              v-if="store.session"
              :name="store.session.username"
              :type="store.session.type"
              :uuid="store.session.uuid"
              :skin-url="store.sessionSkinUrl"
              :size="80"
            />
            <AlxIcon v-else name="user" :size="36" />
          </div>
          <div v-if="store.session">
            <div class="player-name">{{ store.session.username }}</div>
            <div class="player-sub">
              {{ SESSION_LABEL[store.session.type] ?? store.session.type }}
            </div>
          </div>
        </div>

        <!-- 动作区 -->
        <div class="action-section">
          <div class="action-group">
            <!-- 动作区永远只有一个主按钮，按状态三选一：
                 没版本 → 下载游戏；有版本没登录 → 登录/添加账户；都就绪 → 启动游戏。 -->
            <button v-if="!selected" type="button" class="btn-launch" @click="goDownload">
              <span class="main-text">下载游戏</span>
              <span class="sub-text">还没安装任何版本，先去下载一个</span>
            </button>

            <template v-else-if="!store.session">
              <button
                v-if="store.accounts.length === 0"
                type="button"
                class="btn-launch"
                @click="openAccounts"
              >
                <span class="main-text">添加账户</span>
                <span class="sub-text">当前未添加任何登录方式</span>
              </button>
              <button v-else-if="displayMode === 'official'" type="button" class="btn-launch" @click="handleOfficialLogin">
                <span class="main-text">微软账号登录</span>
                <span class="sub-text">正版验证</span>
              </button>
              <button v-else-if="displayMode === 'third'" type="button" class="btn-launch" @click="handleThirdLogin">
                <span class="main-text">{{ thirdLabel }} 登录</span>
                <span class="sub-text">外置登录</span>
              </button>
              <button v-else type="button" class="btn-launch" @click="offlineLogin">
                <span class="main-text">离线登录</span>
                <span class="sub-text">本地身份</span>
              </button>
            </template>

            <!-- 主按钮永远是启动：同一实例可以反复启动（多开），结束入口在底部动作行 -->
            <button v-else type="button" class="btn-launch" @click="handleLaunch">
              <span class="main-text">启动游戏</span>
              <span class="sub-text">
                {{
                  selected.name === selected.version
                    ? `[${selectedLoader}] ${selected.version}`
                    : selected.name
                }}
              </span>
            </button>
          </div>
        </div>
      </div>

      <!-- 底部动作行（两个平台同一套逻辑）：
           Java：启动中 → 只有「结束启动」；已运行 → 实例选择 + 版本设置 + 结束游戏图标；
           基岩版：实例选择（本机已装的商店包）+ 版本设置，结束进程走系统那边，这里不给假开关。 -->
      <div class="launch-actions">
        <template v-if="store.platform === 'bedrock'">
          <button type="button" class="btn-sub" @click="openBedrockPick">实例选择</button>
          <button type="button" class="btn-sub" @click="openBedrockSetup">版本设置</button>
        </template>
        <button
          v-else-if="stopIsLaunch"
          type="button"
          class="btn-sub btn-stop is-wide"
          @click="handleStopGame"
        >
          <AlxIcon name="power" :size="14" />
          <span>结束启动</span>
        </button>
        <template v-else>
          <button type="button" class="btn-sub" @click="openSelect">实例选择</button>
          <button type="button" class="btn-sub" @click="openInstanceSetup">版本设置</button>
          <button
            v-if="stopTarget"
            type="button"
            class="btn-stop-icon"
            :title="runningCount > 1 ? `结束游戏（${runningCount} 个进程）` : '结束游戏'"
            :aria-label="runningCount > 1 ? `结束游戏（${runningCount} 个进程）` : '结束游戏'"
            @click="handleStopGame"
          >
            <AlxIcon name="power" :size="16" />
          </button>
        </template>
      </div>
    </div>

    <!-- 微软账户确认弹窗（确认后才跳转浏览器登录） -->
    <MicrosoftLoginModal
      :open="microsoftModalOpen"
      @close="microsoftModalOpen = false"
      @submit="startMicrosoftLogin"
    />

    <!-- 基岩版实例选择：先列「实例」（独立存档），再列本机装的商店包（共用存档） -->
    <AlxModal
      :open="bedrockPickOpen"
      title="选择基岩版实例"
      @close="bedrockPickOpen = false"
    >
      <template v-if="store.bedrockInstances.length">
        <div class="bedrock-pick-label">实例（独立存档）</div>
        <div class="bedrock-pick-list">
          <div
            v-for="inst in store.bedrockInstances"
            :key="inst.id"
            class="bedrock-pick-row"
            :class="{ 'is-active': inst.id === bedrockActiveInstance?.id }"
          >
            <button
              type="button"
              class="bedrock-pick-hit"
              :title="store.bedrockMounts[inst.id]?.instanceDir ?? inst.name"
              @click="chooseBedrockInstance(inst.id)"
            >
              <span class="bedrock-pick-main">{{ inst.name }}</span>
              <span class="bedrock-pick-sub">
                {{ store.bedrockMounts[inst.id]?.active ? '当前生效（存档已指向它）' : '独立存档 · 启动时挂上' }}
              </span>
            </button>
            <button
              type="button"
              class="bedrock-pick-del"
              title="管理内容（世界 / 资源包 / 行为包 / 模组）"
              @click="manageBedrockInstance(inst)"
            >
              <AlxIcon name="folder" :size="14" />
            </button>
            <button
              type="button"
              class="bedrock-pick-del"
              title="删除这个实例"
              @click="removeBedrockInstance(inst)"
            >
              <AlxIcon name="trash" :size="14" />
            </button>
          </div>
        </div>
      </template>

      <div class="bedrock-pick-label">本机版本（共用存档）</div>
      <div class="bedrock-pick-list">
        <button
          v-for="pkg in bedrockSorted"
          :key="pkg.packageFamily"
          type="button"
          class="bedrock-pick-row"
          :class="{ 'is-active': !bedrockActiveInstance && pkg.packageFamily === bedrockPrimary?.packageFamily }"
          :title="pkg.installLocation"
          @click="chooseBedrockPackage(pkg.packageFamily)"
        >
          <span class="bedrock-pick-main">
            {{ pkg.channel === 'preview' ? '预览版' : '正式版' }} {{ pkg.version }}
          </span>
          <span class="bedrock-pick-sub">{{ pkg.installLocation }}</span>
        </button>
      </div>
      <template #actions>
        <button type="button" class="btn-sub" @click="bedrockPickOpen = false">关闭</button>
        <button
          v-if="bedrockPrimary"
          type="button"
          class="btn-download"
          @click="createBedrockInstanceFromPrimary"
        >
          用当前版本建实例
        </button>
      </template>
    </AlxModal>

    <!-- 基岩版版本设置：实例显示实例目录与挂载状态，没实例就看包的安装信息 -->
    <AlxModal
      :open="bedrockSetupOpen"
      title="基岩版版本设置"
      @close="bedrockSetupOpen = false"
    >
      <template v-if="bedrockActiveInstance">
        <div class="bedrock-setup-rows">
          <div class="bedrock-setup-row">
            <span class="k">实例</span>
            <span class="v">{{ bedrockActiveInstance.name }}</span>
          </div>
          <div class="bedrock-setup-row">
            <span class="k">版本号</span>
            <span class="v">{{ bedrockActiveInstance.version }}</span>
          </div>
          <div class="bedrock-setup-row">
            <span class="k">实例目录</span>
            <span class="v" :title="bedrockActiveMount?.instanceDir">
              {{ bedrockActiveMount?.instanceDir || '读取中…' }}
            </span>
          </div>
          <div class="bedrock-setup-row">
            <span class="k">游戏数据目录</span>
            <span class="v" :title="bedrockActiveMount?.localState">
              {{ bedrockActiveMount?.localState || '读取中…' }}
            </span>
          </div>
          <div class="bedrock-setup-row">
            <span class="k">存档隔离</span>
            <span class="v">
              {{ bedrockActiveMount?.active ? '已生效（启动即用这个实例）' : '未生效（启动该实例时自动挂上）' }}
            </span>
          </div>
        </div>
      </template>
      <template v-else-if="bedrockPrimary">
        <div class="bedrock-setup-rows">
          <div class="bedrock-setup-row">
            <span class="k">通道</span>
            <span class="v">{{ bedrockPrimary.channel === 'preview' ? '预览版' : '正式版' }}</span>
          </div>
          <div class="bedrock-setup-row">
            <span class="k">版本号</span>
            <span class="v">{{ bedrockPrimary.version }}</span>
          </div>
          <div class="bedrock-setup-row">
            <span class="k">包类型</span>
            <span class="v">{{ bedrockPrimary.gdk ? 'GDK（MSIXVC）' : 'UWP（appx）' }}</span>
          </div>
          <div class="bedrock-setup-row">
            <span class="k">安装位置</span>
            <span class="v" :title="bedrockPrimary.installLocation">
              {{ bedrockPrimary.installLocation }}
            </span>
          </div>
        </div>
        <p class="modal-note">
          现在直接用系统里装好的包启动，存档在系统共用位置。想给存档 / 资源包单独一份，就在「实例选择」里建一个实例。
        </p>
      </template>
      <p v-else class="modal-note">本机还没有可用的基岩版。</p>
      <template #actions>
        <button
          type="button"
          class="btn-sub"
          @click="store.refreshBedrock(); bedrockActiveInstance && store.refreshBedrockMount(bedrockActiveInstance.id)"
        >
          重新读取
        </button>
        <button
          v-if="bedrockActiveInstance || bedrockPrimary"
          type="button"
          class="btn-download"
          @click="openBedrockInstanceDir"
        >
          打开目录
        </button>
      </template>
    </AlxModal>
  </div>
</template>
