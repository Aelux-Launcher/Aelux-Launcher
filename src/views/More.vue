<script setup lang="ts">
/**
 * 更多模块（与设置页同一套卡片语言）：
 *   侧栏分组由 SideNav 负责（帮助 / 关于 / 反馈 / 日志 / 联机），
 *   这里按 URL 参数 sec 渲染对应分节内容：
 *     help     —— 帮助文档（单张卡片，折叠条目，阅读全文进入详情副页面）
 *     about    —— 关于（软件信息 / 特别鸣谢 / 法律信息）
 *     feedback —— 反馈与建议（GitHub Issues / 官方交流群 / 提交前准备）
 *     logs     —— 日志（按版本分组的日志文件，可打开所在文件夹或删除）
 *     online   —— 联机（见 views/more/OnlineSection.vue）
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { call } from '../lib/bridge'
import { confirmDialog } from '../lib/dialog'
import { toast } from '../lib/toast'
import AlxIcon from '../components/AlxIcon.vue'
import SettingGroup from '../components/SettingGroup.vue'
import type { IconName } from '../components/icons'
import { loaderIconUrl } from '../lib/loaderIcons'
import type { GameInstance } from '../lib/types'
import { useAppStore } from '../stores/app'
import { HELP_ENTRIES, type HelpEntry } from './help'
import OnlineSection from './more/OnlineSection.vue'
import RoomsSection from './more/RoomsSection.vue'

type Section = 'help' | 'about' | 'feedback' | 'logs' | 'online' | 'rooms'

const props = defineProps<{ sec: string }>()

const store = useAppStore()

/** 当前分节（非法值回落到帮助）。 */
const section = computed<Section>(() =>
  (['help', 'about', 'feedback', 'logs', 'online', 'rooms'] as const).includes(props.sec as Section)
    ? (props.sec as Section)
    : 'help',
)

/* ------------------------------- 帮助文档 ------------------------------- */

/** 按条目的 group 字段分组（保持 HELP_ENTRIES 里的出现顺序）。 */
const helpGroups = computed(() => {
  const groups: Array<{ title: string; items: HelpEntry[] }> = []
  const index = new Map<string, number>()
  for (const e of HELP_ENTRIES) {
    let i = index.get(e.group)
    if (i === undefined) {
      i = groups.length
      index.set(e.group, i)
      groups.push({ title: e.group, items: [] })
    }
    groups[i].items.push(e)
  }
  return groups
})

/** 进入帮助详情副页面（顶栏切换为「← 返回 + 条目标题」）。 */
function readFull(e: HelpEntry) {
  store.openSubPage({ kind: 'help', entryId: e.id, title: e.title })
}

/* --------------------------------- 关于 --------------------------------- */

