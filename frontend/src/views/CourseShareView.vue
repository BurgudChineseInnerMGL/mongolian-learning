<script setup lang="ts">
/**
 * 课程免登录分享页（P4.31）—— /c/:code
 *
 * 和词本的 /s/:code 一个套路：地址里是分享码，不是可遍历的自增 id；
 * 码无效 / 已撤回 / 待审一律显示同一句话（不区分原因，避免探测）。
 *
 * 只读：能看目录、翻每一课的讲解/字母/词表/正文；想改就得收藏一份自己的。
 */
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ApiError } from '@/api/client'
import {
  commentCourse,
  deleteCourseComment,
  favoritePublicCourse,
  getCourseSocial,
  getPublicCourseByCode,
  rateCourse,
  type CourseComment,
  type CourseRating,
} from '@/api/public'
import { useCoursesStore } from '@/stores/courses'
import { useUserStore } from '@/stores/user'
import AutoAvatar from '@/components/AutoAvatar.vue'
import CodeBlock from '@/components/CodeBlock.vue'
import LessonVideo from '@/components/LessonVideo.vue'
import MnColumns from '@/components/MnColumns.vue'
import MnText from '@/components/MnText.vue'
import T from '@/components/T.vue'
import type { PublicCourse } from '@/types'
import type { Textbook, TbLesson } from '@/utils/textbookLocal'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const route = useRoute()
const router = useRouter()
const user = useUserStore()
const courses = useCoursesStore()

const code = computed(() => String(route.params.code ?? ''))
const loading = ref(true)
const error = ref('')
const book = ref<PublicCourse | null>(null)
const payload = ref<Textbook | null>(null)
const unitIndex = ref(0)
const lessonIndex = ref(0)
type Tab = 'notes' | 'letters' | 'words' | 'text' | 'video' | 'code'
const tab = ref<Tab>('notes')
const favoriting = ref(false)
const favorited = ref(false)

const unit = computed(() => payload.value?.units[unitIndex.value] ?? null)
const lesson = computed<TbLesson | null>(() => unit.value?.lessons[lessonIndex.value] ?? null)

/** 标签页按内容有无生成（和课程面板一致：空标签比没有更糟） */
const tabs = computed<{ id: Tab; label: string }[]>(() => {
  const l = lesson.value
  if (!l) return []
  const out: { id: Tab; label: string }[] = []
  if (l.videos?.length) out.push({ id: 'video', label: '视频' })
  if (l.notes?.length) out.push({ id: 'notes', label: '讲解' })
  if (l.codes?.length) out.push({ id: 'code', label: '代码' })
  if (l.letters?.length) out.push({ id: 'letters', label: '字母' })
  if (l.words.length) out.push({ id: 'words', label: '词表' })
  if (l.textMn) out.push({ id: 'text', label: '课文' })
  return out
})

function openLesson(ui: number, li: number) {
  unitIndex.value = ui
  lessonIndex.value = li
  tab.value = tabs.value[0]?.id ?? 'notes'
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const res = await getPublicCourseByCode(code.value)
    book.value = res.book
    payload.value = res.payload
    favorited.value = res.book.favorited
    openLesson(0, 0)
    void loadSocial()
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : '分享码无效或已失效'
  } finally {
    loading.value = false
  }
}

async function favorite() {
  if (!book.value) return
  if (!user.isLoggedIn) {
    void router.push({ name: 'login', query: { redirect: route.fullPath } })
    return
  }
  favoriting.value = true
  try {
    const res = await favoritePublicCourse(book.value.id)
    courses.adoptFavorite(res.payload, { id: res.ownBook.id, revision: 1 }, book.value.id)
    await courses.load()
    favorited.value = true
    void router.push({ name: 'main', query: { panel: 'textbook' } })
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : '收藏失败'
  } finally {
    favoriting.value = false
  }
}

onMounted(load)

/* ── 评分 / 评论（P3）──────────────────────────────────────────
   分享页是给别人看的，所以评价放在这里而不是作者自己的编辑器里。
   未登录能看，要打分/发言就得登录。 */
