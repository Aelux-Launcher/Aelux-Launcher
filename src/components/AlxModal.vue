<script setup lang="ts">
/**
 * 弹窗（theme.css 的 alx-modal 规格：遮罩 + 居中卡片 + 底部操作区插槽）。
 *
 * 关闭方式：只认操作区里的按钮、右上角没有任何隐式关闭——点击空白遮罩**不会**关闭，
 * 避免误触把确认 / 提示弹窗点掉、没看清内容就取消或丢信息；Esc 仍可关闭。
 * 顶部保留 48px 透明的窗口拖动条（与 top-header 同高）：弹窗打开时仍可拖动窗口，
 * 双击同样切换最大化，不会因为遮罩盖住顶栏而拖不动。
 *
 * 进出场都走 <Transition>：卡片从下方 12px 淡入上浮，关闭时反向淡出，
 * 不再像以前那样「点一下就消失」——遮罩与卡片共用同一条时长曲线。
 */
import { onBeforeUnmount, watch } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { call, isTauri } from '../lib/bridge'
import { isTopModal, pushModal, removeModal } from '../lib/modalStack'

const props = defineProps<{ open: boolean; title: string; variant?: 'default' | 'danger' }>()
const emit = defineEmits<{ close: [] }>()

/** 本弹窗在全局弹窗栈里的身份：Esc 只关最上层，避免叠加弹窗被一起关掉 / 重复取消。 */
const token = Symbol('alx-modal')

/** Esc 关闭：只在打开期间监听；多个弹窗叠着时只有最上层响应。 */
function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !isTopModal(token)) return
  e.stopPropagation()
  emit('close')
}
watch(
  () => props.open,
  (open) => {
    if (open) {
      pushModal(token)
      window.addEventListener('keydown', onKeydown)
    } else {
      removeModal(token)
      window.removeEventListener('keydown', onKeydown)
    }
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  removeModal(token)
  window.removeEventListener('keydown', onKeydown)
})

/** 顶部拖动条：与 top-header 一致，左键按住拖动窗口。 */
function onDragStart(e: MouseEvent) {
  if (e.button !== 0 || !isTauri) return
  void getCurrentWindow().startDragging()
}

/** 双击顶部拖动条切换最大化（与标题栏一致）。 */
function onTitleDoubleClick() {
  if (!isTauri) return
  void call('toggle_maximize_window')
}
</script>

<template>
  <!-- 弹窗挂到 body：不受页面滚动容器的 overflow 裁剪，始终全局居中 -->
  <Teleport to="body">
    <Transition name="alx-modal">
      <div v-if="open" class="alx-modal">
        <!-- 顶部 48px 拖动区：遮罩盖住 top-header 时仍可拖动 / 双击最大化窗口 -->
        <div
          class="alx-modal__drag-region"
          aria-hidden="true"
          @mousedown="onDragStart"
          @dblclick="onTitleDoubleClick"
        ></div>
        <div
          class="alx-modal__box"
          :class="{ 'alx-modal__box--danger': variant === 'danger', 'alx-modal__box--animated': true }"
        >
          <div class="alx-modal__title">{{ title }}</div>
          <div class="alx-modal__body"><slot /></div>
          <div v-if="$slots.actions" class="alx-modal__actions"><slot name="actions" /></div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