/** 特别鸣谢：启动器实际使用的项目与数据来源（brand 为品牌色，图标按品牌着色）。 */
const THANKS: Array<{ title: string; desc: string; url: string; icon: IconName; brand: string; plain?: boolean }> = [
  { title: 'Mojang', desc: '提供 Minecraft 版本清单、游戏资源与依赖库', url: 'https://www.minecraft.net', icon: 'minecraft-favicon', brand: '#3C8527', plain: true },
  { title: 'BMCLAPI', desc: '国内镜像：版本清单、依赖库、资源、Forge / NeoForge / Fabric / OptiFine 元数据', url: 'https://bmclapi2.bangbang93.com', icon: 'bmclapi', brand: '#E8890C', plain: true },
  { title: 'Bugg 源站', desc: '依赖库与原版资源的缓存直出镜像（mirror.bugg.icu / translate.bugg.icu）', url: 'https://mirror.bugg.icu', icon: 'bugg', brand: '#7C5CFF', plain: true },
  { title: 'MCIM', desc: '提供 Modrinth / CurseForge 的 API 与文件镜像加速', url: 'https://www.mcimirror.top', icon: 'mcim', brand: '#4F46E5', plain: true },
  { title: 'Modrinth', desc: '提供 Mod / 整合包 / 资源包的项目与版本数据', url: 'https://modrinth.com', icon: 'modrinth', brand: '#1BD96A' },
  { title: 'CurseForge', desc: '提供 Mod / 整合包 / 世界的项目与文件数据', url: 'https://www.curseforge.com', icon: 'curseforge', brand: '#F16436' },
  { title: 'FabricMC', desc: '提供 Fabric 加载器与安装器元数据', url: 'https://fabricmc.net', icon: 'fabric', brand: '#B58B6A' },
  { title: 'QuiltMC', desc: '提供 Quilt 加载器与安装器元数据', url: 'https://quiltmc.org', icon: 'quilt', brand: '#961AD4' },
  { title: 'Forge', desc: '提供 Forge 加载器与安装器', url: 'https://files.minecraftforge.net', icon: 'forge', brand: '#1E4A75' },
  { title: 'NeoForge', desc: '提供 NeoForge 加载器与安装器', url: 'https://neoforged.net', icon: 'neoforge', brand: '#F0A32B' },
  { title: 'OptiFine', desc: '提供 OptiFine 版本清单与安装包', url: 'https://optifine.net', icon: 'optifine', brand: '#B3162B' },
  { title: 'Eclipse Adoptium', desc: '提供 Temurin Java 运行时下载源', url: 'https://adoptium.net', icon: 'adoptium', brand: '#FF8500' },
  { title: '阿里巴巴开源镜像', desc: '提供 Maven 依赖库镜像（镜像未同步时兜底）', url: 'https://maven.aliyun.com', icon: 'alibabacloud', brand: '#FF6A00' },
  { title: '清华 TUNA 镜像', desc: '提供 Adoptium Java 安装包的国内镜像', url: 'https://mirrors.tuna.tsinghua.edu.cn', icon: 'tuna-mirror', brand: '#6A3EA1', plain: true },
  { title: 'Microsoft / Xbox', desc: '提供微软正版账号与 Xbox Live 认证', url: 'https://www.microsoft.com', icon: 'microsoft', brand: '#0078D4' },
  { title: 'LittleSkin', desc: '提供默认的外置登录（Yggdrasil）服务器', url: 'https://littleskin.cn', icon: 'littleskin', brand: '#3AA6D8', plain: true },
  { title: 'authlib-injector', desc: '提供外置登录与皮肤支持', url: 'https://github.com/yushijinhun/authlib-injector', icon: 'key', brand: '#E45735' },
]

/** 法律信息折叠面板展开态。 */
const legalOpen = ref(false)

/** 与 Rust 侧 reqwest 客户端一致的 UA：启动器名 + 版本号，镜像方据此识别接入方。 */

/** 版权起始年份；当前年份大于起始年份时显示区间。 */
const COPYRIGHT_START = 2026
const copyrightYears = computed(() => {
  const year = new Date().getFullYear()
  return year > COPYRIGHT_START ? `${COPYRIGHT_START} - ${year}` : `${COPYRIGHT_START}`
})

/* --------------------------------- 反馈 --------------------------------- */

/** GitHub Issues 反馈入口（与 build.rs 的 AELUX_UPDATE_REPO 保持一致）。 */
const ISSUES_URL = 'https://github.com/Aelux-Launcher/Aelux-Launcher/issues'
/** 官方交流群（腾讯 QQ 群邀请链接）。 */
const GROUP_URL = 'https://qm.qq.com/q/MvHrRtdjCW'

/** 提交反馈前建议准备的信息。 */
const FEEDBACK_TIPS = [
  { title: '启动器版本号', desc: '可在「关于」页查看当前版本，便于确认问题所在的版本。' },
  { title: '问题复现步骤', desc: '按顺序说明操作步骤，必要时附上截图或录屏。' },
  { title: '相关日志文件', desc: '日志能帮助快速定位问题，提交前可以先到日志页确认。' },
]

/** 打开外部网页（统一走内核 open_external，失败给出提示）。 */
async function openExternal(url: string) {
  try {
    await call('open_external', { url })
  } catch (e) {
    toast.error(`无法打开网页：${(e as Error).message}`)
  }
}

/** 从「提交前请准备」跳到日志页。 */
function openLogs() {
  store.setNav('more', 'logs')
  void store.routerPush('/more/logs')
}

/* --------------------------------- 日志 --------------------------------- */

/** 内核返回的一条日志文件。 */
interface LogEntry {
  instanceId: string
  name: string
  path: string
  source: string
  /* 内核读不到文件元信息时（权限 / 目录项异常）会返回 null，不能当 0 处理 */
  sizeBytes: number | null
  modifiedSecs: number | null
}

/** 全部日志（按实例 id 分组展示）。 */
const logs = ref<LogEntry[]>([])
const logsLoading = ref(false)
const logsError = ref('')

