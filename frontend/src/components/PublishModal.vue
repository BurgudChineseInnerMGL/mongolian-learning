<script setup lang="ts">
/**
 * 「公开设置」弹窗（作者侧，P1）。
 *
 * 三档可见性：
 *   🔒 私有     只有自己
 *   🔗 链接可见  拿到链接的人能看，不进公共列表、不需要审核
 *   🌐 公开     提交站主审核，通过后才进「公共资源」给别人收藏
 *
 * 交互取舍：可见性按钮**点了就生效**（不用先选再保存），
 * 标题/说明/是否带笔记属于"附注信息"，改完点「保存」——
 * 这样"提交审核"这个动作不会被一堆还没保存的输入框拖住。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useWordbooksStore } from '@/stores/wordbooks'
import { BOOK_CATEGORIES } from '@/data/bookCategories'
import { useShareCode, type ShareableBook } from '@/composables/useShareCode'
import type { BookCategory, BookVisibility } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const books = useWordbooksStore()
const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()

const draft = ref({ publicTitle: '', publicDescription: '', includeNotes: true, category: '' as BookCategory | '' })
const saving = ref(false)
const busyVis = ref<BookVisibility | null>(null)

const book = computed(() => books.publishTarget)
const open = computed(() => books.publishOpen)

/* 分享码：这个弹窗里也放一份，作者改完可见性就地能复制码 */
const shareable = computed<ShareableBook | null>(() =>
  book.value
    ? {
        id: book.value.id,
        name: book.value.name,
        visibility: book.value.visibility,
        reviewStatus: book.value.reviewStatus,
        shareCode: book.value.shareCode,
      }
    : null
)
const {
  grouped: shareCode,
  url: shareUrl,
  state: shareState,
  copied: shareCopied,
  loading: shareLoading,
  load: loadShare,
  copy: copyShare,
} = useShareCode(shareable)

async function copyShareCode() {
  const result = await copyShare()
  if (result === 'ok') emit('toast', 'ok', '分享码已复制')
  else if (result === 'manual') emit('toast', 'warn', '浏览器不让自动复制，请手动选中')
}

/** 完整地址不展示，预览直接开新窗口 */
function previewShare() {
  if (shareUrl.value) window.open(shareUrl.value, '_blank', 'noopener')
}

watch(
  () => [books.publishOpen, book.value?.id] as const,
  () => {
    const b = book.value
    if (!b) return
    draft.value = {
      publicTitle: b.publicTitle || '',
      publicDescription: b.publicDescription || '',
      includeNotes: b.includeNotes,
      category: b.category || '',
    }
    if (books.publishOpen) void loadShare()
  },
  { immediate: true }
)

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && open.value) books.closePublish()
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

const stateText = computed(() => {
  const b = book.value
  if (!b) return ''
  if (b.visibility === 'hidden') return '已被站主下架'
  if (b.visibility === 'private') return '私有：只有你自己能看到'
  if (b.visibility === 'unlisted') return '链接可见：不进公共列表、不需要审核'
  if (b.reviewStatus === 'pending') return '已提交，等待站主审核'
  if (b.reviewStatus === 'approved') return '已公开：出现在「公共资源」里，可以被别人收藏'
  if (b.reviewStatus === 'rejected') return '审核未通过，改完可以重新提交'
  return '公开：提交后等站主审核'
})

async function setVisibility(visibility: BookVisibility) {
  const b = book.value
  if (!b || busyVis.value) return
  busyVis.value = visibility
  try {
    const updated = await books.publish(b.id, { visibility, includeNotes: draft.value.includeNotes })
    if (!updated) {
      emit('toast', 'err', books.error || '设置失败')
      return
    }
    const label =
      visibility === 'public' ? '已提交审核' : visibility === 'unlisted' ? '已设为链接可见' : '已撤回公开'
    emit('toast', 'ok', label)
  } finally {
    busyVis.value = null
  }
}

