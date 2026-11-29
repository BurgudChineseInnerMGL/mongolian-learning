<script setup lang="ts">
/**
 * 渲染一份法律文档（docs/legal/*.md）。
 *
 * 结构与样式都刻意做得很"文档"：纸白底、深灰字、行距松、最大宽度 46em。
 * 这类页面用户只在需要时看一次， readability 比视觉冲击重要。
 */
import { computed } from 'vue'
import { parseMarkdown } from '@/utils/markdown'
import InlineText from '@/components/InlineText.vue'

const props = defineProps<{ source: string }>()
const blocks = computed(() => parseMarkdown(props.source))
</script>

<template>
  <article class="md-doc">
    <template v-for="(b, i) in blocks" :key="i">
      <h1 v-if="b.type === 'h1'" class="md-h1">
        <InlineText :tokens="b.tokens" />
      </h1>
      <h2 v-else-if="b.type === 'h2'" class="md-h2">
        <InlineText :tokens="b.tokens" />
      </h2>
      <h3 v-else-if="b.type === 'h3'" class="md-h3">
        <InlineText :tokens="b.tokens" />
      </h3>
      <p v-else-if="b.type === 'p'" class="md-p">
        <InlineText :tokens="b.tokens" />
      </p>
      <ul v-else-if="b.type === 'ul'" class="md-ul">
        <li v-for="(item, j) in b.items" :key="j">
          <InlineText :tokens="item" />
        </li>
      </ul>
      <ol v-else-if="b.type === 'ol'" class="md-ol">
        <li v-for="(item, j) in b.items" :key="j">
          <InlineText :tokens="item" />
        </li>
      </ol>
      <div v-else-if="b.type === 'table'" class="md-table-wrap">
        <table class="md-table">
          <thead>
            <tr>
              <th v-for="(cell, j) in b.head" :key="j"><InlineText :tokens="cell" /></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, rj) in b.rows" :key="rj">
              <td v-for="(cell, cj) in row" :key="cj"><InlineText :tokens="cell" /></td>
            </tr>
          </tbody>
        </table>
      </div>
      <hr v-else-if="b.type === 'hr'" class="md-hr" />
    </template>
  </article>
</template>

<style scoped>
.md-doc {
  max-width: 46em;
  margin: 0 auto;
  font-size: 15px;
  line-height: 1.85;
  color: #3c3c3c;
  word-break: break-word;
}

.md-h1 {
  margin: 0 0 1.2em;
  font-size: 1.6em;
  font-weight: 700;
  color: #1f2d3d;
  letter-spacing: 0.02em;
}

.md-h2 {
  margin: 2em 0 0.8em;
  padding-bottom: 0.35em;
  border-bottom: 1px solid #eceff3;
  font-size: 1.2em;
  font-weight: 600;
  color: #1f2d3d;
}

.md-h3 {
  margin: 1.6em 0 0.6em;
  font-size: 1.05em;
  font-weight: 600;
  color: #1f2d3d;
}

.md-p {
  margin: 0 0 1em;
}

.md-ul,
.md-ol {
  margin: 0 0 1.1em;
  padding-left: 1.5em;
}
.md-ul li,
.md-ol li {
  margin: 0.35em 0;
}
.md-ul {
  list-style: disc;
}
.md-ol {
  list-style: decimal;
}

.md-table-wrap {
  margin: 0 0 1.4em;
  overflow-x: auto;
}
.md-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
  line-height: 1.7;
}
.md-table th,
.md-table td {
  padding: 8px 12px;
  border: 1px solid #e7ebf0;
  text-align: left;
  vertical-align: top;
}
.md-table th {
  background: #f7f9fb;
  font-weight: 600;
  color: #1f2d3d;
  white-space: nowrap;
}

.md-hr {
  margin: 2em 0;
  border: 0;
  border-top: 1px solid #eceff3;
}

@media (max-width: 640px) {
  .md-doc {
    font-size: 14px;
    line-height: 1.8;
  }
  .md-table th,
  .md-table td {
    padding: 6px 8px;
  }
}
</style>