const rating = ref<CourseRating>({ count: 0, avg: 0, mine: null })
const comments = ref<CourseComment[]>([])
const draft = ref('')
const socialBusy = ref(false)
const socialTip = ref('')

async function loadSocial() {
  if (!book.value) return
  try {
    const res = await getCourseSocial(book.value.id)
    rating.value = res.rating
    comments.value = res.comments
  } catch {
    /* 评价拉不到不影响看书 */
  }
}

function needLogin() {
  if (user.isLoggedIn) return false
  void router.push({ name: 'login', query: { redirect: route.fullPath } })
  return true
}

async function setScore(score: number) {
  if (!book.value || needLogin()) return
  socialBusy.value = true
  try {
    const res = await rateCourse(book.value.id, score)
    rating.value = res.rating
    socialTip.value = '评分已记下'
  } catch (err) {
    socialTip.value = err instanceof ApiError ? err.message : '评分失败'
  } finally {
    socialBusy.value = false
  }
}

async function submitComment() {
  if (!book.value || needLogin()) return
  const text = draft.value.trim()
  if (text.length < 2) {
    socialTip.value = '说点什么再发'
    return
  }
  socialBusy.value = true
  try {
    const res = await commentCourse(book.value.id, text)
    comments.value = res.comments
    draft.value = ''
    socialTip.value = '已发表'
  } catch (err) {
    socialTip.value = err instanceof ApiError ? err.message : '发表失败'
  } finally {
    socialBusy.value = false
  }
}

async function removeComment(id: number) {
  if (!book.value || !window.confirm('删掉这条评论？')) return
  socialBusy.value = true
  try {
    const res = await deleteCourseComment(book.value.id, id)
    comments.value = res.comments
  } catch (err) {
    socialTip.value = err instanceof ApiError ? err.message : '删除失败'
  } finally {
    socialBusy.value = false
  }
}

function fmtTime(iso: string) {
  return iso.slice(0, 16).replace('T', ' ')
}
</script>

