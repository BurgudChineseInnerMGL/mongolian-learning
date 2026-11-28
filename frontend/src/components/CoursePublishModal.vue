<script setup lang="ts">
/**
 * 课程「公开 / 分享」弹窗（作者侧，P4.31）。
 *
 * 和词本的 PublishModal 同一套交互（点可见性即生效，不用先保存），
 * 但多一层"课程是快照"的说明：
 *   公开 = 把现在的草稿复制成待审版本，审核期间线上还是上一版；
 *   链接可见 = 直接生成快照，不审核；
 *   私有 = 撤回，线上立刻消失（快照留着）。
 */
import { computed, ref, watch } from 'vue'
import { ApiError } from '@/api/client'
import { useCoursesStore } from '@/stores/courses'
import type { BookVisibility } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
import type { Textbook } from '@/utils/textbookLocal'
const { t } = useI18nStore()

const props = defineProps<{ open: boolean; book: Textbook | null }>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void
}>()

const courses = useCoursesStore()
const busy = ref<BookVisibility | 'push' | null>(null)
const shareCode = ref('')

const cloud = computed(() => (props.book ? courses.bookOf(props.book) : null))
const visibility = computed<BookVisibility>(() => cloud.value?.visibility ?? 'private')
const review = computed(() => cloud.value?.reviewStatus ?? 'none')

const stateText = computed(() => {
  if (!props.book) return ''
  if (!props.book.cloudId) return '还没上云'
  if (!cloud.value) return '云端信息还没拉到'
  if (cloud.value.isSystem) return '官方课程：改完点下面「公开」立刻上线，不用审核'
  if (visibility.value === 'private') return '私有：只有你能看到'
  if (visibility.value === 'unlisted') return '链接可见：拿到码的人能看，不进公共列表'
  if (review.value === 'pending') {
    return cloud.value.publishedAt
      ? '新版本审核中：线上仍是上一版，不会掉线'
      : '审核中：通过后才进公共资源'
  }
  if (review.value === 'rejected') return `已被驳回：${cloud.value.reviewNote || '按站主要求改改再交'}`
  if (review.value === 'approved') return '已公开：出现在「公共资源 · 课程」'
  return ''
})

/** 有没有已上线的版本（决定"审核期间旧版仍在"这类提示要不要出现） */
const hasLive = computed(() => Boolean(cloud.value?.publishedAt))
/** 官方课程（P3）：只有站主能改，且只有公开这一档 */
const isOfficial = computed(() => cloud.value?.isSystem === true)

watch(
  () => [props.open, props.book?.cloudId] as const,
  async () => {
    if (!props.open) return
    if (!courses.books.length) await courses.load()
    shareCode.value = cloud.value?.shareCode ?? ''
  },
  { immediate: true }
)

/** 还没上云就先传一份：公开的前提是云端有这册课 */
async function pushFirst() {
  if (!props.book) return
  busy.value = 'push'
  try {
    const res = await courses.push(props.book)
    if (res.ok) emit('toast', 'ok', '已存到云端，现在可以公开了')
    else emit('toast', 'warn', '云端已有新版本，先去处理冲突')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '上云失败')
  } finally {
    busy.value = null
  }
}

async function pick(next: BookVisibility) {
  const c = cloud.value
  if (!c || busy.value) return
  /* 官方课程（P3）：只有"公开"一档，点它就是"把我在编辑器里改的那版拍上线"。
     所以不能因为 visibility 已经是 public 就直接返回 —— 那正是站长要按的那个按钮。 */
  if (c.isSystem && next !== 'public') {
    emit('toast', 'warn', '官方课程不能设成私有或链接可见')
    return
  }
  if (next === visibility.value && !c.isSystem) return
  if (next === 'public' && !c.isSystem && !confirm('公开要经过站主审核，审核期间线上仍是上一版。继续提交？')) return
  busy.value = next
  try {
    await courses.publish(c.id, next)
    const label = c.isSystem
      ? '官方课程已更新到线上'
      : next === 'private'
        ? '已设为私有'
        : next === 'unlisted'
          ? '已生成链接可见版本'
          : '已提交审核'
    emit('toast', 'ok', label)
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '操作失败')
  } finally {
    busy.value = null
  }
}

async function copyCode() {
  if (!cloud.value) return
  try {
    if (!shareCode.value) shareCode.value = await courses.share(cloud.value.id)
    const text = shareCode.value
    try {
      await navigator.clipboard.writeText(text)
      emit('toast', 'ok', '分享码已复制')
    } catch {
      window.prompt('浏览器不让自动复制，请手动复制：', text)
    }
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '生成分享码失败')
  }
}

async function resetCode() {
  if (!cloud.value) return
  if (!confirm('换一个新码？旧码会立刻失效。')) return
  try {
    shareCode.value = await courses.resetShare(cloud.value.id)
    emit('toast', 'ok', '已换新码')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '换码失败')
  }
}

function preview() {
  if (!shareCode.value) return
  window.open(`/c/${shareCode.value}`, '_blank', 'noopener')
}
</script>

