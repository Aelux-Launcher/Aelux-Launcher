<script setup lang="ts">
/**
 * 设置面板：启动选项 / 内存分配 / 服务器 / 高级选项（手风琴）。
 *
 * 只保留**内核真正读取并生效**的设置项（launch.rs 会按实例 overrides 覆盖）：
 *   Java（javaMode / javaPath）、内存（ramType / ramCustomMb）、
 *   窗口标题（title）、自定义信息（info）、JVM / 游戏参数（advanceJvm / advanceGame）、
 *   启动前命令（advanceRun）、GC（advanceGc）、自动进服（serverAutoEnter）。
 * 内核未实现的开关不在这里出现，避免出现「能点但不生效」的假开关。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useAppStore } from '../../stores/app'
import { call, kvGet } from '../../lib/bridge'
import { confirmDialog } from '../../lib/dialog'
import type { GameInstance } from '../../lib/types'
import AlxIcon from '../../components/AlxIcon.vue'
import AlxSelect from '../../components/AlxSelect.vue'
import AlxToggle from '../../components/AlxToggle.vue'
import SettingGroup from '../../components/SettingGroup.vue'
import { clampMemoryMb } from '../SettingsModel'
import {
  DEFAULT_INSTANCE_SETTINGS,
  javaManager,
  type InstanceSettings,
  type InstanceUi,
  type JavaRuntime,
} from '../instanceMeta'

const props = defineProps<{
  instance: GameInstance
  /** 该实例的设置（来自 store.instanceSettings） */
  settings: InstanceSettings
  /** 写回实例设置 */
  patch: (p: Partial<InstanceSettings>) => void
  /** 外观偏好 */
  ui: InstanceUi
  /** 写回外观偏好 */
  setUi: (p: InstanceUi) => void
}>()

const store = useAppStore()

/** 跳转全局设置（内联表达式在 vue-tsc 下触发误报，改走方法）。 */
function goGlobalSettings() {
  store.setView('settings')
}

/** Java 选择方式。 */
const JAVA_MODE_OPTIONS = [
  { value: 'auto', label: '自动选择' },
  { value: 'custom', label: '自定义' },
]

/** 内存分配方式（内核区分「跟随全局 / 自动配置 / 自定义」）。 */
const RAM_TYPE_OPTIONS: { value: InstanceSettings['ramType']; label: string }[] = [
  { value: 'follow', label: '跟随全局设置' },
  { value: 'auto', label: '自动配置' },
  { value: 'custom', label: '自定义' },
]

/** 启动前内存优化。 */
const MEMORY_OPTIMIZE_OPTIONS: { value: InstanceSettings['advanceMemoryOptimize']; label: string }[] = [
  { value: 'follow', label: '跟随全局设置' },
  { value: 'on', label: '开启' },
  { value: 'off', label: '关闭' },
]

/** 内存管理（GC）。 */
const GC_OPTIONS = [
  { value: 'follow', label: '跟随全局设置' },
  { value: 'g1', label: '优先 G1GC' },
  { value: 'zgc', label: '尽量 ZGC' },
  { value: 'generationalZgc', label: '分代 ZGC' },
  { value: 'tunedG1', label: '调优 G1GC' },
  { value: 'custom', label: '自定义' },
]

/** 登录方式：本版本可覆盖全局账号的登录方式。 */
const LOGIN_MODE_OPTIONS: { value: InstanceSettings['serverLogin']; label: string }[] = [
  { value: 'follow', label: '跟随全局设置' },
  { value: 'both', label: '正版登录或离线登录' },
  { value: 'official', label: '仅正版登录' },
  { value: 'offline', label: '仅离线登录' },
  { value: 'nide', label: '第三方登录：统一通行证' },
  { value: 'authlib', label: '第三方登录：Authlib Injector / LittleSkin' },
]

/** 全局当前的登录方式（跟随全局时写清楚跟着走的是哪个）。 */
const GLOBAL_LOGIN_LABEL: Record<string, string> = {
  official: '正版验证',
  third: '第三方登录（Authlib Injector）',
  offline: '离线模式',
}

