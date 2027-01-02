<script setup lang="ts">
/**
 * 微软设备码登录弹窗（复用组件）：
 *   展示 userCode + 打开验证页 + 轮询等待 / 成功 / 失败态。
 * open 与状态全部来自 store.deviceFlow，关闭统一走 cancelMicrosoftLogin。
 */
import { computed, ref, watch } from 'vue'
import { useAppStore } from '../stores/app'
import { toast } from '../lib/toast'
import { call } from '../lib/bridge'
import { copyText } from '../lib/clipboard'
import AlxModal from './AlxModal.vue'
import AlxIcon from './AlxIcon.vue'

const store = useAppStore()

const open = computed(() => store.deviceFlow.status !== 'idle')

/** 设备码是否已在剪贴板（自动复制成功，或用户点了代码块）。 */
const copied = ref(false)

// 设备码一拿到就自动写进剪贴板：用户切到浏览器后直接粘贴，
// 不用再切回启动器点一次（代码块仍可点击手动复制）。
watch(
  () => store.deviceFlow.userCode,
  async (code) => {
    if (!code) {
      copied.value = false
      return
    }
    try {
      await copyText(code)
      copied.value = true
    } catch {
      copied.value = false
    }
  },
  { immediate: true },
)

// 登录成功：弹窗自身会显示「登录成功」并自动关闭，不再额外弹 toast。
watch(
  () => store.deviceFlow.status,
  (s) => {
    if (s === 'success') {
      window.setTimeout(() => store.cancelMicrosoftLogin(), 1200)
    }
  },
)

const STATUS_TITLE: Record<string, string> = {
  starting: '正在获取设备码…',
  waiting: '完成微软账户验证',
  success: '登录成功',
  error: '登录失败',
}

/** 复制设备码到剪贴板（非安全上下文下自动回退到 execCommand）。 */
async function copyCode() {
  try {
    await copyText(store.deviceFlow.userCode)
    copied.value = true
    toast.success('设备码已复制')
  } catch {
    copied.value = false
    toast.error('复制失败，请手动选择设备码复制')
  }
}

/** 重新打开验证页（浏览器被关闭时用）。 */
async function reopenVerification() {
  try {
    await call('open_external', { url: store.deviceFlow.verificationUri })
  } catch (e) {
    toast.error(`无法打开网页：${(e as Error).message}`)
  }
}

function close() {
  store.cancelMicrosoftLogin()
}
</script>

<template>
  <AlxModal :open="open" :title="STATUS_TITLE[store.deviceFlow.status] ?? '微软登录'" @close="close">
    <!-- 等待授权 -->
    <template v-if="store.deviceFlow.status === 'waiting'">
      <p class="device-tip">在浏览器打开的页面中输入以下代码完成登录（代码 15 分钟内有效）：</p>
      <button type="button" class="device-code" title="点击复制" @click="copyCode">
        {{ store.deviceFlow.userCode }}
      </button>
      <p v-if="copied" class="device-copied">设备码已自动复制，到网页里直接粘贴即可</p>
      <p class="device-sub">没有弹出浏览器？
        <button type="button" class="device-link" @click="reopenVerification">重新打开验证页</button>
      </p>
      <p class="device-waiting"><span class="device-spinner" /> 等待授权中，完成验证后自动继续…</p>
    </template>

    <!-- 成功（短暂展示后由弹窗关闭复位） -->
    <template v-else-if="store.deviceFlow.status === 'success'">
      <div class="device-success">
        <AlxIcon name="check" :size="28" />
        <span>账户已添加，可点击侧栏账户区进入账户管理页</span>
      </div>
    </template>

    <!-- 失败 -->
    <template v-else-if="store.deviceFlow.status === 'error'">
      <p class="device-error">{{ store.deviceFlow.error }}</p>
      <div class="device-retry">
        <button type="button" class="btn-sub" @click="close">关闭</button>
        <button type="button" class="btn-download" @click="store.startMicrosoftLogin">重试</button>
      </div>
    </template>

    <!-- 获取设备码中 -->
    <template v-else>
      <p class="device-waiting"><span class="device-spinner" /> 正在连接微软服务…</p>
    </template>
    <!-- 获取设备码 / 等待授权：显式取消入口（点击遮罩不再关闭，不能只靠 Esc） -->
    <template
      v-if="store.deviceFlow.status === 'waiting' || store.deviceFlow.status === 'starting'"
      #actions
    >
      <button type="button" class="btn-sub" @click="close">取消登录</button>
    </template>
  </AlxModal>
</template>
