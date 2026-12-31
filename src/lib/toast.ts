/**
 * 轻量 toast：全局响应式队列，App.vue 渲染，业务侧 toast.success(...) 即用。
 *
 * 克制原则：成功类只保留「页面上看不到结果」的反馈（复制到剪贴板、生成的文件路径、
 * 批量数量、破坏性操作结果）；纯状态回声（已保存 / 已刷新 / 已切换 / 已启动）
 * 一律不弹，靠界面自身变化表达。
 */
import { reactive } from 'vue'

export type ToastKind = 'success' | 'error' | 'warning' | 'info'

export interface ToastItem {
  id: number
  kind: ToastKind
  text: string
}

export const toasts = reactive<{ items: ToastItem[] }>({ items: [] })

let nextId = 1

function dismiss(id: number) {
  const idx = toasts.items.findIndex((t) => t.id === id)
  if (idx >= 0) toasts.items.splice(idx, 1)
}

/** 停留时长按类型分档：成功/提示短，失败要留够阅读时间。 */
const DURATION: Record<ToastKind, number> = {
  success: 2000,
  info: 2400,
  warning: 3000,
  error: 4200,
}

function push(kind: ToastKind, text: string) {
  const id = nextId++
  toasts.items.push({ id, kind, text })
  // 最多同时显示 2 条：超出移除最旧的
  if (toasts.items.length > 2) toasts.items.shift()
  window.setTimeout(() => dismiss(id), DURATION[kind])
}

export const toast = {
  success: (text: string) => push('success', text),
  error: (text: string) => push('error', text),
  warning: (text: string) => push('warning', text),
  info: (text: string) => push('info', text),
  dismiss,
}
