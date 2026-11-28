<script setup lang="ts">
/**
 * 分享弹窗：给出一个 8 位分享码 + 一句「这个码现在谁能用」。
 *
 * 为什么不给链接：`/s/{id}` 里的 id 是自增的，别人顺着编号试就能翻到别人的本子；
 * 码是随机的，猜不出来，也方便念给对方听、写在纸上。
 *
 * 为什么非要提示状态：私有 / 待审 / 被拒的本子别人输码会看到「分享码无效」。
 * 作者不知道的话会以为码坏了、或者以为已经分享出去了 —— 所以按可见性把话说明白。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useShareCode, type ShareableBook } from '@/composables/useShareCode'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const props = defineProps<{
  open: boolean
  book: ShareableBook | null
}>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'toast', kind: 'ok' | 'warn', text: string): void }>()

const bookRef = computed(() => props.book)
const { grouped, url, state, copied, loading, rotating, error, load, rotate, copy } = useShareCode(bookRef)

/** 换码不可逆（旧码立刻失效），所以第一次点击只是进"确认态"，再点才真换 */
const confirmRotate = ref(false)
let confirmTimer: ReturnType<typeof setTimeout> | undefined

watch(
  () => props.open,
  (open) => {
    confirmRotate.value = false
    if (open) void load()
  }
)

onBeforeUnmount(() => clearTimeout(confirmTimer))

async function copyCode() {
  const result = await copy()
  if (result === 'ok') emit('toast', 'ok', '分享码已复制')
  else if (result === 'manual') emit('toast', 'warn', '浏览器不让自动复制，请手动选中')
}

async function doRotate() {
  if (!confirmRotate.value) {
    confirmRotate.value = true
    clearTimeout(confirmTimer)
    confirmTimer = setTimeout(() => (confirmRotate.value = false), 4000)
    return
  }
  clearTimeout(confirmTimer)
  confirmRotate.value = false
  if (await rotate()) emit('toast', 'ok', '已换新码，旧码立刻失效')
  else emit('toast', 'warn', error.value || '换码失败，请稍后重试')
}

/** 预览用 window.open：完整地址不显示在界面上 */
function preview() {
  if (url.value) window.open(url.value, '_blank', 'noopener')
}
</script>

<template>
  <div v-if="open && book" class="sm-mask" @click.self="emit('close')">
    <div class="sm-modal" role="dialog" :aria-label="t('分享单词本')">
      <header class="sm-head">
        <div>
          <h3 class="sm-title"><T>分享单词本</T></h3>
          <p class="sm-sub">「{{ book.name }}」</p>
        </div>
        <button type="button" class="sm-close" :aria-label="t('关闭')" @click="emit('close')">✕</button>
      </header>

      <p class="sm-state" :class="'sm-state--' + state.tone">
        <b>{{ state.title }}</b>
        <span>{{ state.note }}</span>
      </p>

      <!-- 码牌：整块点击即复制 -->
      <div class="sm-code" :class="{ 'is-blank': !grouped }">
        <p class="sm-code__label"><T>分享码</T></p>
        <button type="button" class="sm-code__value" :disabled="!grouped" @click="copyCode">
          {{ grouped || (loading ? '生成中…' : '——') }}
        </button>
        <p class="sm-code__hint">
          <T>对方打开本站，在首页或导航栏点「输入分享码」，填这 8 位就能看</T>
        </p>
      </div>

      <p v-if="error" class="sm-error">{{ error }}</p>

      <div class="sm-actions">
        <button type="button" class="sm-btn sm-btn--primary" :disabled="!grouped" @click="copyCode">
          {{ t(copied ? '已复制 ✓' : '复制分享码') }}
        </button>
        <button type="button" class="sm-btn" :disabled="!grouped" @click="preview"><T>预览分享页 ↗</T></button>
        <span class="sm-spacer"></span>
        <button
          type="button"
          class="sm-btn sm-btn--ghost"
          :class="{ 'is-confirm': confirmRotate }"
          :disabled="loading || rotating || !grouped"
          @click="doRotate"
        >
          {{ rotating ? '换码中…' : confirmRotate ? '旧码会失效，确认换？' : '换一个码' }}
        </button>
      </div>

      <p class="sm-hint">
        <T>码是随机生成的，不含你的账号信息；别人看到的是「公开页标题 / 说明」和你勾选的笔记策略。
        码被转发出去了就换一个 —— 旧码立刻作废。</T>
      </p>
    </div>
  </div>
</template>