/** 当前查看日志的实例 id（空 = 显示版本列表）。 */
const logInstanceId = ref('')

/** 当前实例。 */
const currentInstance = computed(
  () => store.instances.find((i) => i.id === logInstanceId.value) ?? null,
)

/** 当前实例的日志（最近修改的在前，与内核排序一致）。 */
const currentLogs = computed(() => logs.value.filter((l) => l.instanceId === logInstanceId.value))

/** 每个实例的日志数量。 */
const logCounts = computed(() => {
  const map: Record<string, number> = {}
  for (const l of logs.value) map[l.instanceId] = (map[l.instanceId] ?? 0) + 1
  return map
})

/** 读取日志清单（进入日志页时刷新一次）。 */
async function loadLogs() {
  if (logsLoading.value) return
  logsLoading.value = true
  logsError.value = ''
  try {
    logs.value = await call<LogEntry[]>('list_logs')
  } catch (e) {
    logsError.value = (e as Error).message
    toast.error(`读取日志失败：${logsError.value}`)
  } finally {
    logsLoading.value = false
  }
}

// 切换到日志页时刷新；离开时回到版本列表。
watch(
  section,
  (s) => {
    logInstanceId.value = ''
    if (s === 'logs') void loadLogs()
  },
  { immediate: true },
)

/** 加载器显示名。 */
const LOADER_LABEL: Record<string, string> = {
  vanilla: '原版',
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
}

function loaderLabel(i: GameInstance): string {
  return LOADER_LABEL[i.loader || 'vanilla'] ?? i.loader
}

/** 实例图标：原版草方块，其余用对应加载器图标。 */
function loaderIconSrc(i: GameInstance): string | null {
  return loaderIconUrl(i.loader || 'vanilla')
}

function loaderIcon(i: GameInstance): string {
  const key = i.loader || 'vanilla'
  return key === 'vanilla' ? 'minecraft' : key
}

/** 实例的日志数量。 */
function logCount(id: string): number {
  return logCounts.value[id] ?? 0
}

/** 日志标题（启动器捕获的输出统一显示为「启动日志」）。 */
function logTitle(l: LogEntry): string {
  return l.source === 'launcher' ? '启动日志' : l.name
}

/** 日志副文本：文件名（启动器日志）+ 大小 + 修改时间。 */
function logDesc(l: LogEntry): string {
  const parts = [formatSize(l.sizeBytes), formatTime(l.modifiedSecs)]
  if (l.source === 'launcher') parts.unshift(l.name)
  return parts.join(' · ')
}

