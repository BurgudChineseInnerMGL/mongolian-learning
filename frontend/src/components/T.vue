<script setup lang="ts">
/**
 * 界面文案渲染器 —— 模板里写中文，按当前语言显示译文。
 *
 *   <T>保存</T>                    → 中文「保存」/ 英文「Save」/ 蒙文「ᠬᠠᠳᠠᠭᠠᠯᠠᠬᠤ」
 *   <T k="保存" />                  → 同上（内容里带插值/换行时用这个写法）
 *   <T :v="{ n: 3 }">共 {n} 本</T>   → 占位替换
 *   <T flat>保存</T>                → 强制横排（蒙文也横着，只给极窄的角标用）
 *
 * 为什么蒙文走 <MnText>：传统蒙古文是从上到下成列、列从左到右的竖排文字，
 * 直接把字符串塞进横排的按钮里，字形会按"横排上下文"整形，连写关系全错。
 * 这里统一交给 MnText（全站蒙文显示的唯一入口），它只把蒙文段竖排、
 * 非蒙文段保持横排 —— 所以英文/中文译文不会被误竖。
 */
import { computed, useSlots } from 'vue'
import MnText from './MnText.vue'
import { useI18nStore } from '@/stores/i18n'

const props = withDefaults(
  defineProps<{
    /** 原文（不写就从默认插槽的纯文本取） */
    k?: string
    /** 占位变量：{n} / {name} … */
    v?: Record<string, string | number>
    /** 强制横排：只给角标、代码、极窄控件用 */
    flat?: boolean
  }>(),
  { k: undefined, v: undefined, flat: false }
)

const slots = useSlots()
const i18n = useI18nStore()

/** 从默认插槽里取纯文本当 key（编译器会把静态文字编成一个文本 vnode） */
const slotText = computed(() => {
  const nodes = slots.default?.() ?? []
  return nodes
    .map((node) => {
      const children = (node as { children?: unknown }).children
      if (typeof children === 'string') return children
      if (Array.isArray(children)) return children.map((c) => (typeof c === 'string' ? c : '')).join('')
      return ''
    })
    .join('')
    // 模板里的换行/缩进不是文案的一部分：折成单个空格，
    // 这样「多行的一段说明」在表里也是一条可读的句子（且和 HTML 的空白折叠一致）
    .replace(/\s+/g, ' ')
    .trim()
})

const source = computed(() => (props.k ?? slotText.value).trim())
const text = computed(() => i18n.t(source.value, props.v))
const vertical = computed(() => !props.flat && i18n.locale === 'mn')
</script>

<template>
  <!-- 蒙文：交给 MnText 竖排（中文/英文译文在 mn 语言下也会原样横排，
       因为 MnText 只对蒙文码位切竖排块） -->
  <MnText v-if="vertical" :text="text" />
  <template v-else>{{ text }}</template>
</template>
