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
import AccountAvatar from '../components/AccountAvatar.vue'
import MicrosoftLoginModal from '../components/MicrosoftLoginModal.vue'
import type { BedrockPackage } from '../lib/bindings'
import { readExtras } from './SettingsModel'
import { t } from '../lib/i18n'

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

/** 主按钮 / 版本设置在没有游戏版本时落到下载页（这两处必须有实例才有意义）。 */
function goDownload() {
  store.setNav('download', 'original')
  store.setView('download')
}

/** 实例选择页没有实例时也照常打开：页面里有导入整合包 / 添加已有文件夹入口。 */
function openSelect() {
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
  // 基岩版阶段（内核 LaunchProgress 事件）
  { stage: 'backup', label: '备份存档' },
  { stage: 'deploy', label: '部署游戏文件' },
  { stage: 'restore', label: '恢复存档' },
  { stage: 'mount', label: '挂载实例数据' },
  { stage: 'launch', label: '启动游戏进程' },
  { stage: 'done', label: '启动完成' },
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
  const state = launch.value
  const id = state?.instanceId
  if (state?.name) return state.name
  return (
    store.instances.find((i) => i.id === id)?.name ??
    store.bedrockInstances.find((i) => i.id === id)?.name ??
    id ??
    ''
  )
})

/** 启动面板里的登录方式：基岩版游戏内身份由系统 Xbox 账户决定（启动器离线账户不改变它）。 */
const launchLoginLabel = computed(() => {
  if (launch.value?.kind === 'bedrock' || store.platform === 'bedrock') return '系统 Xbox 账户'
  return modeLabel.value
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

/** 启动失败 → 完整错误弹窗（带复制错误 / 打开日志文件夹）；关闭后回到常规启动页。
 *  多开时面板可能正显示别的实例，所以收起按出错的那个实例发，不能用「当前选中实例」。 */
watch(
  () => launch.value?.error ?? '',
  (err) => {
    const state = launch.value
    if (!state || !err) return
    const id = state.instanceId
    const name =
      state.name ??
      store.instances.find((i) => i.id === id)?.name ??
      store.bedrockInstances.find((i) => i.id === id)?.name
    store.showErrorDialog(name ? `「${name}」启动失败` : '启动失败', err)
    store.dismissLaunch(id)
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
  if (launching.value || launchPanelForSelected.value) return id
  return runningCount.value > 0 ? id : null
})

/**
 * 启动进度面板是否正显示当前实例（含「启动完成」后停留收尾的约 2 秒）。
 * 底部动作行要和右栏内容同步切换：面板还在显示「结束启动」，行里就只能是它；
 * 不能面板还盖着「启动完成」，底下已经先蹦出实例选择 / 版本设置 / 结束游戏三个按钮。
 */
const launchPanelForSelected = computed(() => {
  const id = selected.value?.id
  if (!id) return false
  const state = store.launchStateOf(id)
  return !!state && !state.error
})

/** 是不是「启动中」那种结束（文案区分：结束启动 / 结束游戏）。 */
const stopIsLaunch = computed(() => launching.value || launchPanelForSelected.value)

async function handleStopGame() {
  const id = stopTarget.value
  if (!id) return
  // 「启动完成」收尾停留期间点它只是收起面板：进程已经拉起，不能误杀
  const state = store.launchStateOf(id)
  if (state?.done && !state.error) {
    store.dismissLaunch(id)
    return
  }
  await store.stopInstance(id)
}

/* ---------------------------- 基岩版右栏 ---------------------------- */
/** 基岩模式下一次刷新本机已装版本与版本清单（手动点刷新才强制走网络）。 */
function refreshBedrockAll(force = false) {
  void store.refreshBedrock()
  void store.refreshBedrockInstances()
  void store.refreshBedrockVersions(force)
}

/** 外部（系统注册 / 其它启动器 / 商店）的基岩版本：可共用存档直接启动。
 *  启动器自己下载的版本（managed）只走「实例」，不再混进本机版本列表。 */
const bedrockExternal = computed(() => store.bedrockPackages.filter((p) => !p.managed))

/** 按版本号降序排（1.21.114.1 > 1.21.99.2，逐段按数字比），首个就是默认启动那个。 */
const bedrockSorted = computed(() =>
  [...bedrockExternal.value].sort((a, b) => {
    const pa = a.version.split('.').map((n) => Number(n) || 0)
    const pb = b.version.split('.').map((n) => Number(n) || 0)
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pb[i] ?? 0) - (pa[i] ?? 0)
      if (d !== 0) return d
    }
    return 0
  }),
)

