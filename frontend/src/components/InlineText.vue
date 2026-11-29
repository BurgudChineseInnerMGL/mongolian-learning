<script setup lang="ts">
/**
 * 把行内 token 渲染成真实节点。
 * 单独抽出来是因为段落、列表项、表格单元格三处都要用，
 * 而且刻意不提供 v-html 版本 —— 见 utils/markdown.ts 的说明。
 */
import { RouterLink } from 'vue-router'
import { resolveHref, type InlineToken } from '@/utils/markdown'

defineProps<{ tokens: InlineToken[] }>()
</script>

<template>
  <template v-for="(tk, i) in tokens" :key="i">
    <strong v-if="tk.type === 'strong'" class="md-strong">{{ tk.text }}</strong>
    <code v-else-if="tk.type === 'code'" class="md-code">{{ tk.text }}</code>
    <template v-else-if="tk.type === 'link'">
      <a
        v-if="resolveHref(tk.href).external"
        class="md-link"
        :href="resolveHref(tk.href).href"
        target="_blank"
        rel="noreferrer noopener"
        >{{ tk.text }}</a
      >
      <RouterLink v-else class="md-link" :to="resolveHref(tk.href).href">{{ tk.text }}</RouterLink>
    </template>
    <template v-else>{{ tk.text }}</template>
  </template>
</template>

<style scoped>
.md-strong {
  font-weight: 600;
  color: #1f2d3d;
}
.md-code {
  padding: 1px 5px;
  border-radius: 4px;
  background: #f1f4f8;
  font-size: 0.92em;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  word-break: break-word;
}
.md-link {
  color: #2f7d32;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.md-link:hover {
  color: #1b5e20;
}
</style>
