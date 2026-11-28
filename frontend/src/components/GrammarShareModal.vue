<script setup lang="ts">
/**
 * 语法册的分享 / 公开弹窗（P4.10）。
 *
 * 为什么和词本的 PublishModal 分开写：
 *   词本那边还带"是否带笔记""分类""公开标题"这些词条特有的附注，
 *   语法册只有可见性三档 + 一个分享码。硬塞进同一个弹窗会多出一堆
 *   对语法册毫无意义的输入框。
 *
 * 可见性点一下就生效（和词本一致）；三档的含义也完全一样：
 *   private  只有自己
 *   unlisted 拿到码的人能看，不进公共资源、不审核
 *   public   提交站主审核，通过后进公共资源、别人能收藏
 */
import { computed, ref, watch } from 'vue'
import { useGrammarStore } from '@/stores/grammar'
import { useShareCode, type ShareableBook } from '@/composables/useShareCode'
import type { BookVisibility } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const store = useGrammarStore()
const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()

const open = computed(() => store.shareOpen)
const book = computed(() => store.shareTarget)
const isSystem = computed(() => Boolean(book.value?.isSystem))

const shareable = computed<ShareableBook | null>(() =>
  book.value
    ? {
        id: book.value.id,
        name: book.value.name,
        kind: 'grammar',
        visibility: book.value.visibility,
        reviewStatus: book.value.reviewStatus,
        shareCode: book.value.shareCode,
      }
    : null
)

const {
  grouped,
  url,
  state,
  copied,
  loading,
  rotating,
  error: shareError,
  load,
  rotate,
  copy,
} = useShareCode(shareable)

const switching = ref<BookVisibility | null>(null)
const confirmRotate = ref(false)
let confirmTimer: ReturnType<typeof setTimeout> | undefined

watch(
  () => [open.value, book.value?.id] as const,
  () => {
    confirmRotate.value = false
    if (open.value) void load()
  },
  { immediate: true }
)

const VIS_OPTIONS: { value: BookVisibility; label: string; note: string }[] = [
  { value: 'private', label: '私有', note: '只有自己' },
  { value: 'unlisted', label: '凭码可见', note: '不进公共资源' },
  { value: 'public', label: '公开', note: '提交站主审核' },
]

async function setVisibility(value: BookVisibility) {
  const b = book.value
  if (!b || switching.value || b.visibility === value) return
  switching.value = value
  const updated = await store.publish(b.id, value)
  switching.value = null
  if (!updated) {
    emit('toast', 'err', store.error || '设置失败')
    return
  }
  emit('toast', 'ok', `已切换为「${VIS_OPTIONS.find((v) => v.value === value)?.label}」`)
}

async function copyCode() {
  const result = await copy()
  if (result === 'ok') emit('toast', 'ok', '分享码已复制')
  else if (result === 'manual') emit('toast', 'warn', '浏览器不让自动复制，请手动选中')
  else emit('toast', 'warn', '还没有分享码')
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
  else emit('toast', 'warn', shareError.value || '换码失败')
}

function preview() {
  if (url.value) window.open(url.value, '_blank', 'noopener')
}
</script>

