<script setup lang="ts">
/**
 * 下载状态页（副页面，/tasks）：只展示本次下载/安装的进度。
 *
 * 布局参考同类启动器的任务窗口，但按本启动器的极简黑白风格重做：
 *   左栏 = 总进度 / 下载速度 / 剩余文件；
 *   右栏 = 本次安装的步骤清单（已完成打勾、下载中显示百分比、等待中为省略号）。
 * 数据全部来自 store 的 downloadState / installing / installError。
 * 启动进度不在这里展示——它在启动页右侧的独立面板里。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useAppStore } from '../stores/app'
import type { DownloadTaskState } from '../lib/types'
import { toast } from '../lib/toast'
import AlxIcon from '../components/AlxIcon.vue'

const store = useAppStore()

/** 用户主动取消后的状态（用于区分「失败」与「已取消」）。
 *  任务失败后按钮会立刻消失，取消标记要一直生效到下一次安装开始。 */
const isCancelled = computed(() => store.cancelRequested)

/** 下载任务清单。 */
const tasks = computed(() => store.downloadState?.tasks ?? [])

/** 一次安装可能有上千个文件：只渲染最近 60 条，其余折叠成一行提示。 */
const STEP_LIMIT = 60
const visibleTasks = computed(() =>
  tasks.value.length > STEP_LIMIT ? tasks.value.slice(-STEP_LIMIT) : tasks.value,
)
const hiddenTaskCount = computed(() => Math.max(0, tasks.value.length - STEP_LIMIT))

/** 剩余文件数（等待 + 下载中）。 */
const remainingFiles = computed(
  () => tasks.value.filter((t) => t.status === 'pending' || t.status === 'downloading').length,
)

/** 已接收 / 总字节（总大小未知的任务不计入总进度）。 */
const receivedBytes = computed(() => tasks.value.reduce((sum, t) => sum + Math.max(0, t.received), 0))
const totalBytes = computed(() => tasks.value.reduce((sum, t) => sum + (t.total > 0 ? t.total : 0), 0))

/** 总进度：有总大小时按字节算，成功结束时固定 100%（失败不显示 100%）。 */
const overallPct = computed(() => {
  if (store.downloadState.finished && store.downloadState.failed === 0) return 100
  if (totalBytes.value <= 0) return 0
  return Math.min(100, Math.round((receivedBytes.value / totalBytes.value) * 100))
})

/** 标题：正在安装的版本名（队列里排着的单独列在下方）。 */
const jobTitle = computed(() => {
  const label = store.runningJob?.label ?? store.installing
  return label ? `${label} 安装` : '下载任务'
})

/** 排队中的安装（先进先出，逐个执行）。 */
const queue = computed(() => store.installQueue)

/** 剩余时间估算：按当前瞬时速度折算剩余字节（速度为 0 时显示占位）。 */
const etaLabel = computed(() => {
  if (store.downloadState.finished && store.downloadState.failed === 0) return '已完成'
  const left = totalBytes.value - receivedBytes.value
  if (left <= 0 || speed.value <= 0) return '—'
  const secs = left / speed.value
  if (secs < 60) return `${Math.ceil(secs)} 秒`
  if (secs < 3600) return `${Math.ceil(secs / 60)} 分`
  return `${(secs / 3600).toFixed(1)} 小时`
})

