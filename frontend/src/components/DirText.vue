<script setup lang="ts">
/**
 * 按内联标记排版的正文（P4.20）。
 *
 *   @//heng/#: 横排   @//shu/# 竖排
 *
 * 两种段落的处理不一样，是有意的：
 *   · 竖排段：交给 MnText（它把蒙文按 .mn-run 竖排，并在词边界留 <wbr>），
 *     外层再套一个 vertical-lr 容器 —— 纯中文写在竖排段里也真的竖着走。
 *   · 横排段：**保持横排**，哪怕里面有蒙文。因为标记就是用户的明确指令，
 *     不能因为"检测到蒙文"就偷偷竖起来（那会让标记看起来没生效）。
 *     代价是横排的蒙文连写会断，所以编辑器里提示过"蒙文建议竖排"。
 */
import { computed } from 'vue'
import MnText from './MnText.vue'
import { splitDirMarkup } from '@/utils/dirMarkup'

const props = withDefaults(
  defineProps<{
    text?: string | null
    /** 块级默认方向（没有标记时用它） */
    dir?: 'h' | 'v'
    /** 竖排段的最大高度（超出就折列） */
    maxHeight?: string
  }>(),
  { text: '', dir: 'h', maxHeight: '18em' }
)

const segments = computed(() => splitDirMarkup(props.text, props.dir))
</script>

<template>
  <div class="dt">
    <template v-for="(seg, i) in segments" :key="i">
      <span v-if="seg.dir === 'v'" class="dt__v" :style="{ maxHeight }"><MnText :text="seg.text" /></span>
      <span v-else class="dt__h">{{ seg.text }}</span>
    </template>
  </div>
</template>

<style scoped>
.dt {
  font-size: 1rem;
  line-height: 1.9;
  color: inherit;
  white-space: pre-wrap;
  word-break: break-word;
}
/* 竖排段：从上到下、列从左到右（传统蒙文方向），和全站 .mn-run 一致 */
.dt__v {
  display: inline-block;
  vertical-align: top;
  margin: 0 0.55em;
  padding: 0.2em 0.1em;
  writing-mode: vertical-lr;
  text-orientation: mixed;
  letter-spacing: normal;
  border-left: 1px dashed rgb(88 204 2 / 0.25);
  border-right: 1px dashed rgb(88 204 2 / 0.25);
}
/* 横排段：显式 horizontal-tb —— 父级如果在竖排上下文里也不会被带歪 */
.dt__h {
  writing-mode: horizontal-tb;
  font-family: var(--font-ui, inherit);
}
</style>
