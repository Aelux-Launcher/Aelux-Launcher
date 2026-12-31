<script setup lang="ts">
/**
 * 帮助正文渲染器：把 HelpBlock[] 渲染成页面。
 *
 * 新增一种正文组件时，只需要在 help/types.ts 加一个块类型，
 * 然后在这里加一个分支与样式；内容文件不需要碰模板。
 */
import { useAppStore } from '../stores/app'
import AlxIcon from './AlxIcon.vue'
import type { HelpActionKey, HelpBlock } from '../views/help/types'
import { call } from '../lib/bridge'

defineProps<{ blocks: HelpBlock[] }>()

const store = useAppStore()

/** 站内跳转：把帮助里的动作键翻译成实际导航。 */
function runAction(target: HelpActionKey) {
  switch (target) {
    case 'accounts':
      store.openSubPage({ kind: 'accounts' })
      return
    case 'select':
      store.openSubPage({ kind: 'select' })
      return
    case 'download':
      store.setView('download')
      return
    case 'logs':
      store.setView('more')
      store.setNav('more', 'logs')
      return
    case 'settings-java':
      store.setView('settings')
      store.setNav('settings', 'java')
      return
    case 'settings-general':
      store.setView('settings')
      store.setNav('settings', 'general')
      return
    case 'settings-download':
      store.setView('settings')
      store.setNav('settings', 'download')
      return
    case 'settings-global':
      store.setView('settings')
      store.setNav('settings', 'global')
      return
    case 'instance-setup': {
      const id = store.selectedInstance?.id
      if (!id) {
        store.setView('download')
        return
      }
      store.openSubPage({ kind: 'instance', instanceId: id, tab: 'setup' })
      return
    }
  }
}

/** 外链：交给内核 open_external，避免 WebView 内跳走。 */
function openLink(url: string) {
  void call('open_external', { url })
}

/** 提示框语气 → 图标。 */
function noteIcon(tone?: string) {
  if (tone === 'warn') return 'zap' as const
  if (tone === 'tip') return 'check' as const
  return 'info' as const
}
</script>

