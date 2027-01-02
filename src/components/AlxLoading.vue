<script setup lang="ts">
/**
 * 通用加载态：挥镐动画 + 文案（PickLoader 的整页/整块版）。
 * 用于下载页版本清单 / 社区资源检索 / 资源详情 / 存档列表等需要明显反馈的区块。
 */
import PickLoader from './PickLoader.vue'

withDefaults(defineProps<{ text?: string }>(), { text: '正在加载…' })
</script>

<template>
  <PickLoader class="alx-loading" :text="text" />
</template>