/** 主按钮启动的那个版本：优先用户在「实例选择」里选过的（新值存 pkg.id，兼容旧包族名），否则版本号最高的。 */
const bedrockPrimary = computed(() => {
  const picked = readExtras(store.settings).bedrockInstance
  const hit = picked
    ? bedrockExternal.value.find((p) => p.id === picked) ??
      bedrockExternal.value.find((p) => p.packageFamily === picked)
    : undefined
  return hit ?? bedrockSorted.value[0] ?? null
})

/** 装了两个以上时，其余版本列在主按钮下面单独点。 */
const bedrockOthers = computed(() =>
  bedrockSorted.value.filter((p) => p.id !== bedrockPrimary.value?.id),
)

/** 基岩版账户类型文案。 */
const bedrockAccountLabel = computed(() => {
  const acc = store.bedrockAccount
  if (!acc) return ''
  return acc.type === 'offline' ? '离线账户' : acc.type === 'third' ? '外置账户' : '微软账户'
})

/** 启动本地版本库里的版本时，若 Windows 当前注册的是别的版本，先说明会切换并确认。 */
async function confirmBedrockSwitch(pkg: BedrockPackage): Promise<boolean> {
  if (!pkg.managed || pkg.registered) return true
  return confirmDialog({
    title: '切换基岩版版本',
    message: `启动 ${pkg.version} 需要把 Windows 当前注册的基岩版替换为它；游戏存档会保留，启动器只替换游戏本体。确定继续？`,
    confirmText: '切换并启动',
  })
}

/** 主按钮副标题：只说这次启动的是哪个版本（实例名放 title，不跟着偏好跳）。 */
const bedrockPrimaryLabel = computed(() => {
  const inst = bedrockActiveInstance.value
  // 便携实例没有商店包可对照，直接报它的形态与版本
  if (inst?.versionId === 'portable') return `${t('bc.portableTag')} ${inst.version}`
  const p = bedrockActivePackage.value ?? bedrockPrimary.value
  const version = p?.version ?? inst?.version ?? ''
  const channel = p?.channel ?? 'release'
  if (!version) return inst?.name ?? ''
  const label = channel === 'preview' ? '预览版' : channel === 'beta' ? '测试版' : '正式版'
  return `${label} ${version}`
})

/** 主按钮 title：只有用户自己起的实例名才复述一遍（自动名跟按钮正面完全重复）。 */
const bedrockPrimaryTitle = computed(() => {
  const inst = bedrockActiveInstance.value
  if (!inst) return ''
  // 自动生成的实例名是「通道 + 版本（+ 序号）」，塞进 title 只会让悬停浮层多一串废话
  const auto = /^(正式版|预览版|Beta 版|GDK 便携)\s/.test(inst.name) && inst.name.includes(inst.version)
  return auto ? '' : `实例：${inst.name}`
})

/* 基岩版实例：一个实例 = 一套独立目录（存档 / 资源包），启动前挂到游戏数据位置。
 * 没选实例时退回「直接用系统里那个包启动」，两种形态都保留。
 * 旧偏好里的选中 id 指向已删实例时，回落到最新的实例，避免主按钮空转。 */
const bedrockActiveInstance = computed(() => {
  const extras = readExtras(store.settings)
  if (extras.bedrockInstanceId) {
    const hit = store.bedrockInstances.find((i) => i.id === extras.bedrockInstanceId)
    if (hit) return hit
  }
  if (extras.bedrockInstance) return null
  return store.bedrockInstances[0] ?? null
})

/** 当前实例绑定的具体版本（本地版本库 id 优先，其次包族）。 */
const bedrockActivePackage = computed(() => {
  const inst = bedrockActiveInstance.value
  if (!inst) return null
  const localId = inst.loaderVersion ?? ''
  if (localId && localId !== 'portable') {
    const hit = store.bedrockPackages.find((p) => p.localId === localId)
    if (hit) return hit
  }
  return store.bedrockPackages.find((p) => p.packageFamily === inst.versionId) ?? null
})

/** 主按钮：微软 / 外置 / 离线账户都可启动；绑定本地版本的实例在切换注册前先确认。 */
async function launchPrimaryBedrock() {
  const inst = bedrockActiveInstance.value
  if (inst) {
    const bound = inst.loaderVersion
      ? store.bedrockPackages.find((p) => p.localId === inst.loaderVersion)
      : undefined
    if (bound) {
      if (!(await confirmBedrockSwitch(bound))) return
      void store.launchBedrockInstance(inst.id, !!bound.managed && !bound.registered)
    } else {
      void store.launchBedrockInstance(inst.id, false)
    }
    return
  }
  const pkg = bedrockPrimary.value
  if (!pkg) return
  if (!(await confirmBedrockSwitch(pkg))) return
  void store.launchBedrock(pkg, !!pkg.managed && !pkg.registered)
}

