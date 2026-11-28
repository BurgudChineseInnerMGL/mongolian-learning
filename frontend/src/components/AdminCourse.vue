<script setup lang="ts">
/**
 * 后台「课程」板块（P4.31）—— 全站课程总览，**只读 + 下架**。
 *
 * 为什么不在这一页做审核：待审的东西已经有「内容审核」那条流（词本/语法册/课程合并），
 * 两个地方各放一套「通过/拒绝」按钮，早晚会出现"这边点了通过、那边还显示待审"。
 * 这里只解决"看得到全站课程 + 出问题时能立刻下架"。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { ApiError } from '@/api/client'
import { adminListCourses, adminPromoteCourse, decideReview } from '@/api/admin'
import AutoAvatar from '@/components/AutoAvatar.vue'
import type { BookVisibility, CourseBook, ReviewStatus } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()

type Row = { book: CourseBook; author: { id: number; username: string; displayName: string; avatar: string | null } }

const items = ref<Row[]>([])
const loading = ref(false)
const error = ref('')
const q = ref('')
const visibility = ref<'' | BookVisibility>('')
const review = ref<'' | ReviewStatus>('')
const hiding = ref<number | null>(null)
const promoting = ref<number | null>(null)

const rows = computed(() => items.value)

async function load() {
  loading.value = true
  error.value = ''
  try {
    const res = await adminListCourses({
      q: q.value.trim() || undefined,
      visibility: visibility.value,
      review: review.value,
      limit: 200,
    })
    items.value = res.items
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : t('加载失败')
  } finally {
    loading.value = false
  }
}

let timer: ReturnType<typeof setTimeout> | undefined
watch(q, () => {
  clearTimeout(timer)
  timer = setTimeout(() => void load(), 300)
})
watch([visibility, review], () => void load())

const VIS_LABEL: Record<string, string> = {
  private: '私有',
  unlisted: '链接可见',
  public: '公开',
  hidden: '已下架',
}
const REVIEW_LABEL: Record<string, string> = {
  none: '—',
  pending: '待审核',
  approved: '已通过',
  rejected: '已驳回',
}
function tone(b: CourseBook) {
  if (b.visibility === 'hidden' || b.reviewStatus === 'rejected') return 'bad'
  if (b.visibility === 'public' && b.reviewStatus === 'approved') return 'good'
  if (b.reviewStatus === 'pending') return 'warn'
  if (b.visibility === 'unlisted') return 'info'
  return 'muted'
}

async function hide(row: Row) {
  const note = window.prompt(`${t('下架')}「${row.book.title}」？\n\n${t('原因会显示给作者')}：`, '')
  if (note === null) return
  hiding.value = row.book.id
  try {
    await decideReview(row.book.id, 'hide', note.trim() || undefined, 'course')
    emit('toast', 'ok', t('已下架'))
    await load()
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : t('下架失败'))
  } finally {
    hiding.value = null
  }
}

/**
 * 收编为官方课程（P3）：把一册好课定成"官方教材"。
 * 官方课没有作者、不占作者配额、直接公开，而且站主可以直接改内容（不用过审）。
 */
async function toggleOfficial(row: Row) {
  const on = row.book.isSystem !== true
  const tip = on
    ? `${t('把')}「${row.book.title}」${t('设为官方课程？')}\n\n${t('作者会置空，公开状态直接生效，之后只有站主能改。')}`
    : `${t('取消')}「${row.book.title}」${t('的官方身份？')}\n\n${t('这册会变成你自己的普通课程（私有不公开）。')}`
  if (!window.confirm(tip)) return
  promoting.value = row.book.id
  try {
    await adminPromoteCourse(row.book.id, !on)
    emit('toast', 'ok', on ? t('已设为官方课程') : t('已取消官方身份'))
    await load()
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : t('操作失败'))
  } finally {
    promoting.value = null
  }
}

function fmt(iso: string | null) {
  if (!iso) return '—'
  return iso.slice(0, 16).replace('T', ' ')
}

onMounted(load)
</script>

