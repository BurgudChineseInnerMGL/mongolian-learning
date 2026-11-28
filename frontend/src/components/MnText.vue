<script setup lang="ts">
/**
 * 中蒙混排文本渲染器 —— 全站蒙文显示的**唯一**入口。
 *
 * 它只做三件事：
 *   1. 把文本切成"蒙文段 / 非蒙文段"（切分规则全在 utils/mongolian.ts）
 *   2. 蒙文段用 .mn-run 竖排；非蒙文段原样横排
 *   3. 在**词边界**放 <wbr />，让竖排长句能折列
 *
 * 以前的实现有两个破坏整形的做法，已经去掉：
 *   · 在每个 U+202F 后面插 U+200B（零宽空格）——U+200B 会留在 textContent 里，
 *     复制/查词都带上它；更糟的是当 NNBSP 后面紧跟 ZWJ（如 ᠰᠠᠢᠨ‍ᠤᠤ）时，
 *     ZWSP 把 ZWJ 和后缀拆开，后缀会取"词首形"，连写直接断掉。
 *   · 用正则把 ZWJ 分到另一个 .mn-run 里 —— 一个词被拆成两个竖排块，
 *     等于把词切成两截，字形全变成独立形。
 *
 * 现在用 <wbr /> 给断点，但**位置很要紧**：<wbr /> 是真实元素，它把左右文本拆成
 * 两个整形单元（实测：`ᠦᠰᠦᠭ<NNBSP>|<wbr>|ᠦᠨ` 会画成 `ᠦᠨ`，而整串是 `ᠦ᠋ᠨ`）。
 * 所以断点一律放在**词间隔之前**，NNBSP 跟着后一段走 —— 后一段的整形单元就是
 * `NNBSP + 后缀`，与整串逐像素一致（见 .verify/_mscDiff.mjs）。
 * 格附加成分前面干脆不给断点（utils/mongolian.ts 的 isMnSuffix）。
 *
 * 中文保持横排（中文竖排难读），蒙文段竖排。
 * 颜色 / 阴影 / 边距等外观交给外层样式；这里只带"蒙文必须是竖排"这一条，
 * 因为 scoped 样式换到别的组件就失效（之前就漏过：单词卡里的蒙文掉回横排）。
 */
import { computed } from 'vue'
import { mnRuns } from '@/utils/mongolian'

const props = defineProps<{ text?: string | null }>()

const runs = computed(() => mnRuns(props.text))
</script>

<template>
  <template v-for="(run, ri) in runs" :key="ri">
    <span v-if="run.mn" class="mn-run"><template v-for="(part, pi) in run.parts" :key="pi"><wbr v-if="part.brkBefore" />{{ part.text }}</template></span>
    <template v-else>{{ run.parts[0]?.text }}</template>
  </template>
</template>

<style scoped>
/* 竖排这条必须跟着组件走：scoped 样式按 data-v 匹配，
   只有在本组件里渲染的 .mn-run 才带得到。放在这里，
   任何页面/弹窗里用 <MnText> 都自动竖排，不会再掉回横排。 */
.mn-run {
  display: inline-block;
  writing-mode: vertical-lr;
  text-orientation: mixed;
  vertical-align: top;
}
</style>