const loginModeDesc = computed(() => {
  const value = props.settings.serverLogin
  if (value === 'follow') {
    return `跟随全局设置（当前：${GLOBAL_LOGIN_LABEL[store.loginMode] ?? '正版验证'}）`
  }
  const hit = LOGIN_MODE_OPTIONS.find((o) => o.value === value)
  return hit ? `本版本固定使用：${hit.label}` : ''
})

/** 版本隔离：单版本可「跟随全局 / 强制开启 / 强制关闭」。 */
const ISOLATION_OPTIONS = [
  { value: 'follow', label: '跟随全局设置' },
  { value: 'on', label: '开启隔离' },
  { value: 'off', label: '关闭隔离' },
]

/** 全局隔离模式的中文名（跟随全局时要写清楚跟随的是什么）。 */
const GLOBAL_ISOLATION_LABEL: Record<string, string> = {
  off: '关闭（各版本共用存档与 Mod）',
  modded: '隔离可安装 Mod 的版本',
  nonRelease: '隔离非正式版',
  moddedNonRelease: '隔离可安装 Mod 的版本与非正式版',
  all: '隔离所有版本',
}

/** 全局模式（进页面读一次 kv，和内核读同一个键；缺省与内核一致＝隔离可装 Mod 的版本）。 */
const globalIsolation = ref('all')

const isolationValue = computed(() => props.settings.isolation ?? 'follow')

const isolationDesc = computed(() => {
  if (isolationValue.value === 'on') return '该版本的存档 / Mod 装在本版本目录里，不与其他版本混用'
  if (isolationValue.value === 'off') return '与其它版本共用 .minecraft 的存档与 Mod'
  return `跟随全局：${GLOBAL_ISOLATION_LABEL[globalIsolation.value] ?? GLOBAL_ISOLATION_LABEL.off}`
})

const showHint = ref(true)
// 首次进入要先扫一遍本机 Java（几秒），先给个占位文案，别让用户以为没检测到。
const javaText = ref('正在检测本机 Java…')
const jres = ref<JavaRuntime[]>([])

/** 系统总内存（MB）：自定义内存滑块的上限与全局设置页保持一致（总内存的一半）。 */
const totalMemoryMb = ref(0)

/** 自定义内存滑块上限：与全局设置页同一套规则；读不到总内存时按 4096 兜底。 */
const memoryMaxMb = computed(() => clampMemoryMb(Number.MAX_SAFE_INTEGER, totalMemoryMb.value))

// lib 的 javaMode 还有 'folder' / 'autoRange' 两档历史值，界面上一律归一到
// 「自动选择」或「自定义」，避免下拉框选不中任何一项。
const javaModeValue = computed(() =>
  props.settings.javaMode === 'folder' || props.settings.javaMode === 'custom' ? 'custom' : 'auto',
)

/** 高级选项里的 Java 列表（首项为占位说明）。 */
const javaListOptions = computed(() => [
  { value: '', label: `共有 ${jres.value.length} 个 Java…` },
  ...jres.value.map((j) => ({ value: j.path, label: `Java ${j.major} (${j.version})` })),
])

/** 「自动配置」的堆大小（MB）：与内核同一套规则——物理内存一半，夹在 1–8 GB。 */
const autoRamMb = computed(() => {
  const total = totalMemoryMb.value
  if (total <= 0) return store.settings.memoryMb
  return Math.min(8192, Math.max(1024, Math.floor(total / 2)))
})

/** 实际分配给游戏的堆内存（GB）：自定义取实例值，自动按本机内存算，其余跟随全局。 */
const assignedMemoryGb = computed(() => {
  let mb = store.settings.memoryMb
  if (props.settings.ramType === 'custom') mb = props.settings.ramCustomMb
  else if (props.settings.ramType === 'auto') mb = autoRamMb.value
  return (Math.max(128, mb) / 1024).toFixed(1)
})

/** 滑块右侧的内存数值显示。 */
function formatRam(v: number) {
  return `${(v / 1024).toFixed(1)} GB`
}