<template>
  <main class="cs">
    <header class="cs-top">
      <router-link class="cs-brand" to="/"><T>返回首页</T></router-link>
      <button v-if="book && !book.mine" type="button" class="cs-btn cs-btn--primary" :disabled="favoriting" @click="favorite">
        {{ t(favoriting ? '收藏中…' : favorited ? '已收藏，去我的课程' : '收藏到我的课程') }}
      </button>
    </header>

    <p v-if="loading" class="cs-note"><T>正在打开…</T></p>
    <p v-else-if="error" class="cs-note cs-note--err">{{ error }}</p>

    <template v-else-if="book && payload">
      <section class="cs-head">
        <p class="cs-head__eyebrow">
          <T>公开课程</T>
          <template v-if="book.stage"> · {{ book.stage }}<template v-if="book.volumeNo"> · {{ book.volumeNo }}</template></template>
          · {{ book.lessonCount }} <T>课</T> · {{ book.wordCount }} <T>词</T>
        </p>
        <h1 class="cs-head__title">{{ book.title }}</h1>
        <p v-if="book.titleMn" class="cs-head__mn"><MnColumns :text="book.titleMn" /></p>
        <p class="cs-head__by">来自 {{ book.author.displayName }}<template v-if="book.description"> · {{ book.description }}</template></p>
        <p class="cs-head__tip"><T>这是只读分享页：想改就收藏一份自己的，学完的进度只存在你自己的设备上。</T></p>
      </section>

      <div class="cs-body">
        <aside class="cs-dir">
          <section v-for="(u, ui) in payload.units" :key="u.id" class="cs-unit">
            <h2 class="cs-unit__title">
              {{ u.title }}
              <span v-if="u.titleMn" class="cs-unit__mn"><MnColumns :text="u.titleMn" /></span>
            </h2>
            <button
              v-for="(l, li) in u.lessons"
              :key="l.id"
              type="button"
              class="cs-lesson"
              :class="{ 'is-on': unitIndex === ui && lessonIndex === li }"
              @click="openLesson(ui, li)"
            >
              <span class="cs-lesson__no">{{ l.no }}</span>
              <span class="cs-lesson__title">{{ l.title }}</span>
              <span class="cs-lesson__n">{{ l.words.length }}</span>
            </button>
          </section>
        </aside>

        <article v-if="lesson" class="cs-main">
          <header class="cs-main__head">
            <h2 class="cs-main__title">{{ lesson.title }}</h2>
            <p v-if="lesson.titleMn" class="cs-main__mn"><MnColumns :text="lesson.titleMn" /></p>
          </header>

          <div class="cs-tabs">
            <button
              v-for="x in tabs"
              :key="x.id"
              type="button"
              :class="{ 'is-on': tab === x.id }"
              @click="tab = x.id"
            ><T :k="x.label" /></button>
          </div>

          <div v-if="tab === 'video'" class="cs-videos">
            <LessonVideo v-for="(v, i) in lesson.videos" :key="i" :video="v" />
          </div>

          <div v-else-if="tab === 'notes'" class="cs-notes">
            <section v-for="(n, i) in lesson.notes" :key="i" class="cs-note-block">
              <h3 class="cs-note-block__title">{{ n.title }}</h3>
              <p v-for="(line, j) in n.body" :key="j" class="cs-note-block__line"><MnText :text="line" /></p>
              <div v-if="n.chars?.length" class="cs-note-block__chars">
                <span v-for="(c, k) in n.chars" :key="k" class="cs-char"><MnText :text="c" /></span>
              </div>
            </section>
          </div>

          <div v-else-if="tab === 'code'" class="cs-codes">
            <CodeBlock v-for="(c, i) in lesson.codes" :key="i" :block="c" />
          </div>

          <div v-else-if="tab === 'letters'" class="cs-letters">
            <article v-for="(x, i) in lesson.letters" :key="i" class="cs-letter">
              <span class="cs-letter__char"><MnText :text="x.char" /></span>
              <span class="cs-letter__name">
                <b>{{ x.name }}</b>
                <em v-if="x.reading">{{ x.reading }}</em>
              </span>
              <ul v-if="x.examples?.length" class="cs-letter__ex">
                <li v-for="(e, j) in x.examples" :key="j">
                  <span class="cs-letter__word"><MnText :text="e.text" /></span>
                  <span>{{ e.meaning }}</span>
                </li>
              </ul>
            </article>
          </div>

          <div v-else-if="tab === 'words'" class="cs-words">
            <div v-for="(w, i) in lesson.words" :key="i" class="cs-word">
              <span class="cs-word__mn"><MnText :text="w.text" /></span>
              <span class="cs-word__info">
                <b>{{ w.meaning }}</b>
                <em v-if="w.phonetic">{{ w.phonetic }}</em>
                <span v-if="w.pos" class="cs-word__pos">{{ w.pos }}</span>
              </span>
            </div>
          </div>

          <p v-else-if="lesson.textMn" class="cs-text"><MnText :text="lesson.textMn" /></p>

          <p v-if="!tabs.length" class="cs-note"><T>这一课还没有内容。</T></p>
        </article>
      </div>

      <!-- 评分 / 评论（P3） -->
      <section class="cs-social">
        <div class="cs-rate">
          <span class="cs-rate__avg">{{ rating.count ? rating.avg.toFixed(1) : '—' }}</span>
          <span class="cs-rate__stars">
            <button
              v-for="n in 5"
              :key="n"
              type="button"
              class="cs-star"
              :class="{ 'is-on': (rating.mine ?? 0) >= n }"
              :disabled="socialBusy"
              :title="`${n} 星`"
              @click="setScore(n)"
            >★</button>
          </span>
          <span class="cs-rate__n">{{ rating.count }} <T>人评分</T></span>
          <span v-if="socialTip" class="cs-rate__tip">{{ socialTip }}</span>
        </div>

        <div class="cs-comments">
          <p class="cs-comments__head"><T>评论</T> {{ comments.length }}</p>
          <div class="cs-comment-form">
            <textarea
              v-model="draft"
              rows="2"
              maxlength="400"
              data-dir="auto"
              :placeholder="t(user.isLoggedIn ? '学完说一句…' : '登录后可以评分和评论')"
            />
            <button type="button" class="cs-btn cs-btn--primary" :disabled="socialBusy || !user.isLoggedIn" @click="submitComment">
              <T>发表</T>
            </button>
          </div>
          <ul v-if="comments.length" class="cs-comment-list">
            <li v-for="c in comments" :key="c.id" class="cs-comment">
              <AutoAvatar :name="c.author.displayName" :value="c.author.avatar" :size="24" />
              <div class="cs-comment__body">
                <p class="cs-comment__meta">
                  <b>{{ c.author.displayName }}</b>
                  <span>{{ fmtTime(c.createdAt) }}</span>
                  <button v-if="c.mine" type="button" class="cs-comment__del" @click="removeComment(c.id)">
                    <T>删除</T>
                  </button>
                </p>
                <p class="cs-comment__text">{{ c.body }}</p>
              </div>
            </li>
          </ul>
          <p v-else class="cs-note"><T>还没有人评论，你可以是第一个。</T></p>
        </div>
      </section>
    </template>
  </main>
