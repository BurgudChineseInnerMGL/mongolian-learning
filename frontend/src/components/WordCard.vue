<script setup lang="ts">
/**
 * 今日单词卡：一张可以翻面的速览卡。
 *
 * 正面 = 蒙文词（竖排），背面 = 释义 / 笔记 / 例句（横排）。
 * 点卡片任意位置翻面，底部按钮前后翻 —— 都不提交复习结果，纯粹是「先看一眼」。
 *
 * 翻面用 rotateY + backface-visibility 做，两张面叠在同一个位置：
 * 如果做成「点一下切换 v-if」，就没有翻转过程，看着像换了一屏而不是翻牌。
 */
import MnText from '@/components/MnText.vue'
import { noteBlocks } from '@/utils/noteBlocks'
import type { WordbookEntry } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const props = defineProps<{
  card: WordbookEntry
  flipped: boolean
  index: number
  total: number
}>()

const emit = defineEmits<{
  flip: []
  prev: []
  next: []
}>()
</script>

<template>
  <div class="wcard">
    <div
      class="wcard__stage"
      :class="{ 'is-flipped': props.flipped }"
      role="button"
      tabindex="0"
      :aria-label="props.flipped ? '翻回正面' : '翻面看释义'"
      @click="emit('flip')"
      @keyup.enter="emit('flip')"
      @keyup.space.prevent="emit('flip')"
    >
      <!-- 正面：只给词，先自己想一下 -->
      <div class="wcard__face wcard__face--front">
        <div class="wcard__word"><MnText :text="props.card.text" /></div>
        <span v-if="props.card.phonetic" class="wcard__phon">/{{ props.card.phonetic }}/</span>
        <span v-if="props.card.wordbookName" class="wcard__src">{{ props.card.wordbookName }}</span>
        <span class="wcard__tip"><T>点击翻面看释义</T></span>
      </div>

      <!-- 背面：答案 + 例句笔记 -->
      <div class="wcard__face wcard__face--back">
        <p class="wcard__meaning"><MnText :text="props.card.meaning || '（没有释义）' " /></p>

        <div v-if="props.card.note" class="wcard__blocks">
          <p
            v-for="(block, bi) in noteBlocks(props.card.note)"
            :key="bi"
            :class="block.vertical ? 'wcard__mn' : 'wcard__ht'"
          ><MnText :text="block.text" /></p>
        </div>

        <div v-if="props.card.forms?.length" class="wcard__detail">
          <span class="wcard__label"><T>变形</T></span>
          <p v-for="(f, i) in props.card.forms" :key="'f' + i" class="wcard__line">
            <span class="wcard__tag">{{ f.label }}</span>
            <MnText :text="f.form" />
            <span v-if="f.note" class="wcard__zh">{{ f.note }}</span>
          </p>
        </div>

        <div v-if="props.card.examples?.length" class="wcard__detail">
          <span class="wcard__label"><T>例句</T></span>
          <p v-for="(ex, i) in props.card.examples" :key="'e' + i" class="wcard__line">
            <MnText :text="ex.mn" />
            <span class="wcard__zh">{{ ex.zh }}</span>
          </p>
        </div>

        <div v-if="props.card.phrases?.length" class="wcard__detail">
          <span class="wcard__label"><T>词组</T></span>
          <p v-for="(p, i) in props.card.phrases" :key="'p' + i" class="wcard__line">
            <MnText :text="p.text" />
            <span class="wcard__zh">{{ p.zh }}</span>
          </p>
        </div>

        <p v-if="props.card.tags?.length" class="wcard__tags">
          <span v-for="t in props.card.tags" :key="t" class="wcard__tagchip">#{{ t }}</span>
        </p>
      </div>
    </div>

    <div class="wcard__nav">
      <button type="button" class="wcard__btn" :title="t('上一张')" :disabled="props.index <= 0" @click="emit('prev')">←</button>
      <span class="wcard__pos">{{ props.index + 1 }} / {{ props.total }}</span>
      <button
        type="button"
        class="wcard__btn"
        :title="t('下一张')"
        :disabled="props.index >= props.total - 1"
        @click="emit('next')"
      >→</button>
      <button type="button" class="wcard__btn wcard__btn--primary" @click="emit('flip')">
        {{ t(props.flipped ? '看正面' : '翻面') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.wcard {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

/* 两张面叠在一起，靠 rotateY 翻 */
.wcard__stage {
  position: relative;
  height: 13rem;
  perspective: 1200px;
  cursor: pointer;
}
.wcard__stage:focus-visible {
  outline: 2px solid #58cc02;
  outline-offset: 2px;
}
.wcard__face {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  padding: 0.9rem 1.1rem;
  overflow-y: auto;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
  transition: transform 0.45s ease;
  border: 1px solid #e5e5e5;
  border-radius: 0.5rem;
}
.wcard__face--front {
  background: #fff;
}
.wcard__face--back {
  align-items: flex-start;
  justify-content: flex-start;
  background: #f4fbe9;
  border-color: rgb(88 204 2 / 0.35);
  transform: rotateY(180deg);
}
.wcard__stage.is-flipped .wcard__face--front {
  transform: rotateY(-180deg);
}
.wcard__stage.is-flipped .wcard__face--back {
  transform: rotateY(0deg);
}

/* 正面：蒙文竖排，给足高度，词长了自己滚 */
.wcard__word {
  /* MnText 会输出多个 span（蒙文段竖排、中文段横排），用 flex 居中；
     加 wrap 是防长词撑破 —— 只 align-items 不 wrap 的话超长词会溢出容器 */
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  flex: 1;
  min-height: 0;
  font-size: 1.5rem;
  line-height: 1.6;
}
.wcard__phon {
  font-size: 0.8rem;
  color: #8a8a8a;
}
.wcard__src {
  font-size: 0.72rem;
  color: #afafaf;
}
.wcard__tip {
  font-size: 0.7rem;
  color: #c0c0c0;
}

/* 背面：答案一律横排，中文竖排难读 */
.wcard__meaning {
  margin: 0;
  font-size: 1.05rem;
  color: #3f8f00;
}
.wcard__meaning,
.wcard__ht,
.wcard__zh,
.wcard__detail {
  writing-mode: horizontal-tb;
}
.wcard__blocks {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  width: 100%;
}
.wcard__mn {
  margin: 0;
  font-size: 0.85rem;
  color: #4a5a68;
}
.wcard__ht {
  margin: 0;
  font-size: 0.85rem;
  color: #6b6355;
}
.wcard__detail {
  width: 100%;
  padding-top: 0.35rem;
  border-top: 1px dashed rgb(88 204 2 / 0.25);
}
.wcard__label {
  display: block;
  font-size: 0.68rem;
  letter-spacing: 0.16em;
  color: #8a8a8a;
}
.wcard__line {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0 0.45rem;
  margin: 0.2rem 0;
  font-size: 0.85rem;
  color: #4a5a68;
}
.wcard__tag {
  padding: 0 0.3rem;
  font-size: 0.7rem;
  color: #8a8a8a;
  border: 1px solid #e5e5e5;
  border-radius: 999px;
}
.wcard__zh {
  color: #9a9a9a;
}
.wcard__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  margin: 0;
}
.wcard__tagchip {
  padding: 0.05rem 0.4rem;
  font-size: 0.7rem;
  color: #58cc02;
  background: rgb(88 204 2 / 0.12);
  border-radius: 999px;
}

.wcard__nav {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
/* 自己定义一套按钮：MainView 的 .mini-btn 是 scoped 的，不会作用到子组件内部 */
.wcard__btn {
  padding: 0.3rem 0.6rem;
  font-size: 0.68rem;
  letter-spacing: 0.1em;
  color: #58cc02;
  background: #fff;
  border: 1px solid #a5ed6e;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color 0.2s ease;
}
.wcard__btn:hover:not(:disabled) {
  background: #f0fbe5;
}
.wcard__btn--primary {
  background: #58cc02;
  border-color: #58cc02;
  color: #fff;
}
.wcard__btn--primary:hover:not(:disabled) {
  background: #4eb300;
}
.wcard__btn:disabled {
  color: #cfcfcf;
  border-color: #e5e5e5;
  cursor: default;
}
.wcard__pos {
  font-size: 0.8rem;
  color: #8a8a8a;
  font-variant-numeric: tabular-nums;
}

@media (prefers-reduced-motion: reduce) {
  .wcard__face {
    transition: none;
  }
}
</style>
