<script setup lang="ts">
/**
 * 弹窗（theme.css 的 alx-modal 规格：遮罩 + 居中卡片 + 底部操作区插槽）。
 * 点击遮罩、按 Esc 或调用方传 @close 关闭；操作按钮放 #actions 插槽。
 *
 * 进出场都走 <Transition>：卡片从下方 12px 淡入上浮，关闭时反向淡出，
 * 不再像以前那样「点一下就消失」——遮罩与卡片共用同一条时长曲线。
 */
import { onBeforeUnmount, watch } from 'vue'

const props = defineProps<{ open: boolean; title: string; variant?: 'default' | 'danger' }>()
const emit = defineEmits<{ close: [] }>()

/** Esc 关闭：只在打开期间监听，避免多个弹窗叠着时抢键 */
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation()
    emit('close')
  }
}
watch(
  () => props.open,
  (open) => {
    if (open) window.addEventListener('keydown', onKeydown)
    else window.removeEventListener('keydown', onKeydown)
  },
  { immediate: true },
)
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <!-- 弹窗挂到 body：不受页面滚动容器的 overflow 裁剪，始终全局居中 -->
  <Teleport to="body">
    <Transition name="alx-modal">
      <div v-if="open" class="alx-modal" @click.self="emit('close')">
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