/** 高级选项里选择某个 Java：写入路径并切到「自定义」。 */
function pickJava(path: string) {
  if (!path) return
  props.patch({ javaPath: path, javaMode: 'custom' })
}

/** 输入框失焦落盘（原来每个字符一次 IPC 写盘，既卡又容易打断用户输入）。 */
function onTextInput(key: 'title' | 'info' | 'javaPath' | 'advanceJvm' | 'advanceGame' | 'advanceRun' | 'serverAutoEnter', event: Event) {
  const value = (event.target as HTMLInputElement).value
  if (value === props.settings[key]) return
  props.patch({ [key]: value } as Partial<InstanceSettings>)
}

/** 自定义内存滑块：拖完（change）再落盘，拖动过程只更新本地显示值。 */
const ramDraft = ref(0)
watch(
  () => props.settings.ramCustomMb,
  (v) => {
    ramDraft.value = v
  },
  { immediate: true },
)

function onRamInput(event: Event) {
  ramDraft.value = Number((event.target as HTMLInputElement).value)
}

function commitRam() {
  const value = clampMemoryMb(ramDraft.value, totalMemoryMb.value)
  ramDraft.value = value
  if (value !== props.settings.ramCustomMb) props.patch({ ramCustomMb: value })
}

// 侧栏「刷新」（游戏设置）= 初始化：把该版本的设置恢复为默认值（危险操作，二次确认）。
watch(
  () => store.instanceReloads.setup ?? 0,
  async (tick) => {
    if (!tick) return
    const ok = await confirmDialog({
      title: '初始化当前版本设置',
      message: '将把该版本的所有设置恢复为默认值（Java、内存、参数、自动进服等全部重置）。确定继续？',
      confirmText: '初始化',
      danger: true,
    })
    if (!ok) return
    props.patch({ ...DEFAULT_INSTANCE_SETTINGS })
    showHint.value = true
  },
)

onMounted(async () => {
  void kvGet('isolation:global').then((raw) => {
    const key = String(raw ?? '').trim()
    if (key) globalIsolation.value = key
  })
  try {
    const info = await call<{ totalMb: number; availableMb: number }>('system_memory')
    if (info && info.totalMb > 0) totalMemoryMb.value = info.totalMb
  } catch {
    totalMemoryMb.value = 0
  }
  // 已存的自定义内存若超过当前机器上限，静默纠正到上限内
  if (props.settings.ramType === 'custom') {
    const fixed = clampMemoryMb(props.settings.ramCustomMb, totalMemoryMb.value)
    if (fixed !== props.settings.ramCustomMb) props.patch({ ramCustomMb: fixed })
  }
})

// 解析该版本实际会使用的 Java，用于提示块与 Java 列表。
watch(
  () => [props.instance.version, props.settings.javaPath] as const,
  async ([version, javaPath], _prev, onCleanup) => {
    let cancelled = false
    onCleanup(() => {
      cancelled = true
    })
    const manager = javaManager
    const list = await manager.allAvailable()
    if (cancelled) return
    jres.value = list

    const resolved = await manager.resolveFor(version)
    if (cancelled) return
    if (resolved.jre) {
      javaText.value = `将会使用: Java ${resolved.jre.major} (${resolved.jre.version}): ${resolved.jre.path}`
    } else if (javaPath) {
      javaText.value = `将会使用: ${javaPath}`
    } else {
      javaText.value = '尚未找到可用的 Java，请在「高级选项」中手动指定路径'
    }
  },
  { immediate: true },
)
</script>