/** 把字节数转成人话。 */
function human(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let v = bytes
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

/** 任务进度百分比（总大小未知时为 0）。 */
function pct(t: DownloadTaskState): number {
  return t.total > 0 ? Math.min(100, Math.round((t.received / t.total) * 100)) : 0
}

/* ------------------------------ 下载速度 ------------------------------ */

/**
 * 每秒采样一次已接收字节，用「近 4 秒窗口平均」算速度（内核暂未直接上报速度）。
 *
 * 不用 1 秒瞬时值：连接刚建立、内核 1MB 缓冲刷盘、换文件空档都会让单次采样
 * 掉到几 KB/s，早期版本会因此显示「4.8 KB/s、预计 6.3 小时」这种离谱数字。
 * 窗口平均在 2 个采样点后才给值，宁可先显示占位也不误导。
 */
const speed = ref(0)
const WINDOW_SAMPLES = 4
let speedTimer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  const samples: Array<{ at: number; bytes: number }> = []
  speedTimer = setInterval(() => {
    const now = performance.now()
    const bytes = receivedBytes.value
    samples.push({ at: now, bytes })
    while (samples.length > WINDOW_SAMPLES + 1) samples.shift()
    if (samples.length < 2) {
      speed.value = 0
      return
    }
    const first = samples[0]
    const seconds = Math.max(1, (now - first.at) / 1000)
    const avg = Math.max(0, (bytes - first.bytes) / seconds)
    // 窗口平均本身已经够稳，只做一次轻衰减让「下载刚停」时数值自然滑落
    speed.value = avg > 0 ? avg : speed.value * 0.5
    if (speed.value > 0 && speed.value < 512) speed.value = 0
  }, 1000)
})

onUnmounted(() => {
  if (speedTimer) clearInterval(speedTimer)
})

/** 速度文案（没有流量时显示占位符）。 */
const speedLabel = computed(() => (speed.value > 0 ? `${human(speed.value)}/s` : '—'))

/** 并发：内核上报的这一轮真正同时在跑的文件数（0 表示还没开跑）。 */
const concurrencyLabel = computed(() =>
  store.parallelWindow > 0 ? `${store.parallelWindow} 个文件` : '—',
)

/**
 * 组行右侧提示：在下的文件名，或「本地已有 N 个」。
 * 原版安装的大多数文件本地已存在，一行「资源文件（340/340）」看不出到底下了什么，
 * 这里把刚跳过的数量和当前文件都摆出来。
 */
function stepHint(t: DownloadTaskState): string {
  if (t.status === 'done' && t.skipped && t.skipped > 0) return `本地已有 ${t.skipped} 个`
  return t.detail ?? ''
}

/** 清空安装队列（正在跑的那个不受影响）。 */
function clearQueue() {
  const n = store.cancelQueuedInstall()
  if (n > 0) toast.info(`已移出 ${n} 个排队任务`)
}
</script>