</template>

<style scoped>
/* width:100% 不能省：外层是纵向 flex，光靠 margin:auto 会让 main 收缩成
   内容的宽度（分享页内容窄，整块会缩到半屏缩在左边）。 */
.cs { width: 100%; max-width: 1080px; margin: 0 auto; padding: 1.5rem 1.1rem 3rem; display: flex; flex-direction: column; gap: 0.9rem; }
.cs-top { display: flex; align-items: center; justify-content: space-between; gap: 0.6rem; }
.cs-brand { font-size: 0.78rem; color: var(--read-accent, #3b8a04); text-decoration: none; }
.cs-brand:hover { text-decoration: underline; }
.cs-btn { border: 1px solid var(--read-line, #dbe4ee); background: var(--read-panel, #fff); color: var(--read-text, #24313d); border-radius: 8px; padding: 0.32rem 0.7rem; font-size: 0.78rem; cursor: pointer; }
.cs-btn--primary { background: var(--read-accent, #3b8a04); border-color: var(--read-accent, #3b8a04); color: #fff; }
.cs-note { margin: 0; font-size: 0.8rem; color: var(--read-muted, #6b7d8f); }
.cs-note--err { color: #b4443a; }
/* 分享页要铺在花底上，所以内容都放在白卡里（和 /s/码 那页同一套观感） */
.cs-head { display: flex; flex-direction: column; gap: 0.2rem; padding: 1.1rem 1.25rem; background: rgb(255 255 255 / 0.97); border: 2px solid #e8eef5; border-radius: 20px; box-shadow: 0 10px 28px rgb(31 58 95 / 0.06); }
.cs-head__eyebrow { margin: 0; font-size: 0.68rem; letter-spacing: 0.06em; color: var(--read-muted, #6b7d8f); }
.cs-head__title { margin: 0.1rem 0 0; font-size: 1.4rem; font-weight: 500; }
.cs-head__mn { margin: 0.15rem 0 0; font-size: 0.95rem; line-height: 1.4; color: var(--read-accent, #3b8a04); }
.cs-head__by { margin: 0.2rem 0 0; font-size: 0.76rem; color: var(--read-muted, #6b7d8f); }
.cs-head__tip { margin: 0.35rem 0 0; font-size: 0.72rem; color: var(--read-muted, #6b7d8f); }
.cs-body { display: grid; grid-template-columns: minmax(11rem, 16rem) minmax(0, 1fr); gap: 0.9rem; align-items: start; }
@media (max-width: 760px) { .cs-body { grid-template-columns: 1fr; } }
.cs-dir { display: flex; flex-direction: column; gap: 0.9rem; padding: 0.9rem 1rem; background: rgb(255 255 255 / 0.97); border: 2px solid #e8eef5; border-radius: 18px; box-shadow: 0 8px 22px rgb(31 58 95 / 0.05); }
.cs-unit__title { margin: 0 0 0.35rem; font-size: 0.82rem; font-weight: 500; display: flex; gap: 0.4rem; align-items: center; flex-wrap: wrap; }
.cs-unit__mn { font-size: 0.72rem; color: var(--read-accent, #3b8a04); }
.cs-lesson { display: flex; align-items: center; gap: 0.4rem; width: 100%; border: 1px solid transparent; background: none; border-radius: 7px; padding: 0.26rem 0.35rem; cursor: pointer; text-align: left; font-size: 0.76rem; color: var(--read-text, #24313d); }
.cs-lesson:hover { background: color-mix(in srgb, var(--read-accent, #3b8a04) 6%, transparent); }
.cs-lesson.is-on { background: color-mix(in srgb, var(--read-accent, #3b8a04) 12%, transparent); color: var(--read-accent, #3b8a04); }
.cs-lesson__no { font-size: 0.66rem; color: var(--read-accent, #3b8a04); min-width: 0.9rem; }
.cs-lesson__title { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cs-lesson__n { font-size: 0.64rem; color: var(--read-muted, #6b7d8f); }
.cs-main { display: flex; flex-direction: column; gap: 0.6rem; min-width: 0; padding: 1rem 1.1rem 1.15rem; background: rgb(255 255 255 / 0.97); border: 2px solid #e8eef5; border-radius: 20px; box-shadow: 0 10px 28px rgb(31 58 95 / 0.06); }
.cs-main__head { display: flex; flex-direction: column; gap: 0.1rem; }
.cs-main__title { margin: 0; font-size: 1.05rem; font-weight: 500; }
.cs-main__mn { margin: 0; font-size: 0.78rem; color: var(--read-accent, #3b8a04); }
.cs-tabs { display: flex; gap: 0.3rem; border-bottom: 1px solid var(--read-line, #dbe4ee); }
.cs-tabs button { border: 0; background: none; padding: 0.35rem 0.75rem; cursor: pointer; color: var(--read-muted, #6b7d8f); font-size: 0.78rem; }
.cs-tabs button.is-on { color: var(--read-accent, #3b8a04); border-bottom: 2px solid var(--read-accent, #3b8a04); }
.cs-notes { display: flex; flex-direction: column; gap: 0.55rem; }
/* 视频与代码都是"整块内容"，单列排；16:9 播放器不限宽会顶掉目录 */
.cs-videos { display: flex; flex-direction: column; gap: 0.9rem; max-width: 46rem; }
.cs-codes { display: flex; flex-direction: column; gap: 0.6rem; }
.cs-note-block { border: 1px solid var(--read-line, #dbe4ee); border-radius: 10px; padding: 0.6rem 0.75rem; }
.cs-note-block__title { margin: 0 0 0.25rem; font-size: 0.84rem; font-weight: 500; }
.cs-note-block__line { margin: 0.2rem 0; font-size: 0.8rem; line-height: 1.75; }
.cs-note-block__chars { display: flex; flex-wrap: wrap; gap: 0.3rem; margin-top: 0.45rem; }
.cs-char { display: inline-flex; align-items: center; justify-content: center; min-width: 2rem; padding: 0.25rem 0.15rem; border: 1px dashed var(--read-line, #dbe4ee); border-radius: 8px; font-size: 1.2rem; line-height: 1; color: var(--read-accent, #3b8a04); }
.cs-letters { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 0.45rem; }
.cs-letter { border: 1px solid var(--read-line, #dbe4ee); border-radius: 10px; padding: 0.45rem 0.5rem; display: flex; align-items: flex-start; gap: 0.4rem; flex-wrap: wrap; }
.cs-letter__char { font-size: 1.5rem; line-height: 1; color: var(--read-accent, #3b8a04); }
.cs-letter__name { display: flex; flex-direction: column; font-size: 0.76rem; }
.cs-letter__name em { font-style: normal; font-size: 0.64rem; color: var(--read-muted, #6b7d8f); }
.cs-letter__ex { list-style: none; margin: 0.2rem 0 0; padding: 0; width: 100%; display: flex; flex-direction: column; gap: 0.15rem; font-size: 0.72rem; }
.cs-letter__ex li { display: flex; align-items: baseline; gap: 0.3rem; }
.cs-letter__word { color: var(--read-accent, #3b8a04); font-size: 0.9rem; }
.cs-words { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 0.45rem; }
.cs-word { display: flex; align-items: center; gap: 0.6rem; border: 1px solid var(--read-line, #dbe4ee); border-radius: 9px; padding: 0.45rem 0.65rem; background: #fff; }
/* 蒙文是竖排（.mn-run），列宽给窄了会被压成一条细缝 */
.cs-word__mn { color: var(--read-accent, #3b8a04); font-size: 1.05rem; min-width: 3rem; display: flex; justify-content: center; }
.cs-word__info { display: flex; align-items: baseline; gap: 0.3rem; flex-wrap: wrap; font-size: 0.78rem; }
.cs-word__info em { font-style: normal; font-size: 0.68rem; color: var(--read-muted, #6b7d8f); }
.cs-word__pos { font-size: 0.62rem; border: 1px solid var(--read-line, #dbe4ee); border-radius: 5px; padding: 0 0.25rem; color: var(--read-muted, #6b7d8f); }
.cs-text { margin: 0; font-size: 1.15rem; line-height: 1.8; color: var(--read-accent, #3b8a04); }

/* ── 评分 / 评论（P3） ─────────────────────────────── */
.cs-social {
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  padding: 1rem 1.15rem 1.15rem;
  background: rgb(255 255 255 / 0.97);
  border: 2px solid #e8eef5;
  border-radius: 20px;
  box-shadow: 0 10px 28px rgb(31 58 95 / 0.06);
}
.cs-rate { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
.cs-rate__avg { font-size: 1.5rem; font-weight: 500; color: var(--read-accent, #3b8a04); }
.cs-rate__stars { display: inline-flex; gap: 0.1rem; }
.cs-star { border: 0; background: none; padding: 0 0.05rem; font-size: 1.15rem; line-height: 1; color: #d7dee7; cursor: pointer; }
.cs-star.is-on { color: #f0a92b; }
.cs-star:disabled { cursor: default; }
.cs-rate__n { font-size: 0.72rem; color: var(--read-muted, #6b7d8f); }
.cs-rate__tip { font-size: 0.7rem; color: var(--read-accent, #3b8a04); }
.cs-comments { display: flex; flex-direction: column; gap: 0.5rem; }
.cs-comments__head { margin: 0; font-size: 0.78rem; color: var(--read-text, #24313d); }
.cs-comment-form { display: flex; gap: 0.4rem; align-items: flex-start; }
.cs-comment-form textarea {
  flex: 1;
  min-height: 2.6rem;
  resize: vertical;
  border: 1px solid var(--read-line, #dbe4ee);
  border-radius: 10px;
  padding: 0.4rem 0.55rem;
  font-size: 0.78rem;
  font-family: inherit;
  line-height: 1.6;
}
.cs-comment-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.55rem; }
.cs-comment { display: flex; gap: 0.45rem; align-items: flex-start; }
.cs-comment__body { flex: 1; min-width: 0; }
.cs-comment__meta { margin: 0 0 0.1rem; display: flex; align-items: baseline; gap: 0.4rem; font-size: 0.68rem; color: var(--read-muted, #6b7d8f); }
.cs-comment__meta b { font-size: 0.74rem; color: var(--read-text, #24313d); font-weight: 500; }
.cs-comment__del { border: 0; background: none; padding: 0; font-size: 0.66rem; color: #b4443a; cursor: pointer; }
.cs-comment__text { margin: 0; font-size: 0.78rem; line-height: 1.65; color: var(--read-text, #24313d); white-space: pre-wrap; word-break: break-word; }
</style>