async function saveMeta() {
  const b = book.value
  if (!b || saving.value) return
  saving.value = true
  try {
    const updated = await books.updatePublishMeta(b.id, {
      publicTitle: draft.value.publicTitle.trim(),
      publicDescription: draft.value.publicDescription.trim(),
      includeNotes: draft.value.includeNotes,
      category: draft.value.category,
    })
    emit('toast', updated ? 'ok' : 'err', updated ? '已保存' : books.error || '保存失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div v-if="open && book" class="pm-mask" @click.self="books.closePublish()">
    <div class="pm-modal" role="dialog" :aria-label="t('公开设置')">
      <header class="pm-head">
        <div>
          <h3 class="pm-title"><T>公开设置</T></h3>
          <p class="pm-desc">「{{ book.name }}」 · {{ book.entryCount }} 词</p>
        </div>
        <button type="button" class="pm-btn pm-btn--close" :aria-label="t('关闭')" @click="books.closePublish()">✕</button>
      </header>

      <!-- 当前状态 -->
      <p class="pm-state" :class="`pm-state--${book.visibility === 'hidden' ? 'hidden' : book.reviewStatus}`">
        {{ stateText }}
      </p>
      <p v-if="book.reviewStatus === 'rejected' && book.reviewNote" class="pm-reject">
        站主说：{{ book.reviewNote }}
      </p>

      <!-- 可见性 -->
      <p class="pm-label"><T>谁能看</T></p>
      <div class="pm-vis">
        <button
          type="button"
          class="pm-vis__btn"
          :class="{ 'is-on': book.visibility === 'private' }"
          :disabled="busyVis !== null"
          @click="setVisibility('private')"
        >
          <b><T>🔒 私有</T></b>
          <span><T>只有你自己能看到（默认）</T></span>
        </button>
        <button
          type="button"
          class="pm-vis__btn"
          :class="{ 'is-on': book.visibility === 'unlisted' }"
          :disabled="busyVis !== null"
          @click="setVisibility('unlisted')"
        >
          <b><T>🔗 链接可见</T></b>
          <span><T>不进公共列表、不被搜索，不需要审核 —— 拿到链接的人就能看</T></span>
        </button>
        <button
          type="button"
          class="pm-vis__btn"
          :class="{ 'is-on': book.visibility === 'public' }"
          :disabled="busyVis !== null"
          @click="setVisibility('public')"
        >
          <b><T>🌐 公开</T></b>
          <span><T>提交站主审核，通过后进「公共资源」，别人可以收藏</T></span>
        </button>
      </div>

      <!-- 公开页信息 -->
      <p class="pm-label"><T>公开页信息（可选）</T></p>
      <div class="pm-row">
        <span class="pm-key"><T>标题</T></span>
        <input v-model="draft.publicTitle" class="pm-input" maxlength="60" :placeholder="book.name" />
      </div>
      <div class="pm-row">
        <span class="pm-key"><T>说明</T></span>
        <input
          v-model="draft.publicDescription"
          class="pm-input"
          maxlength="200"
          :placeholder="book.description || '给别人的一句话说明'"
        />
      </div>
      <div class="pm-row">
        <span class="pm-key"><T>分类</T></span>
        <select v-model="draft.category" class="pm-input pm-select">
          <option value="">未分类</option>
          <option v-for="c in BOOK_CATEGORIES" :key="c.key" :value="c.key">{{ c.label }}</option>
        </select>
      </div>
      <p class="pm-hint">
        <T>分类决定这个本子在「公共资源」左栏归到哪一格；只有公开/链接可见的本子才会出现在那儿。</T>
      </p>
      <label class="pm-check">
        <input v-model="draft.includeNotes" type="checkbox" />
        <T>公开/被收藏时带上笔记</T>
      </label>
      <p class="pm-hint"><T>笔记里可能写了私人注解（复习口诀、跟谁的对话之类），不想外露就取消勾选。</T></p>

      <!-- 分享码：不跳转，就地复制 -->
      <p class="pm-label"><T>分享码</T></p>
      <p class="pm-share" :class="'pm-share--' + shareState.tone">
        <b>{{ shareState.title }}</b>
        <span>{{ shareState.note }}</span>
      </p>
      <div class="pm-row">
        <span class="pm-code">{{ shareCode || (shareLoading ? '生成中…' : '——') }}</span>
        <button type="button" class="pm-btn" :disabled="!shareCode" @click="copyShareCode">
          {{ t(shareCopied ? '已复制 ✓' : '复制') }}
        </button>
        <button type="button" class="pm-btn pm-btn--link" :disabled="!shareCode" @click="previewShare"><T>预览 ↗</T></button>
      </div>
      <p class="pm-hint"><T>对方打开本站，在首页或导航栏点「输入分享码」，填这 8 位就能看，不用登录。</T></p>

      <div class="pm-actions">
        <button type="button" class="pm-btn" :disabled="saving" @click="books.closePublish()"><T>关闭</T></button>
        <button type="button" class="pm-btn pm-btn--primary" :disabled="saving" @click="saveMeta">
          {{ t(saving ? '保存中…' : '保存这些信息') }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 遮罩被全局 style.css 的 [class$="-mask"] 规则接管（浅色毛玻璃），这里只管布局 */
.pm-mask {
  position: fixed;
  inset: 0;
  z-index: 56;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4.5rem 2rem 5.5rem;
}
.pm-modal {
  display: flex;
  flex-direction: column;
  width: min(46rem, 100%);
  max-height: 100%;
  overflow-y: auto;
  padding: 1.4rem 1.6rem;
  background: rgb(255 255 255 / calc(var(--aero-alpha, 0.9) * 0.98));
  border: 1px solid #e8eef5;
  border-radius: 22px;
  box-shadow: 0 24px 60px rgb(24 45 78 / 0.18);
}
.pm-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding-bottom: 0.8rem;
  border-bottom: 1px solid #eef2f7;
}
.pm-title {
  margin: 0 0 0.3rem;
  font-size: 1.25rem;
  letter-spacing: 0.12em;
  color: #24313f;
}
.pm-desc,
.pm-hint {
  margin: 0.2rem 0;
  font-size: 0.76rem;
  line-height: 1.6;
  color: #6b7a8c;
}
.pm-state {
  margin: 0.8rem 0 0.2rem;
  padding: 0.5rem 0.7rem;
  border-radius: 10px;
  font-size: 0.8rem;
  background: #f3f7fb;
  color: #33465c;
}
.pm-state--pending {
  background: #fff7e6;
  color: #8a5a00;
}
.pm-state--approved {
  background: #f0fbe4;
  color: #3f8f02;
}
.pm-state--rejected,
.pm-state--hidden {
  background: #fdecea;
  color: #b3261e;
}
.pm-reject {
  margin: 0.2rem 0;
  font-size: 0.78rem;
  color: #b3261e;
}
.pm-label {
  margin: 0.9rem 0 0.35rem;
  font-size: 0.72rem;
  letter-spacing: 0.1em;
  color: #6b7a8c;
}
.pm-vis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
  gap: 0.6rem;
}
.pm-vis__btn {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0.7rem 0.8rem;
  text-align: left;
  background: #fff;
  border: 1px solid #e5e5e5;
  border-radius: 12px;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.pm-vis__btn b {
  font-size: 0.86rem;
  color: #24313f;
}
.pm-vis__btn span {
  font-size: 0.72rem;
  line-height: 1.5;
  color: #6b7a8c;
}
.pm-vis__btn:hover:not(:disabled) {
  border-color: #a5ed6e;
  background: #f7fdf1;
}
.pm-vis__btn.is-on {
  border-color: #58cc02;
  background: #f0fbe4;
  box-shadow: 0 0 0 2px rgb(88 204 2 / 0.15);
}
.pm-vis__btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.pm-row {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.25rem 0;
}
.pm-key {
  flex: 0 0 3.5rem;
  font-size: 0.78rem;
  color: #6b7a8c;
}
.pm-input {
  flex: 1;
  min-width: 0;
  padding: 0.5rem 0.7rem;
  border: 1px solid #e5e5e5;
  border-radius: 8px;
  background: #fff;
  color: #3c3c3c;
  font-size: 0.84rem;
  outline: none;
}
.pm-input:focus {
  border-color: #58cc02;
  box-shadow: 0 0 0 2px rgb(88 204 2 / 0.18);
}
.pm-check {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  margin-top: 0.7rem;
  font-size: 0.8rem;
  color: #33465c;
  cursor: pointer;
}
.pm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.6rem;
  padding-top: 0.9rem;
  margin-top: 0.8rem;
  border-top: 1px solid #eef2f7;
}
.pm-btn {
  padding: 0.5rem 0.9rem;
  border: 1px solid #a5ed6e;
  border-radius: 8px;
  background: #fff;
  color: #58cc02;
  font-size: 0.8rem;
  letter-spacing: 0.08em;
  white-space: nowrap;
  cursor: pointer;
}
.pm-btn:hover:not(:disabled) {
  background: #f0fbe5;
}
.pm-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.pm-btn--primary {
  background: #58cc02;
  border-color: #58cc02;
  color: #fff;
}
.pm-btn--primary:hover:not(:disabled) {
  background: #4bb302;
}
.pm-btn--close {
  border-color: #e5e5e5;
  color: #6b7a8c;
}
/* 分类下拉：和输入框同尺寸，但去掉浏览器默认的圆角/箭头背景差异 */
.pm-select {
  cursor: pointer;
  appearance: none;
  background-image: linear-gradient(45deg, transparent 50%, #8a99a8 50%),
    linear-gradient(135deg, #8a99a8 50%, transparent 50%);
  background-position: calc(100% - 14px) 50%, calc(100% - 9px) 50%;
  background-size: 5px 5px, 5px 5px;
  background-repeat: no-repeat;
  padding-right: 1.8rem;
}
/* 分享码状态条 */
.pm-share {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  margin: 0.1rem 0 0.5rem;
  padding: 0.5rem 0.7rem;
  border-radius: 10px;
  font-size: 0.76rem;
  line-height: 1.6;
}
.pm-share b {
  font-size: 0.79rem;
}
.pm-share--ok {
  background: #f0fbe4;
  border: 1px solid #d7efc2;
  color: #3f8f02;
}
.pm-share--warn {
  background: #fff7e6;
  border: 1px solid #f3e0b5;
  color: #8a5a00;
}
/* 码牌：等宽 + 大字距 + 分组，抄写/口述都不容易错 */
.pm-code {
  flex: 1;
  min-width: 0;
  padding: 0.5rem 0.7rem;
  border: 1px dashed #cfe3d3;
  border-radius: 8px;
  background: #fbfff7;
  color: #2f7d02;
  font-family: ui-monospace, "Consolas", "SF Mono", "Menlo", monospace;
  font-size: 0.95rem;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-align: center;
}
.pm-btn--link {
  display: inline-flex;
  align-items: center;
  text-decoration: none;
}
</style>
