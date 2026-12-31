<script setup lang="ts">
/**
 * 帮助文章页（全屏阅读视图）：
 * 顶栏左侧是「← 返回 + 文章标题」，左栏导航整块隐藏，正文居中成一条 760px 的阅读栏。
 *
 * 版式取舍：文章不套卡片（卡片语言留给功能页），正文里也不再出现第二层、第三层边框，
 * 标题、提示、表格、折叠全部用间距与字重区分，读文章时眼睛只落在字上。
 */
import { computed } from 'vue'
import AlxIcon from '../components/AlxIcon.vue'
import HelpContent from '../components/HelpContent.vue'
import { findHelpEntry } from './help'

const props = defineProps<{
  entryId: string
  title: string
}>()

/** 当前条目。 */
const entry = computed(() => findHelpEntry(props.entryId))
</script>

<template>
  <div class="page-view active sub-page help-page">
    <!-- 条目不存在：兜底提示（标题用 props.title） -->
    <div v-if="!entry" class="empty-state">
      <AlxIcon name="help-circle" :size="32" />
      <div>没有找到这条帮助内容，它可能已经被移动或删除。</div>
    </div>

    <article v-else class="help-article">
      <p v-if="entry.summary" class="help-lead">{{ entry.summary }}</p>
      <HelpContent :blocks="entry.blocks" />
    </article>
  </div>
</template>

<style scoped>
.help-page {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: 34px;
  padding-bottom: 56px;
}
.help-article {
  width: 100%;
  max-width: 760px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}
/* 导语：比正文大一号，颜色跟正文同级（浅灰在浅底上几乎看不清），不做任何框 */
.help-lead {
  margin: 0;
  font-size: 15px;
  line-height: 1.8;
  color: var(--text-main);
}
</style>