<template>
  <div v-if="open && book" class="gs-mask" @click.self="store.closeShare()">
    <div class="gs-modal" role="dialog" :aria-label="t('分享语法册')">
      <header class="gs-head">
        <div>
          <h3 class="gs-title"><T>分享 / 公开语法册</T></h3>
          <p class="gs-sub">
            「{{ book.name }}」
            <span v-if="isSystem" class="gs-badge"><T>内置库</T></span>
          </p>
        </div>
        <button type="button" class="gs-close" :aria-label="t('关闭')" @click="store.closeShare()">✕</button>
      </header>

      <div class="gs-body">
        <!-- 内置库本来就是公开的：不给可见性开关，只给码 -->
        <p v-if="isSystem" class="gs-note">
          <T>内置语法库对所有登录用户可见，不需要设置可见性；码可以发给没登录的人。
          想改成自己的版本，去「公共资源」收藏一份副本。</T>
        </p>
        <template v-else>
          <p class="gs-label"><T>谁能看</T></p>
          <div class="gs-vis">
            <button
              v-for="v in VIS_OPTIONS"
              :key="v.value"
              type="button"
              class="gs-vis__btn"
              :class="{ 'is-on': book.visibility === v.value }"
              :disabled="Boolean(switching)"
              @click="setVisibility(v.value)"
            >
              <b>{{ v.label }}</b>
              <i>{{ switching === v.value ? '切换中…' : v.note }}</i>
            </button>
          </div>
          <p v-if="book.reviewStatus === 'rejected' && book.reviewNote" class="gs-reject">
            审核未通过：{{ book.reviewNote }}
          </p>
        </template>

        <p class="gs-state" :class="'gs-state--' + state.tone">
          <b>{{ state.title }}</b>
          <span>{{ state.note }}</span>
        </p>

        <div class="gs-code" :class="{ 'is-blank': !grouped }">
          <p class="gs-code__label"><T>分享码</T></p>
          <button type="button" class="gs-code__value" :disabled="!grouped" @click="copyCode">
            {{ grouped || (loading ? '生成中…' : '——') }}
          </button>
          <p class="gs-code__hint"><T>对方在首页或导航栏点「输入分享码」，填这 8 位就能看</T></p>
          <p v-if="copied" class="gs-code__ok"><T>已复制</T></p>
        </div>

        <p v-if="shareError" class="gs-error">{{ shareError }}</p>
      </div>

      <footer class="gs-foot">
        <button type="button" class="gs-btn" :disabled="!url" @click="preview"><T>预览</T></button>
        <button type="button" class="gs-btn" :disabled="rotating || !grouped" @click="doRotate">
          {{ confirmRotate ? '确认换码？旧码会失效' : '换一个新码' }}
        </button>
        <button type="button" class="gs-btn gs-btn--primary" :disabled="!grouped" @click="copyCode">
          <T>复制分享码</T>
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.gs-mask {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1.5rem;
  background: rgb(16 24 32 / 0.42);
  -webkit-backdrop-filter: blur(3px);
  backdrop-filter: blur(3px);
}
.gs-modal {
  width: min(30rem, 100%);
  max-height: 88vh;
  overflow-y: auto;
  border: 1px solid var(--brand-accent-lift, #a5ed6e);
  border-radius: 16px;
  background: #fff;
  box-shadow: 0 22px 60px rgb(20 40 60 / 0.24);
}
.gs-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.9rem 1.1rem 0.7rem;
  border-bottom: 1px dashed #e2ecdb;
}
.gs-title {
  margin: 0;
  font-size: 0.98rem;
  letter-spacing: 0.06em;
  color: #24313f;
}
.gs-sub {
  margin: 0.2rem 0 0;
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.74rem;
  color: #7f8f9f;
}
.gs-badge {
  padding: 0.02rem 0.4rem;
  border-radius: 999px;
  background: #f1f6fb;
  border: 1px solid #e2e9f0;
  font-size: 0.62rem;
  color: #6b7a8c;
}
.gs-close {
  flex: none;
  width: 1.6rem;
  height: 1.6rem;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #8a99a8;
  cursor: pointer;
}
.gs-close:hover {
  background: #f1f6fb;
}
.gs-body {
  padding: 0.9rem 1.1rem;
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}
.gs-label {
  margin: 0;
  font-size: 0.68rem;
  letter-spacing: 0.16em;
  color: #a8b6c4;
}
.gs-vis {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 0.35rem;
}
.gs-vis__btn {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.45rem 0.5rem;
  border: 1px solid #e2e9f0;
  border-radius: 10px;
  background: #fff;
  text-align: left;
  cursor: pointer;
}
.gs-vis__btn b {
  font-size: 0.78rem;
  color: #33465c;
}
.gs-vis__btn i {
  font-style: normal;
  font-size: 0.64rem;
  color: #a8b6c4;
}
.gs-vis__btn.is-on {
  border-color: var(--brand-accent-lift, #a5ed6e);
  background: var(--brand-accent-soft, #f0fbe4);
  box-shadow: inset 0 -2px 0 var(--brand-accent, #58cc02);
}
.gs-vis__btn.is-on b {
  color: var(--brand-accent-ink, #3f8f02);
}
.gs-vis__btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.gs-state {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding: 0.5rem 0.65rem;
  border-radius: 9px;
  font-size: 0.74rem;
  line-height: 1.65;
}
.gs-state--ok {
  background: #f2fbe9;
  border: 1px solid #d9f2c3;
  color: #3f6b1e;
}
.gs-state--warn {
  background: #fffaf0;
  border: 1px solid #f6e8c8;
  color: #8a5a00;
}
.gs-state b {
  font-size: 0.78rem;
}
.gs-note {
  margin: 0;
  font-size: 0.74rem;
  line-height: 1.7;
  color: #7f8f9f;
}
.gs-reject {
  margin: 0;
  padding: 0.4rem 0.6rem;
  border-radius: 8px;
  background: #fff1f0;
  color: #b3261e;
  font-size: 0.74rem;
}
.gs-code {
  padding: 0.7rem 0.8rem;
  border: 1px dashed var(--brand-accent-lift, #a5ed6e);
  border-radius: 12px;
  background: #fbfef8;
  text-align: center;
}
.gs-code__label {
  margin: 0;
  font-size: 0.64rem;
  letter-spacing: 0.2em;
  color: #a8b6c4;
}
.gs-code__value {
  margin: 0.25rem 0;
  border: none;
  background: transparent;
  font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
  font-size: 1.5rem;
  letter-spacing: 0.14em;
  color: var(--brand-accent-ink, #3f8f02);
  cursor: pointer;
}
.gs-code__hint {
  margin: 0;
  font-size: 0.68rem;
  line-height: 1.6;
  color: #8a99a8;
}
.gs-code__ok {
  margin: 0.25rem 0 0;
  font-size: 0.68rem;
  color: var(--brand-accent-ink, #3f8f02);
}
.gs-error {
  margin: 0;
  font-size: 0.74rem;
  color: #b3261e;
}
.gs-foot {
  display: flex;
  justify-content: flex-end;
  gap: 0.4rem;
  padding: 0.7rem 1.1rem 0.9rem;
  border-top: 1px solid #f1f5f8;
}
.gs-btn {
  padding: 0.4rem 0.8rem;
  border: 1px solid #e2e9f0;
  border-radius: 9px;
  background: #fff;
  color: #4b5b6b;
  font-size: 0.76rem;
  cursor: pointer;
}
.gs-btn--primary {
  border-color: var(--brand-accent, #58cc02);
  background: var(--brand-accent, #58cc02);
  color: #fff;
}
.gs-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