/** 文件体积显示。 */
function formatSize(bytes: number | null): string {
  if (bytes == null) return '大小未知'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 时间显示（Unix 秒 → 本地时间）。 */
function formatTime(sec: number | null): string {
  if (!sec) return '时间未知'
  const d = new Date(sec * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 日志所在目录（打开文件夹用）。 */
function logDir(path: string): string {
  const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return idx > 0 ? path.slice(0, idx) : path
}

/** 打开日志所在文件夹。 */
async function openLogFolder(l: LogEntry) {
  try {
    await call('open_folder_in_explorer', { path: logDir(l.path) })
  } catch (e) {
    toast.error(`打开失败：${(e as Error).message}`)
  }
}

/** 删除日志（二级锁确认，删除后即时从列表移除）。 */
async function deleteLog(l: LogEntry) {
  const ok = await confirmDialog({
    title: '删除日志',
    message: `确定删除日志「${logTitle(l)}」？删除后无法恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  try {
    await call('delete_path', { path: l.path })
    logs.value = logs.value.filter((item) => item.path !== l.path)
    toast.success('日志已删除')
  } catch (e) {
    toast.error(`删除失败：${(e as Error).message}`)
  }
}

/** 顶栏 ← 返回：日志详情优先回到日志列表，再退才离开模块。 */
function handleInnerBack(): boolean {
  if (section.value === 'logs' && logInstanceId.value) {
    logInstanceId.value = ''
    return true
  }
  return false
}

onMounted(() => store.setInnerBack(handleInnerBack))
onBeforeUnmount(() => store.setInnerBack(null))

</script>

<template>
  <div class="page-view active sub-page settings-page">
    <!-- ============================ 帮助文档 ============================ -->
    <template v-if="section === 'help'">
      <SettingGroup
        v-for="g in helpGroups"
        :key="g.title"
        :title="g.title"
      >
        <div
          v-for="e in g.items"
          :key="e.id"
          class="list-item list-clickable help-row"
          @click="readFull(e)"
        >
          <div class="item-left">
            <div class="item-icon"><AlxIcon :name="e.icon" :size="20" /></div>
            <div class="item-info">
              <div class="item-title">{{ e.title }}</div>
              <div class="item-desc help-desc">{{ e.summary }}</div>
            </div>
          </div>
          <AlxIcon name="chevron-right" :size="16" class="help-chevron" />
        </div>
      </SettingGroup>
    </template>

    <!-- ============================== 关于 ============================== -->
    <template v-else-if="section === 'about'">
      <!-- 应用概览卡：图标 + 名称 + 版本标签 -->
      <div class="about-hero">
        <div class="about-logo"><img src="/favicon.svg" width="44" height="44" alt="Aelux" /></div>
        <div class="about-hero-info">
          <div class="about-name">Aelux Launcher</div>
          <div class="about-desc">极简风格的 Minecraft 启动器</div>
          <div class="about-badges">
            <span class="tag">v{{ store.appVersion }}</span>
            <span class="tag">
              {{ store.coreVersion === 'preview' ? '预览模式' : `内核 v${store.coreVersion}` }}
            </span>
          </div>
        </div>
      </div>

      <SettingGroup title="软件信息" :collapsible="false">
        <div class="setting-row">
          <div class="setting-label">
            启动器版本
            <div class="setting-desc">当前正在运行的启动器版本</div>
          </div>
          <div class="setting-controls">v{{ store.appVersion }}</div>
        </div>
        <div class="setting-row">
          <div class="setting-label">
            内核版本
            <div class="setting-desc">Rust 动态库 aelux-core</div>
          </div>
          <div class="setting-controls">
            {{ store.coreVersion === 'preview' ? '预览模式（无内核）' : `v${store.coreVersion}` }}
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-label">开源协议</div>
          <div class="setting-controls">MIT License</div>
        </div>
      </SettingGroup>

      <SettingGroup title="特别鸣谢" :collapsible="false">
        <div v-for="t in THANKS" :key="t.title" class="list-item">
          <div class="item-left">
            <div :class="['item-icon', t.plain ? 'plain' : 'brand']" :style="{ '--brand': t.brand }">
              <AlxIcon :name="t.icon" :size="20" />
            </div>
            <div class="item-info">
              <div class="item-title">{{ t.title }}</div>
              <div class="item-desc">{{ t.desc }}</div>
            </div>
          </div>
          <button
            v-if="t.url"
            type="button"
            class="btn-download btn-ghost thanks-open"
            @click="openExternal(t.url)"
          >
            <AlxIcon name="external" :size="13" />
            <span>打开</span>
          </button>
        </div>
      </SettingGroup>

      <SettingGroup title="法律信息" :collapsible="false">
        <div class="legal-copy">
          <div class="legal-copy-label">版权所有</div>
          <div class="legal-copy-desc">版权署名不影响 MIT 许可证授予的使用、修改与再分发权利。</div>
          <div class="legal-copy-value">© {{ copyrightYears }} Re0XIAOPA / 阿Mao嚯嚯及贡献者</div>
        </div>
        <div
          :class="['accordion-item legal-item', legalOpen ? 'active' : '']"
          @click="legalOpen = !legalOpen"
        >
          <div class="accordion-header">
            <span>许可与版权声明</span>
            <AlxIcon name="chevron-down" :size="16" />
          </div>
          <div class="accordion-content">
            <p class="legal-text">
              本软件及其界面形态均为独立实现，未包含任何第三方项目的源代码或素材。
              软件按 MIT 许可证发布，你可以在保留版权声明的前提下自由使用、修改与再分发。
              软件内展示的游戏名称、图标及相关资源归各自权利人所有，本项目仅用于标识与说明用途。
            </p>
            <p class="legal-text">
              版权所有 © {{ copyrightYears }} Re0XIAOPA / 阿Mao嚯嚯及贡献者。
              版权署名与 MIT 许可证并不冲突：MIT 许可证允许商业使用、修改与再分发，
              仅要求在所有副本或实质性部分中保留上述版权声明与许可声明。
            </p>
            <p class="legal-text">
              联机功能随软件一同分发第三方组件，各自保留原有许可：陶瓦 Terracotta（AGPL-3.0，作者 burningtnt）、
              EasyTier（Apache-2.0）、frp（Apache-2.0）。组件以独立程序形式下载到数据目录，未与本体代码合并。
            </p>
          </div>
        </div>
      </SettingGroup>
    </template>

    <!-- ============================ 反馈与建议 ============================ -->
    <template v-else-if="section === 'feedback'">
      <SettingGroup title="反馈渠道" :collapsible="false">
        <div class="list-item feedback-row">
          <div class="item-left">
            <div class="item-icon brand" style="--brand: #181717"><AlxIcon name="github" :size="20" /></div>
            <div class="item-info">
              <div class="item-title">GitHub Issues</div>
              <div class="item-desc">遇到问题或有功能建议？欢迎提交 Issue。</div>
            </div>
          </div>
          <button type="button" class="btn-download btn-ghost feedback-action" @click="openExternal(ISSUES_URL)">
            前往反馈
          </button>
        </div>
        <div class="list-item feedback-row">
          <div class="item-left">
            <div class="item-icon brand" style="--brand: #12B7F5"><AlxIcon name="qq" :size="20" /></div>
            <div class="item-info">
              <div class="item-title">官方交流群</div>
              <div class="item-desc">加入官方交流群，与其他玩家交流使用技巧。</div>
            </div>
          </div>
          <button type="button" class="btn-download btn-ghost feedback-action" @click="openExternal(GROUP_URL)">
            查看群信息
          </button>
        </div>
      </SettingGroup>

      <SettingGroup title="提交前请准备" :collapsible="false">
        <div v-for="(t, i) in FEEDBACK_TIPS" :key="t.title" class="list-item feedback-row">
          <div class="item-left">
            <span class="feedback-index">{{ i + 1 }}</span>
            <div class="item-info">
              <div class="item-title">{{ t.title }}</div>
              <div class="item-desc">{{ t.desc }}</div>
            </div>
          </div>
          <button
            v-if="t.title === '相关日志文件'"
            type="button"
            class="btn-download btn-ghost feedback-action"
            @click="openLogs"
          >
            查看日志
          </button>
        </div>
      </SettingGroup>
    </template>

    <!-- ============================== 日志 ============================== -->
    <template v-else-if="section === 'logs'">
      <!-- 某个版本的日志列表 -->
      <template v-if="currentInstance">
        <SettingGroup
          :title="currentInstance.name"
          :collapsible="false"
          :extra="`${currentLogs.length} 个日志`"
        >
          <p class="setting-note">
            {{ currentInstance.version }} · {{ loaderLabel(currentInstance) }}
          </p>

          <div v-if="currentLogs.length === 0" class="empty-state log-empty">
            <AlxIcon name="file-text" :size="32" />
            <div>该版本还没有日志，启动一次游戏后就会生成。</div>
          </div>

          <div v-for="l in currentLogs" :key="l.path" class="list-item log-row">
            <div class="item-left">
              <div class="item-icon"><AlxIcon name="file-text" :size="20" /></div>
              <div class="item-info">
                <div class="item-title">{{ logTitle(l) }}</div>
                <div class="item-desc">{{ logDesc(l) }}</div>
              </div>
            </div>
            <div class="item-right">
              <button type="button" class="btn-download btn-ghost log-action" @click="openLogFolder(l)">
                打开文件夹
              </button>
              <button type="button" class="btn-download btn-ghost log-action danger" @click="deleteLog(l)">
                删除
              </button>
            </div>
          </div>
        </SettingGroup>
      </template>

      <!-- 版本列表 -->
      <template v-else>
        <SettingGroup
          title="日志"
          :collapsible="false"
          :extra="`${store.instances.length} 个版本`"
        >
          <p class="setting-note">
            按版本查看启动器与游戏生成的日志；进入后可打开所在文件夹或删除。
          </p>

          <div v-if="logsLoading" class="empty-state log-empty">
            <AlxIcon name="clock" :size="32" />
            <div>正在读取日志…</div>
          </div>

          <div v-else-if="logsError" class="empty-state log-empty">
            <AlxIcon name="alert-circle" :size="32" />
            <div>读取日志失败：{{ logsError }}</div>
            <button type="button" class="btn-download btn-ghost log-retry" @click="loadLogs">重试</button>
          </div>

          <div v-else-if="store.instances.length === 0" class="empty-state log-empty">
            <AlxIcon name="info" :size="32" />
            <div>还没有安装任何版本，安装后才能查看日志。</div>
          </div>

          <template v-else>
            <div
              v-for="i in store.instances"
              :key="i.id"
              class="list-item list-clickable log-instance-row"
              @click="logInstanceId = i.id"
            >
              <div class="item-left">
                <div class="item-icon">
                  <img v-if="loaderIconSrc(i)" :src="loaderIconSrc(i) || ''" width="20" height="20" alt="" />
                  <AlxIcon v-else :name="loaderIcon(i)" :size="20" />
                </div>
                <div class="item-info">
                  <div class="item-title">{{ i.name }}</div>
                  <div class="item-desc">{{ i.version }} · {{ loaderLabel(i) }}</div>
                </div>
              </div>
              <div class="item-right">
                <span class="tag">{{ logCount(i.id) }} 个日志</span>
                <AlxIcon name="chevron-right" :size="16" class="log-chevron" />
              </div>
            </div>
          </template>
        </SettingGroup>
      </template>
    </template>

    <!-- ============================== 联机 ============================== -->
    <OnlineSection v-else-if="section === 'online'" />
    <!-- ============================== 房间 ============================== -->
    <RoomsSection v-else-if="section === 'rooms'" />
  </div>
</template>

<style scoped>
/* ------------------------------ 帮助文档 ------------------------------ */
.help-row {
  padding: 10px 16px;
}
.help-desc {
  overflow: hidden;
  /* 长说明最多两行，避免「Minecraft: Java &…」这种把关键信息截断的半句
     （.item-desc 全局是 nowrap，这里必须显式改回 normal 才能换行） */
  white-space: normal;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.help-chevron {
  flex: none;
  color: var(--text-sub);
}

/* -------------------------------- 关于 -------------------------------- */
.about-hero {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 20px;
  margin-bottom: 16px;
  border: 1px solid var(--border-light);
  border-radius: 10px;
  background: var(--bg-color);
}
.about-logo {
  width: 64px;
  height: 64px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 14px;
  background: var(--icon-bg);
  color: var(--text-main);
}
.about-hero-info {
  min-width: 0;
}
.about-name {
  font-size: 20px;
  font-weight: 600;
  color: var(--text-main);
}
.about-desc {
  margin-top: 4px;
  font-size: 13px;
  color: var(--text-sub);
}
.about-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.thanks-open {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 32px;
}
/* 位图品牌图标自带底色与辨识度，不再套一层品牌色块（否则等于底色套底色）。 */
.item-icon.plain {
  background: transparent;
  border-radius: 8px;
}
.legal-item {
  border-radius: 0;
  padding: 14px 16px;
}
.legal-item:hover { background-color: transparent; }
.legal-item:active { background-color: transparent; }
.legal-item :deep(.accordion-header) { font-size: 14px; }
.legal-copy {
  padding: 14px 16px;
  border-bottom: 1px solid var(--border-light);
}
.legal-copy-label {
  font-size: 14px;
  font-weight: 500;
}
.legal-copy-desc {
  margin-top: 3px;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-sub);
}
.legal-copy-value {
  margin-top: 8px;
  font-size: 12.5px;
  color: var(--text-main);
}
.legal-text {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.75;
  color: var(--text-sub);
}
.legal-text + .legal-text {
  margin-top: 10px;
}
.thanks-note {
  padding: 12px 16px 0;
  line-height: 1.7;
}
.thanks-note code {
  padding: 0 4px;
  border-radius: 4px;
  background: var(--icon-bg);
  font-family: var(--aelux-font-mono);
  font-size: 12px;
}

/* ------------------------------ 反馈与建议 ------------------------------ */
.feedback-row {
  padding: 12px 16px;
}
.feedback-index {
  width: 24px;
  height: 24px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--icon-bg);
  color: var(--text-sub);
  font-size: 12px;
  font-weight: 600;
}
.feedback-action {
  height: 32px;
  flex: none;
}

/* -------------------------------- 日志 -------------------------------- */
.log-instance-row {
  padding: 10px 16px;
}
.log-row {
  padding: 10px 16px;
}
.log-action {
  height: 32px;
}
.log-action.danger {
  color: #e5484d;
}
.log-chevron {
  color: var(--text-sub);
  flex: none;
}
.log-empty {
  padding: 48px 0;
}
.log-retry {
  height: 32px;
  margin-top: 12px;
}

</style>