<template>
  <div class="page-view active sub-page">
    <!-- 失败提示：安装/下载失败后保留错误信息，不再只依赖一次性 toast -->
    <div v-if="store.installError && !store.installing" class="install-error-card">
      <AlxIcon :name="isCancelled ? 'x' : 'alert-circle'" :size="22" />
      <div class="install-error-body">
        <div class="install-error-title">{{ isCancelled ? '下载已取消' : '下载失败' }}</div>
        <div class="install-error-text">{{ store.installError }}</div>
      </div>
      <button type="button" class="btn-download" @click="store.setView('download')">
        返回下载页重试
      </button>
      <button type="button" class="btn-download btn-ghost" @click="store.clearDownloadResult()">
        清除
      </button>
    </div>

    <!-- 空态：安装刚开始时任务清单还没生成，先显示准备中 -->
    <div v-if="tasks.length === 0" class="empty-state">
      <AlxIcon v-if="store.installError" name="alert-circle" :size="32" />
      <AlxIcon v-else name="download" :size="32" />
      <div v-if="store.installing">正在准备 {{ store.installing }} 的下载任务…</div>
      <template v-else-if="store.installError">
        <div>本次下载没有产生任何文件</div>
        <div>请按上方错误信息检查网络或配置后重试。</div>
      </template>
      <template v-else>
        <div>暂无下载任务</div>
        <div>下载游戏版本或社区资源时，进度会显示在这里。</div>
      </template>
    </div>

    <!-- 下载状态：左栏统计 + 右栏步骤清单 -->
    <div v-else class="task-status-layout">
      <aside class="task-stats">
        <div class="task-stat">
          <div class="task-stat-label">总进度</div>
          <div class="task-stat-value">{{ overallPct }} %</div>
          <div class="progress-track">
            <div class="progress-fill" :style="{ width: `${overallPct}%` }" />
          </div>
        </div>
        <div class="task-stat">
          <div class="task-stat-label">下载速度</div>
          <div class="task-stat-value">{{ speedLabel }}</div>
        </div>
        <div class="task-stat">
          <div class="task-stat-label">并发</div>
          <div class="task-stat-value">{{ concurrencyLabel }}</div>
        </div>
        <div class="task-stat">
          <div class="task-stat-label">剩余文件</div>
          <div class="task-stat-value">{{ remainingFiles }}</div>
        </div>
        <div class="task-stat">
          <div class="task-stat-label">预计剩余</div>
          <div class="task-stat-value">{{ etaLabel }}</div>
        </div>
      </aside>

      <section class="task-panel">
        <div class="task-panel-head">
          <span class="task-panel-title">{{ jobTitle }}</span>
          <div class="task-panel-actions">
            <span class="tag">
              {{
                isCancelled
                  ? '已取消'
                  : store.downloadState.failed > 0
                    ? '已失败'
                    : store.downloadState.finished
                      ? '已完成'
                      : '进行中'
              }}
            </span>
            <button
              v-if="!store.downloadState.finished"
              type="button"
              class="btn-download btn-ghost task-cancel-btn"
              @click="store.cancelDownload()"
            >
              取消下载
            </button>
            <!-- 已完成且无失败：给一个清除入口，不然这批任务会一直堆在列表里 -->
            <button
              v-else-if="store.downloadState.failed === 0"
              type="button"
              class="btn-download btn-ghost task-cancel-btn"
              @click="store.clearDownloadResult()"
            >
              清除
            </button>
          </div>
        </div>

        <div class="task-step-list">
          <div v-if="hiddenTaskCount > 0" class="task-step-more">
            已完成并收起 {{ hiddenTaskCount }} 个文件
          </div>
          <div v-for="t in visibleTasks" :key="t.id" class="task-step" :class="t.status">
            <span class="task-step-mark">
              <AlxIcon v-if="t.status === 'done'" name="check" :size="14" />
              <AlxIcon v-else-if="t.status === 'failed'" name="x" :size="14" />
              <span v-else-if="t.status === 'downloading'" class="task-step-pct">{{ pct(t) }}%</span>
              <AlxIcon v-else name="more-horizontal" :size="14" />
            </span>
            <span class="task-step-name" :title="t.detail || t.name">{{ t.name }}</span>
            <!-- 组行只显示「资源文件（12/340）」这种汇总，具体在哪个文件靠这一行小字透出 -->
            <span v-if="stepHint(t)" class="task-step-detail" :title="t.detail || t.name">
              {{ stepHint(t) }}
            </span>
            <!-- 单个任务取消：只对还在跑/排队的行显示，hover 整行才显形 -->
            <button
              v-if="t.status === 'downloading' || t.status === 'pending'"
              type="button"
              class="task-step-cancel"
              :title="`取消这个任务：${t.name}`"
              @click.stop="store.cancelTask(t.id)"
            >
              <AlxIcon name="x" :size="12" />
            </button>
          </div>
        </div>

        <!-- 安装队列：内核安装器写共享的 libraries/assets，多个版本串行执行，这里列出排队项 -->
        <div v-if="queue.length > 0" class="task-queue">
          <div class="task-queue-head">
            <span>排队中 {{ queue.length }} 个版本（依次安装）</span>
            <button type="button" class="task-queue-clear" @click="clearQueue">清空队列</button>
          </div>
          <div v-for="(j, i) in queue" :key="j.key" class="task-queue-item">
            <span class="task-queue-index">{{ i + 1 }}</span>
            <span class="task-queue-name" :title="j.label">{{ j.label }}</span>
            <span class="task-queue-version">{{ j.versionId }}</span>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>