<template>
  <div class="help-content">
    <template v-for="(b, i) in blocks" :key="i">
      <p v-if="b.kind === 'text'" class="help-p">{{ b.text }}</p>

      <h3 v-else-if="b.kind === 'heading'" class="help-h">{{ b.text }}</h3>

      <ol v-else-if="b.kind === 'steps'" class="help-steps">
        <li v-for="(s, j) in b.items" :key="j">{{ s }}</li>
      </ol>

      <ul v-else-if="b.kind === 'list'" class="help-list">
        <li v-for="(s, j) in b.items" :key="j">{{ s }}</li>
      </ul>

      <div v-else-if="b.kind === 'note'" class="help-note" :class="`help-note-${b.tone ?? 'info'}`">
        <AlxIcon :name="noteIcon(b.tone)" :size="15" class="help-note-icon" />
        <div class="help-note-body">
          <div v-if="b.title" class="help-note-title">{{ b.title }}</div>
          <div class="help-note-text">{{ b.text }}</div>
        </div>
      </div>

      <div v-else-if="b.kind === 'kv'" class="help-kv">
        <div v-for="(item, j) in b.items" :key="j" class="help-kv-row">
          <span class="help-kv-key">{{ item.k }}</span>
          <span class="help-kv-val">{{ item.v }}</span>
        </div>
      </div>

      <div v-else-if="b.kind === 'table'" class="help-table-wrap">
        <table class="help-table">
          <thead>
            <tr>
              <th v-for="(h, j) in b.head" :key="j">{{ h }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, j) in b.rows" :key="j">
              <td v-for="(cell, k) in row" :key="k">{{ cell }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <details v-else-if="b.kind === 'details'" class="help-details" :open="b.open">
        <summary class="help-details-summary">{{ b.summary }}</summary>
        <div class="help-details-body">
          <HelpContent :blocks="b.blocks" />
        </div>
      </details>

      <pre v-else-if="b.kind === 'code'" class="help-code"><code>{{ b.text }}</code></pre>

      <hr v-else-if="b.kind === 'divider'" class="help-divider" />

      <div v-else-if="b.kind === 'action' || b.kind === 'link'" class="help-cta">
        <button
          v-if="b.kind === 'action'"
          type="button"
          class="btn-download btn-ghost help-cta-btn"
          @click="runAction(b.target)"
        >
          <AlxIcon :name="b.icon ?? 'chevron-right'" :size="14" />
          <span>{{ b.label }}</span>
        </button>
        <button
          v-else
          type="button"
          class="btn-download btn-ghost help-cta-btn"
          @click="openLink(b.url)"
        >
          <AlxIcon name="external" :size="14" />
          <span>{{ b.label }}</span>
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.help-content {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.help-p {
  margin: 0;
  font-size: 14px;
  line-height: 1.85;
  color: var(--text-main);
}
.help-h {
  margin: 6px 0 0;
  font-size: 14px;
  font-weight: 700;
  color: var(--text-main);
}
.help-steps,
.help-list {
  margin: 0;
  padding-left: 20px;
  font-size: 14px;
  line-height: 1.85;
  color: var(--text-main);
}
.help-steps li,
.help-list li {
  margin: 0 0 6px;
}
.help-steps li:last-child,
.help-list li:last-child {
  margin-bottom: 0;
}
.help-note {
  display: flex;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--border-light);
  background: var(--hover-bg);
  font-size: 13px;
  line-height: 1.7;
}
.help-note-icon {
  flex: none;
  margin-top: 2px;
  color: var(--text-sub);
}
.help-note-tip .help-note-icon {
  color: #1a7f37;
}
.help-note-warn .help-note-icon {
  color: var(--danger);
}
.help-note-title {
  font-weight: 600;
  color: var(--text-main);
  margin-bottom: 2px;
}
.help-note-text {
  color: var(--text-sub);
}
.help-kv {
  display: flex;
  flex-direction: column;
  gap: 1px;
  border: 1px solid var(--border-light);
  border-radius: 8px;
  overflow: hidden;
}
.help-kv-row {
  display: flex;
  gap: 12px;
  padding: 10px 14px;
  background: var(--bg-color);
  font-size: 13px;
  line-height: 1.6;
}
.help-kv-key {
  flex: none;
  width: 96px;
  color: var(--text-sub);
}
.help-kv-val {
  color: var(--text-main);
}
.help-table-wrap {
  overflow-x: auto;
  border: 1px solid var(--border-light);
  border-radius: 8px;
}
.help-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.help-table th,
.help-table td {
  padding: 9px 14px;
  text-align: left;
  border-bottom: 1px solid var(--border-light);
}
.help-table th {
  font-weight: 600;
  color: var(--text-sub);
  background: var(--hover-bg);
}
.help-table tbody tr:last-child td {
  border-bottom: 0;
}
.help-details {
  border: 1px solid var(--border-light);
  border-radius: 8px;
  padding: 0 14px;
}
.help-details-summary {
  padding: 10px 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-main);
  cursor: pointer;
  list-style: none;
}
.help-details-summary::-webkit-details-marker {
  display: none;
}
.help-details-summary::before {
  content: '›';
  display: inline-block;
  width: 14px;
  color: var(--text-sub);
  transition: transform var(--alx-dur-hover) ease;
}
.help-details[open] > .help-details-summary::before {
  transform: rotate(90deg);
}
.help-details-body {
  padding: 2px 0 14px;
}
.help-code {
  margin: 0;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--hover-bg);
  font-size: 12.5px;
  line-height: 1.6;
  overflow-x: auto;
}
.help-divider {
  width: 100%;
  height: 1px;
  margin: 2px 0;
  border: 0;
  background: var(--border-light);
}
.help-cta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.help-cta-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
}
</style>
