<script setup lang="ts">
/**
 * 帮助详情（副页面）：从「更多 → 帮助」的折叠条目进入。
 *
 * 版式遵循文档页习惯：不放页头搜索框，标题与分组标签直接进正文卡片头部，
 * 正文由 HelpContent 按内容块渲染（段落 / 标题 / 步骤 / 要点 / 表格 / 提示 / 跳转 / 外链）。
 */
import { computed } from 'vue'
import { useAppStore } from '../stores/app'
import AlxIcon from '../components/AlxIcon.vue'
import HelpContent from '../components/HelpContent.vue'
import { findHelpEntry } from './help'

const props = defineProps<{
  entryId: string
  title: string
}>()

const store = useAppStore()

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

    <template v-else>
      <article class="help-article">
        <header class="help-article-head">
          <span class="tag">{{ entry.group }}</span>
          <h1 class="help-article-title">{{ entry.title }}</h1>
          <p v-if="entry.summary" class="help-article-summary">{{ entry.summary }}</p>
        </header>

        <HelpContent :blocks="entry.blocks" />
      </article>

      <!-- 返回帮助列表 -->
      <div class="help-back">
        <button type="button" class="btn-download btn-ghost" @click="store.pageBack()">
          返回帮助列表
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.help-page {
  display: flex;
  flex-direction: column;
  align-items: center;
}
.help-article {
  width: 100%;
  max-width: 760px;
  margin-top: 8px;
  padding: 22px 24px 24px;
  border: 1px solid var(--border-light);
  border-radius: 10px;
  background: var(--bg-color);
}
.help-article-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 16px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--border-light);
}
.help-article-head .tag {
  align-self: flex-start;
}
.help-article-title {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  line-height: 1.4;
  color: var(--text-main);
}
.help-article-summary {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-sub);
}
.help-back {
  display: flex;
  justify-content: center;
  margin-top: 20px;
}
</style>