<style scoped>
/* 遮罩样式由全局 style.css 的 [class$="-mask"] 规则接管 */
.sm-mask {
  position: fixed;
  inset: 0;
  z-index: 58;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4rem 1.5rem;
}
.sm-modal {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  width: min(34rem, 100%);
  max-height: 100%;
  overflow-y: auto;
  padding: 1.3rem 1.5rem;
  /* 用户自定义的花哨背景会透过弹窗 —— 白底必须够实，否则底部小字看不清 */
  background: rgb(255 255 255 / 0.975);
  border: 2px solid #e8eef5;
  border-radius: 22px;
  box-shadow: 0 24px 60px rgb(24 45 78 / 0.18);
}
.sm-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding-bottom: 0.7rem;
  border-bottom: 1px solid #eef2f7;
}
.sm-title {
  margin: 0 0 0.25rem;
  font-size: 1.15rem;
  letter-spacing: 0.1em;
  color: #24313f;
}
.sm-sub {
  margin: 0;
  font-size: 0.75rem;
  color: #6b7a8c;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sm-close {
  flex: none;
  width: 1.9rem;
  height: 1.9rem;
  border: 1px solid #e5e5e5;
  border-radius: 9px;
  background: #fff;
  color: #8a99a8;
  cursor: pointer;
}
.sm-close:hover {
  color: #b3261e;
  border-color: #f3c9c5;
}
.sm-state {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding: 0.6rem 0.8rem;
  border-radius: 12px;
  font-size: 0.78rem;
  line-height: 1.65;
}
.sm-state b {
  font-size: 0.82rem;
}
.sm-state--ok {
  background: #f0fbe4;
  border: 1px solid #d5efbc;
  color: #3f8f02;
}
.sm-state--warn {
  background: #fff7e6;
  border: 1px solid #f3e0b5;
  color: #8a5a00;
}

/* ── 码牌：整页视觉重心。分组（XXXX-XXXX）+ 等宽 + 大字距，
      就是为了让人一眼抄对、念对 ── */
.sm-code {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.3rem;
  padding: 1rem 0.8rem 0.9rem;
  border: 1px dashed #cfe3d3;
  border-radius: 16px;
  background: linear-gradient(180deg, #fbfff7 0%, #f4fbf0 100%);
}
.sm-code.is-blank {
  border-color: #e3e9f0;
  background: #fafcfd;
}
.sm-code__label {
  margin: 0;
  font-size: 0.68rem;
  letter-spacing: 0.3em;
  text-transform: uppercase;
  color: #8a99a8;
}
.sm-code__value {
  padding: 0.1rem 0.2rem;
  border: 0;
  background: none;
  font-family: ui-monospace, "Consolas", "SF Mono", "Menlo", monospace;
  font-size: clamp(1.7rem, 6.4vw, 2.15rem);
  font-weight: 700;
  letter-spacing: 0.16em;
  line-height: 1.2;
  /* 分组后的连字符会被 letter-spacing 推到右边，用 margin-left 补回来 */
  padding-left: calc(0.16em + 0.2rem);
  color: #2f7d02;
  cursor: pointer;
  transition: color 0.2s ease;
}
.sm-code__value:hover:not(:disabled) {
  color: var(--brand-accent, #58cc02);
}
.sm-code__value:disabled {
  color: #b7c3ce;
  cursor: default;
}
.sm-code.is-blank .sm-code__value {
  letter-spacing: 0.08em;
  font-size: 1.1rem;
  font-weight: 400;
}
.sm-code__hint {
  margin: 0.15rem 0 0;
  text-align: center;
  font-size: 0.72rem;
  line-height: 1.6;
  color: #7b8a98;
}
.sm-error {
  margin: 0;
  padding: 0.45rem 0.7rem;
  border-radius: 9px;
  background: #fff1f0;
  border: 1px solid #f6d3cf;
  color: #b3261e;
  font-size: 0.75rem;
}
.sm-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding-top: 0.7rem;
  border-top: 1px solid #eef2f7;
}
.sm-spacer {
  flex: 1;
}
.sm-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.5rem 0.9rem;
  border: 1px solid #a5ed6e;
  border-radius: 9px;
  background: #fff;
  color: var(--brand-accent, #58cc02);
  font-size: 0.79rem;
  letter-spacing: 0.06em;
  white-space: nowrap;
  text-decoration: none;
  cursor: pointer;
}
.sm-btn:hover:not(:disabled) {
  background: #f0fbe5;
}
.sm-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.sm-btn--primary {
  background: var(--brand-accent, #58cc02);
  border-color: var(--brand-accent, #58cc02);
  color: #fff;
}
.sm-btn--primary:hover:not(:disabled) {
  background: #4bb302;
}
.sm-btn--ghost {
  border-color: #e2e9f0;
  color: #7b8a98;
}
.sm-btn--ghost:hover:not(:disabled) {
  background: #fff6f5;
  border-color: #f3c9c5;
  color: #b3261e;
}
.sm-btn--ghost.is-confirm {
  border-color: #f0b6b0;
  background: #fff1f0;
  color: #b3261e;
}
.sm-hint {
  margin: 0;
  font-size: 0.72rem;
  line-height: 1.7;
  color: #6b7a8c;
}
</style>