/** 点其它版本快捷按钮：同样按需走切换确认。 */
async function launchOtherBedrock(pkg: BedrockPackage) {
  if (!(await confirmBedrockSwitch(pkg))) return
  void store.launchBedrock(pkg, !!pkg.managed && !pkg.registered)
}

/** 基岩版启动面板（挥镐动画）是否正显示：底部动作行与 Java 版统一，只留「结束启动」。 */
const bedrockLaunchPanel = computed(() => {
  const s = launch.value
  return !!s && s.kind === 'bedrock' && !s.error
})

function handleBedrockStopLaunch() {
  const s = launch.value
  if (!s) return
  if (s.done) {
    store.dismissLaunch(s.instanceId)
    return
  }
  store.cancelBedrockLaunch(s.instanceId)
}

/* 基岩版的「实例选择 / 版本设置」都是独立页面（与 Java 版同一套页面级版式），
 * 两个入口只负责进页面，选哪个版本由页面里点选后才写回界面偏好。 */
function openBedrockPick() {
  // 没实例也照常打开：页面里有导入已有 GDK 目录 / 添加实例入口，不能直接甩去下载页
  store.openSubPage({ kind: 'bedrockSelect' })
}

function openBedrockSetup() {
  if (!store.bedrockInstances.length && !bedrockExternal.value.length) {
    goDownload()
    return
  }
  const inst = bedrockActiveInstance.value
  if (inst) void store.refreshBedrockMount(inst.id)
  store.openSubPage({ kind: 'bedrockSetup' })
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
              <span
                class="v"
                :title="
                  launch?.kind === 'bedrock' || store.platform === 'bedrock'
                    ? '基岩版由 Windows / Xbox 应用中的账户登录游戏，启动器的离线账户不改变游戏内身份'
                    : undefined
                "
              >
                {{ launchLoginLabel }}
              </span>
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
          <button
            v-if="store.bedrockAccount"
            type="button"
            class="active"
            :title="
              store.bedrockAccount.type === 'offline'
                ? '基岩版游戏内身份由系统 Xbox 账户决定，离线账户不改变游戏内账号'
                : undefined
            "
          >
            {{ bedrockAccountLabel }}
          </button>
        </div>

        <!-- 档案区：与 Java 侧共用账户，80px 头像同一位置 -->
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
            <div class="player-sub">
              {{
                store.bedrockAccount.type === 'offline'
                  ? '基岩版 · 游戏内使用系统 Xbox 账户'
                  : '基岩版'
              }}
            </div>
          </div>
          <!-- 未登录时不留一块纯空白：给一行能点的入口，点了去账户页登录 -->
          <button v-else type="button" class="profile-login" @click="openAccounts">添加账户</button>
        </div>

        <!-- 动作区：永远只有一个主按钮 —— 没装去下载，装了直接启动 -->
        <div class="action-section">
          <div class="action-group">
            <!-- 首轮检测没回来之前不给「下载基岩版」，避免刷新时按钮闪一下又变回启动 -->
            <button
              v-if="!store.ready || (store.bedrockLoading && !store.bedrockInstances.length && !bedrockExternal.length)"
              type="button"
              class="btn-launch"
              disabled
            >
              <span class="main-text">正在检测基岩版…</span>
              <span class="sub-text" />
            </button>
            <!-- 没有实例也没有外部商店包时才引导去下载 -->
            <button
              v-else-if="!store.bedrockInstances.length && !bedrockExternal.length"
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
              :title="bedrockPrimaryTitle"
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
              :key="pkg.id"
              type="button"
              class="bedrock-alt-btn"
              :title="pkg.installLocation"
              @click="launchOtherBedrock(pkg)"
            >
              {{ pkg.channel === 'preview' ? '预览版' : pkg.channel === 'beta' ? '测试版' : '正式版' }} {{ pkg.version }}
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
            <!-- 首轮数据没回来之前给中性占位：否则刷新会先闪一下「下载游戏」再变回启动 -->
            <button v-if="!store.ready" type="button" class="btn-launch" disabled>
              <span class="main-text">正在读取…</span>
              <span class="sub-text" />
            </button>
            <button v-else-if="!selected" type="button" class="btn-launch" @click="goDownload">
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
           基岩版：启动面板显示时同样只留「结束启动」，平时是实例选择 / 版本设置。 -->
      <div class="launch-actions">
        <template v-if="store.platform === 'bedrock'">
          <button
            v-if="bedrockLaunchPanel"
            type="button"
            class="btn-sub btn-stop is-wide"
            @click="handleBedrockStopLaunch"
          >
            <AlxIcon name="power" :size="14" />
            <span>结束启动</span>
          </button>
          <template v-else>
            <button type="button" class="btn-sub" @click="openBedrockPick">实例选择</button>
            <button type="button" class="btn-sub" @click="openBedrockSetup">版本设置</button>
          </template>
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
  </div>
</template>
