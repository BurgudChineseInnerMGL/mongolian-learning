<script setup lang="ts">
/**
 * 蒙文标题的多列排版：**一个词一列**，列序**左→右**（与 `writing-mode: vertical-lr`
 * 一致 —— 传统蒙文自上而下成列，列从左往右推进；中文竖排那种右→左是另一套，别照搬）。
 *
 * 为什么不用 <MnText> 整串显示：整串会被排成"一列"，三十来个字母的标题就变成
 * 一米多高的竖条，把下面的内容全顶下去。蒙文标题的常规排法是词与词断开、各自
 * 成列，列序和正文同一个方向：左→右。
 *
 * 切词**必须走 mnWords()**，不能用 `split(/[\u202F\s]+/)`：
 * 前者会把格附加成分（`ᠤᠨ / ᠦᠨ / ᠳᠤ / ᠳ᠋ᠦ …`）并进前一个词，后者把它切成独立一列。
 * 后缀的字形（属格带点的 ᠦ᠋、与格带点的 ᠳ᠋）是由"NNBSP + 后缀"这串码位共同选形的，
 * 单独摆进一列就退回独立形 —— 屏幕上看到 `ᠦᠨ` 而不是 `ᠦ᠋ᠨ`。
 * 现在每列拿到的是 `词干 + NNBSP + 后缀` 一整串，整形与整句渲染完全一致。
 */
import { computed } from 'vue'
import MnText from './MnText.vue'
import { mnWords } from '@/utils/mongolian'

const props = defineProps<{ text?: string | null }>()

/** 一个"词"= 词干 + 它的格附加成分；间隔由 CSS gap 给，不靠列首的 NNBSP */
const words = computed(() =>
  mnWords(props.text)
    .map((w) => w.raw)
    .filter(Boolean)
)
</script>

<template>
  <span class="mn-cols">
    <span v-for="(w, i) in words" :key="i" class="mn-cols__w"><MnText :text="w" /></span>
  </span>
</template>

<style scoped>
.mn-cols {
  display: inline-flex;
  /* 行内顺序 = 阅读顺序 = 左→右；写 row-reverse 会把第一个词甩到最右边，
     看上去像"从最后一个词读起"，和全站 vertical-lr 的正文方向相反。 */
  flex-direction: row;
  align-items: flex-start;
  gap: 0.22em;
  vertical-align: top;
}
.mn-cols__w { display: inline-block; }
</style>