<template>
  <section class="ac">
    <header class="ac-bar">
      <input v-model="q" class="ac-input" :placeholder="t('搜课程标题 / 蒙文标题 / 作者…')" />
      <select v-model="visibility" class="ac-input ac-input--sm">
        <option value=""><T>全部可见性</T></option>
        <option value="private"><T>私有</T></option>
        <option value="unlisted"><T>链接可见</T></option>
        <option value="public"><T>公开</T></option>
        <option value="hidden"><T>已下架</T></option>
      </select>
      <select v-model="review" class="ac-input ac-input--sm">
        <option value=""><T>全部审核状态</T></option>
        <option value="pending"><T>待审核</T></option>
        <option value="approved"><T>已通过</T></option>
        <option value="rejected"><T>已驳回</T></option>
      </select>
      <span class="ac-count">{{ rows.length }} <T>册</T></span>
    </header>

    <p v-if="error" class="ac-note ac-note--err">{{ error }}</p>
    <p v-else-if="loading && !rows.length" class="ac-note"><T>加载中…</T></p>
    <p v-else-if="!rows.length" class="ac-note"><T>没有符合条件的课程。</T></p>

    <ul v-else class="ac-list">
      <li v-for="r in rows" :key="r.book.id" class="ac-item">
        <div class="ac-item__head">
          <AutoAvatar :name="r.author.displayName" :value="r.author.avatar" :seed="r.author.id" :size="32" />
          <div class="ac-item__main">
            <b class="ac-item__title">
              {{ r.book.title }}
              <span v-if="r.book.isSystem" class="ac-sys"><T>官方</T></span>
            </b>
            <span class="ac-item__meta">
              来自 {{ r.author.displayName }}
              <template v-if="r.book.stage"> · {{ r.book.stage }}</template>
              <template v-if="r.book.volumeNo"> · 第 {{ r.book.volumeNo }} 册</template>
              · {{ r.book.lessonCount }} 课 · {{ r.book.wordCount }} 词
              <template v-if="r.book.favoriteCount"> · ★ {{ r.book.favoriteCount }}</template>
            </span>
            <span class="ac-item__time">
              <T>更新</T> {{ fmt(r.book.updatedAt) }}
              <template v-if="r.book.publishedAt"> · <T>上线</T> {{ fmt(r.book.publishedAt) }}</template>
              <template v-if="r.book.shareCode"> · 码 {{ r.book.shareCode }}</template>
            </span>
          </div>
          <div class="ac-item__tags">
            <span class="ac-tag" :class="'ac-tag--' + tone(r.book)">
              {{ t(VIS_LABEL[r.book.visibility] ?? r.book.visibility) }}
              <template v-if="r.book.visibility === 'public'"> · {{ t(REVIEW_LABEL[r.book.reviewStatus] ?? '—') }}</template>
            </span>
          </div>
        </div>

        <p v-if="r.book.reviewNote" class="ac-item__note"><T>审核意见</T>：{{ r.book.reviewNote }}</p>

        <div class="ac-item__ops">
          <a v-if="r.book.shareCode" class="ac-btn" :href="`/c/${r.book.shareCode}`" target="_blank" rel="noopener">
            <T>打开分享页</T>
          </a>
          <button
            v-if="r.book.visibility !== 'hidden'"
            type="button"
            class="ac-btn ac-btn--danger"
            :disabled="hiding === r.book.id"
            @click="hide(r)"
          >{{ t(hiding === r.book.id ? '处理中…' : '强制下架') }}</button>
          <span v-else class="ac-item__note"><T>已下架，作者改完可以重新提交。</T></span>
          <button
            type="button"
            class="ac-btn"
            :class="{ 'ac-btn--on': r.book.isSystem }"
            :disabled="promoting === r.book.id"
            @click="toggleOfficial(r)"
          >{{ t(promoting === r.book.id ? '处理中…' : r.book.isSystem ? '取消官方' : '设为官方') }}</button>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.ac { display: flex; flex-direction: column; gap: 0.6rem; }
.ac-bar { display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap; }
.ac-input { border: 1px solid #dbe4ee; border-radius: 8px; padding: 0.34rem 0.55rem; font-size: 0.78rem; background: #fff; color: #24313d; flex: 1; min-width: 9rem; }
.ac-input--sm { flex: 0 0 9rem; }
.ac-count { font-size: 0.72rem; color: #6b7d8f; }
.ac-note { margin: 0; font-size: 0.76rem; color: #6b7d8f; }
.ac-note--err { color: #b4443a; }
.ac-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.45rem; }
.ac-item { border: 1px solid #e2e8ef; border-radius: 10px; background: #fff; padding: 0.6rem 0.7rem; display: flex; flex-direction: column; gap: 0.35rem; }
.ac-item__head { display: flex; align-items: flex-start; gap: 0.5rem; }
.ac-item__main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.1rem; }
.ac-item__title { font-size: 0.84rem; font-weight: 600; display: flex; align-items: center; gap: 0.3rem; }
.ac-sys { font-size: 0.6rem; font-weight: 400; border: 1px solid #dbe4ee; border-radius: 4px; padding: 0 0.2rem; color: #6b7d8f; }
.ac-item__meta, .ac-item__time { font-size: 0.68rem; color: #6b7d8f; }
.ac-item__tags { flex: 0 0 auto; }
.ac-tag { font-size: 0.64rem; border-radius: 999px; padding: 0.08rem 0.4rem; border: 1px solid #dbe4ee; color: #6b7d8f; white-space: nowrap; }
.ac-tag--good { color: #2f7d32; border-color: #b7d9b8; background: #eef7ee; }
.ac-tag--warn { color: #8a6d00; border-color: #ecd9a3; background: #fdf6e3; }
.ac-tag--info { color: #1d5c9e; border-color: #b9d3ee; background: #eef5fc; }
.ac-tag--bad { color: #a33a2f; border-color: #eec2bc; background: #fdeeec; }
.ac-item__note { margin: 0; font-size: 0.7rem; color: #6b7d8f; }
.ac-item__ops { display: flex; gap: 0.3rem; flex-wrap: wrap; }
.ac-btn { border: 1px solid #dbe4ee; border-radius: 7px; padding: 0.22rem 0.5rem; font-size: 0.7rem; background: #fff; color: #24313d; cursor: pointer; text-decoration: none; }
.ac-btn--danger { color: #b4443a; }
.ac-btn:disabled { opacity: 0.5; cursor: default; }
</style>
