<script setup lang="ts">
/**
 * 界面语言切换：中 / EN / MN。
 *
 * 为什么用两个字母的短标签而不是各自的文字：
 *   蒙文那一格要是写 ᠮᠣᠩᠭᠣᠯ，它必须竖排（传统蒙文横排连写会断），
 *   一个竖排词块会把整条顶栏/导航撑高好几倍。语言切换器是"控件"不是"内容"，
 *   用 ISO 短码 中 / EN / MN 最稳；完整名称放在 title 里（悬停可见）。
 */
import { useRoute, useRouter } from 'vue-router'
import { LOCALES, useI18nStore, type Locale } from '@/stores/i18n'

const route = useRoute()
const router = useRouter()

withDefaults(defineProps<{ size?: 'sm' | 'md' }>(), { size: 'sm' })

const i18n = useI18nStore()

function pick(id: Locale) {
  i18n.setLocale(id)
  /* 同一个页面、同一套功能，语言只决定皮肤（蒙文 = 模板那套竖排外观）。
     /mn 是「打开就是蒙文」的入口别名，切回中文/英文时把地址还原成 /main。 */
  if (route.name === 'mn' && id !== 'mn') void router.replace('/main')
}
</script>

<template>
  <div class="langsw" :class="`langsw--${size}`" role="group" aria-label="Language">
    <button
      v-for="l in LOCALES"
      :key="l.id"
      type="button"
      class="langsw__btn"
      :class="{ 'is-on': i18n.locale === l.id }"
      :title="l.title"
      :aria-pressed="i18n.locale === l.id"
      :lang="l.htmlLang"
      @click="pick(l.id)"
    >
      {{ l.code }}
    </button>
  </div>
</template>

<style scoped>
.langsw {
  display: inline-flex;
  align-items: stretch;
  gap: 1px;
  padding: 2px;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.55);
  border: 1px solid rgb(120 150 180 / 0.28);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.8);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.langsw__btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: #5a6b7d;
  font: inherit;
  font-size: 0.66rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  line-height: 1;
  padding: 0.34rem 0.42rem;
  border-radius: 999px;
  cursor: pointer;
  min-width: 1.7rem;
  transition: background 0.16s ease, color 0.16s ease;
}

.langsw__btn:hover {
  color: #1f3347;
  background: rgb(255 255 255 / 0.75);
}

.langsw__btn.is-on {
  color: #0b2b45;
  background: linear-gradient(180deg, #ffffff, #e8f3fb);
  box-shadow:
    0 1px 3px rgb(24 45 78 / 0.2),
    inset 0 0 0 1px rgb(90 160 210 / 0.45);
}

.langsw--md .langsw__btn {
  font-size: 0.74rem;
  padding: 0.42rem 0.55rem;
}
</style>