<template>
  <!-- 面板说明（可关闭） -->
  <div
    v-if="showHint"
    style="display: flex; align-items: center; gap: 8px; margin-bottom: 16px"
  >
    <span class="tag">仅当前版本</span>
    <span class="setting-desc">
      这些设置只对该游戏版本生效。
    </span>
    <AlxIcon
      name="x"
      :size="14"
      style="cursor: pointer; color: var(--text-sub)"
      @click="showHint = false"
    />
  </div>

  <!-- ---------------------- 启动选项 ---------------------- -->
  <SettingGroup title="启动选项" :collapsible="false">
    <div class="setting-row">
      <div class="setting-label">游戏窗口标题</div>
      <input
        class="setting-input"
        :value="settings.title"
        placeholder="跟随全局设置"
        @change="onTextInput('title', $event)"
      />
    </div>
    <div class="setting-row">
      <div class="setting-label">自定义信息</div>
      <input
        class="setting-input"
        :value="settings.info"
        placeholder="跟随全局设置"
        @change="onTextInput('info', $event)"
      />
    </div>
    <div class="setting-row">
      <div class="setting-label">
        Java
        <div class="setting-desc">{{ javaText }}</div>
      </div>
      <div style="display: flex; flex-direction: column; gap: 8px; align-items: flex-end">
        <AlxSelect
          :model-value="javaModeValue"
          :options="JAVA_MODE_OPTIONS"
          @update:model-value="(v: string) => patch({ javaMode: v as InstanceSettings['javaMode'] })"
        />
        <input
          v-if="javaModeValue === 'custom'"
          class="setting-input"
          style="width: 280px"
          :value="settings.javaPath"
          placeholder="Java 可执行文件的完整路径"
          @change="onTextInput('javaPath', $event)"
        />
      </div>
    </div>
    <div class="setting-row">
      <div class="setting-label">
        版本隔离
        <div class="setting-desc">{{ isolationDesc }}</div>
      </div>
      <AlxSelect
        :model-value="isolationValue"
        :options="ISOLATION_OPTIONS"
        @update:model-value="(v: string) => patch({ isolation: v as InstanceSettings['isolation'] })"
      />
    </div>
  </SettingGroup>

  <!-- ---------------------- 内存分配 ---------------------- -->
  <SettingGroup title="内存分配" :collapsible="false">
    <div class="setting-row">
      <div class="setting-label">
        内存分配方式
        <div v-if="totalMemoryMb > 0" class="setting-desc">
          系统总内存 {{ (totalMemoryMb / 1024).toFixed(1) }} GB，最多可分配
          {{ formatRam(memoryMaxMb) }}
        </div>
      </div>
      <AlxSelect
        :model-value="settings.ramType"
        :options="RAM_TYPE_OPTIONS"
        @update:model-value="(v: string) => patch({ ramType: v as InstanceSettings['ramType'] })"
      />
    </div>
    <div v-if="settings.ramType === 'custom'" class="setting-row">
      <div class="setting-label">
        自定义内存
        <div class="setting-desc">{{ formatRam(ramDraft) }}</div>
      </div>
      <input
        type="range"
        class="setting-range"
        min="512"
        :max="memoryMaxMb"
        step="256"
        :value="ramDraft"
        @input="onRamInput"
        @change="commitRam"
      />
    </div>
    <!-- 内存分配概览：显示实际会传给 JVM 的堆大小 -->
    <div class="setting-row">
      <div class="setting-label">游戏分配内存</div>
      <span class="item-meta">{{ assignedMemoryGb }} GB</span>
    </div>
    <div class="setting-row">
      <div class="setting-label">
        启动游戏前进行内存优化
        <div class="setting-desc">启动前整理一次本机可用内存，减少刚开机就启动时的卡顿</div>
      </div>
      <AlxSelect
        :model-value="settings.advanceMemoryOptimize"
        :options="MEMORY_OPTIMIZE_OPTIONS"
        @update:model-value="
          (v: string) => patch({ advanceMemoryOptimize: v as InstanceSettings['advanceMemoryOptimize'] })
        "
      />
    </div>
  </SettingGroup>

  <!-- ---------------------- 服务器 ---------------------- -->
  <SettingGroup title="服务器" :collapsible="false">
    <div class="setting-row">
      <div class="setting-label">
        登录方式
        <div class="setting-desc">{{ loginModeDesc }}</div>
      </div>
      <AlxSelect
        :model-value="settings.serverLogin"
        :options="LOGIN_MODE_OPTIONS"
        @update:model-value="
          (v: string) => patch({ serverLogin: v as InstanceSettings['serverLogin'] })
        "
      />
    </div>
    <div class="setting-row">
      <div class="setting-label">
        自动进入服务器
        <div class="setting-desc">启动后自动连接该地址，服务器需已保存过地址</div>
      </div>
      <input
        class="setting-input"
        :value="settings.serverAutoEnter"
        placeholder="例如：127.0.0.1:25565"
        @change="onTextInput('serverAutoEnter', $event)"
      />
    </div>
  </SettingGroup>

  <!-- ---------------------- 高级选项（默认折叠） ---------------------- -->
  <SettingGroup title="高级选项" :default-open="false">
    <div class="setting-row">
      <div class="setting-label">Java 虚拟机参数</div>
      <input
        class="setting-input"
        :value="settings.advanceJvm"
        placeholder="跟随全局设置"
        @change="onTextInput('advanceJvm', $event)"
      />
    </div>
    <div class="setting-row">
      <div class="setting-label">游戏参数</div>
      <input
        class="setting-input"
        :value="settings.advanceGame"
        placeholder="跟随全局设置"
        @change="onTextInput('advanceGame', $event)"
      />
    </div>
    <div class="setting-row">
      <div class="setting-label">
        启动前执行命令
        <div class="setting-desc">在该版本目录下执行，输出会写进启动日志</div>
      </div>
      <input
        class="setting-input"
        :value="settings.advanceRun"
        placeholder="跟随全局设置"
        @change="onTextInput('advanceRun', $event)"
      />
    </div>
    <div class="setting-row">
      <div class="setting-label">Java 列表</div>
      <AlxSelect
        :model-value="settings.javaPath"
        :options="javaListOptions"
        @update:model-value="pickJava"
      />
    </div>
    <div class="setting-row">
      <div class="setting-label">内存管理</div>
      <AlxSelect
        :model-value="settings.advanceGc"
        :options="GC_OPTIONS"
        @update:model-value="(v: string) => patch({ advanceGc: v as InstanceSettings['advanceGc'] })"
      />
    </div>
    <div class="setting-row">
      <div class="setting-label">
        禁止更新 Mod
        <div class="setting-desc">模组管理页的「检查更新」按钮按此关掉，别的实例不受影响</div>
      </div>
      <AlxToggle
        :model-value="settings.advanceDisableModUpdate"
        @update:model-value="(v: boolean) => patch({ advanceDisableModUpdate: v })"
      />
    </div>
    <div class="setting-row">
      <div class="setting-label">
        关闭文件校验
        <div class="setting-desc">跳过启动前的 jar 与 natives 完整性检查，缺文件时改由 JVM 自己报错</div>
      </div>
      <AlxToggle
        :model-value="settings.advanceSkipFileCheck"
        @update:model-value="(v: boolean) => patch({ advanceSkipFileCheck: v })"
      />
    </div>
    <div class="setting-row">
      <div class="setting-label">
        禁用 Java Launch Wrapper
        <div class="setting-desc">只在非 GBK 代码页的系统上生效，用于修 Java 18+ 传中文参数乱码</div>
      </div>
      <AlxToggle
        :model-value="settings.advanceDisableJLW"
        @update:model-value="(v: boolean) => patch({ advanceDisableJLW: v })"
      />
    </div>
    <div class="setting-row">
      <div class="setting-label">
        禁用 LWJGL Unsafe Agent
        <div class="setting-desc">只对依赖 lwjgl 3.4.1 的版本生效</div>
      </div>
      <AlxToggle
        :model-value="settings.advanceDisableLUA"
        @update:model-value="(v: boolean) => patch({ advanceDisableLUA: v })"
      />
    </div>
  </SettingGroup>

  <!-- 底部：跳转全局设置 -->
  <div style="display: flex; justify-content: center; margin-top: 4px">
    <button type="button" class="btn-sub" style="flex: none; padding: 0 18px" @click="goGlobalSettings">
      全局设置
    </button>
  </div>
</template>