<template>
  <div v-if="open && book" class="cm-mask" @click.self="emit('close')">
    <div class="cm" role="dialog" aria-modal="true">
      <header class="cm-head">
        <div>
          <h3 class="cm-title"><T>公开与分享</T></h3>
          <p class="cm-sub">{{ book.title }}</p>
        </div>
        <button type="button" class="cm-x" @click="emit('close')">×</button>
      </header>

      <p v-if="!book.cloudId" class="cm-note cm-note--warn">
        <T>这册课还只在本机。公开的前提是云端有一份，先传上去（只传内容，不影响本机）。</T>
        <button type="button" class="cm-btn cm-btn--primary" :disabled="busy === 'push'" @click="pushFirst">
          {{ t(busy === 'push' ? '上传中…' : '存到云端') }}
        </button>
      </p>

      <template v-else>
        <p class="cm-state">{{ stateText }}</p>

        <div class="cm-vis">
          <button type="button" class="cm-vis__item" :class="{ 'is-on': visibility === 'private' }" :disabled="!!busy || isOfficial" @click="pick('private')">
            <b><T>私有</T></b>
            <span><T>只有自己</T></span>
          </button>
          <button type="button" class="cm-vis__item" :class="{ 'is-on': visibility === 'unlisted' }" :disabled="!!busy || isOfficial" @click="pick('unlisted')">
            <b><T>链接可见</T></b>
            <span><T>凭码可看，不审核</T></span>
          </button>
          <button type="button" class="cm-vis__item" :class="{ 'is-on': visibility === 'public' }" :disabled="!!busy" @click="pick('public')">
            <b v-if="isOfficial"><T>更新线上</T></b>
            <b v-else><T>公开</T></b>
            <span v-if="isOfficial"><T>官方课程，立刻生效</T></span>
            <span v-else><T>过审后进公共资源</T></span>
          </button>
        </div>

        <p v-if="visibility === 'public'" class="cm-note">
          <T>公开的是「快照」：审核看的是刚才提交的那一版；之后你再改草稿，线上不会跟着变，
          要点「公开」重新提交才会生效。审核期间旧版一直在线，学习者不会中途没课。</T>
        </p>
        <p v-if="visibility === 'unlisted' && !hasLive" class="cm-note">
          <T>还没生成过对外版本 —— 点一下「链接可见」才会把现在的草稿做成可分享的那一份。</T>
        </p>

        <div class="cm-share">
          <span class="cm-share__label"><T>分享码</T></span>
          <code class="cm-share__code">{{ shareCode || '——' }}</code>
          <button type="button" class="cm-btn" @click="copyCode"><T>生成 / 复制</T></button>
          <button v-if="shareCode" type="button" class="cm-btn" @click="preview"><T>预览</T></button>
          <button v-if="shareCode" type="button" class="cm-btn cm-btn--ghost" @click="resetCode"><T>换码</T></button>
        </div>
        <p class="cm-hint"><T>对方在首页输入这个码，或在地址栏打开 /c/码 就能只读浏览整册。</T></p>
      </template>
    </div>
  </div>
</template>

<style scoped>
.cm-mask {
  position: fixed;
  inset: 0;
  background: rgba(12, 20, 28, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  z-index: 60;
}
.cm {
  width: min(34rem, 100%);
  max-height: 86vh;
  overflow: auto;
  background: var(--read-panel, #fff);
  color: var(--read-text, #24313d);
  border: 1px solid var(--read-line, #dbe4ee);
  border-radius: 14px;
  padding: 1rem 1.1rem 1.2rem;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.cm-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.5rem; }
.cm-title { margin: 0; font-size: 0.98rem; font-weight: 500; }
.cm-sub { margin: 0.15rem 0 0; font-size: 0.75rem; color: var(--read-muted, #6b7d8f); }
.cm-x { border: 0; background: none; font-size: 1.2rem; line-height: 1; cursor: pointer; color: var(--read-muted, #6b7d8f); }
.cm-state { margin: 0; font-size: 0.78rem; color: var(--read-muted, #6b7d8f); }
.cm-vis { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.4rem; }
.cm-vis__item {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  text-align: left;
  border: 1px solid var(--read-line, #dbe4ee);
  border-radius: 10px;
  background: var(--read-panel, #fff);
  padding: 0.5rem 0.6rem;
  cursor: pointer;
  color: inherit;
  font-size: 0.72rem;
}
.cm-vis__item b { font-size: 0.8rem; font-weight: 500; }
.cm-vis__item span { color: var(--read-muted, #6b7d8f); }
.cm-vis__item.is-on { border-color: var(--read-accent, #3b8a04); box-shadow: inset 0 0 0 1px var(--read-accent, #3b8a04); }
.cm-vis__item:disabled { opacity: 0.6; cursor: default; }
.cm-note { margin: 0; font-size: 0.74rem; line-height: 1.7; color: var(--read-muted, #6b7d8f); background: color-mix(in srgb, var(--read-accent, #3b8a04) 6%, transparent); border-radius: 8px; padding: 0.5rem 0.6rem; }
.cm-note--warn { display: flex; flex-direction: column; gap: 0.45rem; align-items: flex-start; }
.cm-share { display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap; }
.cm-share__label { font-size: 0.72rem; color: var(--read-muted, #6b7d8f); }
.cm-share__code { font-family: ui-monospace, monospace; letter-spacing: 0.12em; font-size: 0.9rem; padding: 0.2rem 0.45rem; border-radius: 6px; background: color-mix(in srgb, var(--read-accent, #3b8a04) 10%, transparent); }
.cm-btn { border: 1px solid var(--read-line, #dbe4ee); background: var(--read-panel, #fff); color: var(--read-text, #24313d); border-radius: 8px; padding: 0.28rem 0.6rem; font-size: 0.74rem; cursor: pointer; }
.cm-btn:hover { border-color: var(--read-accent, #3b8a04); }
.cm-btn--primary { background: var(--read-accent, #3b8a04); border-color: var(--read-accent, #3b8a04); color: #fff; }
.cm-btn--ghost { opacity: 0.75; }
.cm-hint { margin: 0; font-size: 0.7rem; line-height: 1.6; color: var(--read-muted, #6b7d8f); }
</style>
