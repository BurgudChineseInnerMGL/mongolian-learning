<script setup lang="ts">
/**
 * 课内代码块（P5）—— 纯文本显示，不做语法高亮。
 *
 * 为什么不做高亮：这是"课里放一段示例"，不是代码编辑器。引一个高亮库要多几百 KB、
 * 还得多维护一套语言别名；而真正要看代码的人，复制到自己的编辑器里更顺手 ——
 * 所以这一块的重心是**复制准确**：文本用 `{{ }}` 插值（Vue 自动转义，
 * 不会把 < 当成标签），空格与缩进原样保留，不做任何蒙文空格归一。
 */
import { computed, ref } from 'vue'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
import type { TbCode } from '@/utils/textbookLocal'

const { t } = useI18nStore()
const props = defineProps<{ block: TbCode }>()

const lines = computed(() => props.block.code.split('\n').length)
const copied = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined

async function copy() {
  const text = props.block.code
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    /* 浏览器不给剪贴板（http 页面、或用户拒绝）时退回手动选择 */
    window.prompt('浏览器不让自动复制，请手动复制这段代码：', text)
    return
  }
  copied.value = true
  clearTimeout(timer)
  timer = setTimeout(() => (copied.value = false), 1600)
}
</script>

<template>
  <figure class="cb">
    <figcaption class="cb__cap">
      <b class="cb__title">{{ block.title || '代码' }}</b>
      <span v-if="block.lang" class="cb__lang">{{ block.lang }}</span>
      <span class="cb__lines">{{ lines }} <T>行</T></span>
      <button type="button" class="cb__copy" @click="copy">{{ copied ? t('已复制') : t('复制') }}</button>
    </figcaption>
    <pre class="cb__pre"><code class="cb__code">{{ block.code }}</code></pre>
  </figure>
</template>

<style scoped>
.cb {
  margin: 0;
  border: 1px solid var(--read-line, #dbe4ee);
  border-radius: 10px;
  overflow: hidden;
  background: var(--read-panel, #fff);
  min-width: 0;
}
.cb__cap {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.35rem 0.6rem;
  border-bottom: 1px solid var(--read-line, #dbe4ee);
  background: color-mix(in srgb, var(--read-line, #dbe4ee) 22%, transparent);
  font-size: 0.7rem;
  color: var(--read-muted, #6b7d8f);
}
.cb__title {
  font-size: 0.76rem;
  font-weight: 500;
  color: var(--read-text, #24313d);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cb__lang {
  border: 1px solid var(--read-line, #dbe4ee);
  border-radius: 999px;
  padding: 0.02rem 0.38rem;
  font-size: 0.64rem;
  text-transform: lowercase;
}
.cb__lines {
  font-size: 0.64rem;
}
.cb__copy {
  margin-left: auto;
  border: 1px solid var(--read-line, #dbe4ee);
  background: var(--read-panel, #fff);
  color: var(--read-text, #24313d);
  border-radius: 6px;
  padding: 0.1rem 0.45rem;
  font-size: 0.68rem;
  cursor: pointer;
}
.cb__copy:hover {
  border-color: var(--read-accent, #3b8a04);
  color: var(--read-accent, #3b8a04);
}
.cb__pre {
  margin: 0;
  padding: 0.6rem 0.75rem;
  overflow-x: auto;
  tab-size: 2;
}
.cb__code {
  font-family: 'JetBrains Mono', 'Cascadia Code', Consolas, 'Courier New', monospace;
  font-size: 0.76rem;
  line-height: 1.65;
  color: var(--read-text, #24313d);
  white-space: pre;
}
</style>
