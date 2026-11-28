<script setup lang="ts">
/**
 * 「公共资源」里的公开课程（P4.31）。
 *
 * 和词本 / 语法册的列表同一套：左栏来源 / 学段 / 排序 / 作者，右侧卡片，可预览。
 * 唯一不同是预览内容 —— 课程预览看的是**目录**（单元 → 课）和第一课的几个词，
 * 不是逐条词表：一册课几百个词，全列出来没人看得完。
 *
 * 收藏 = 复制快照成自己的一册私有课（服务端建副本 + 前端立刻落本机），
 * 所以点完就能去「教科书学习」里直接学，不用再下载一次。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ApiError } from '@/api/client'
import {
  favoritePublicCourse,
  getPublicCourse,
  getPublicCourseFacets,
  listPublicCourses,
  searchPublicCourses,
  unfavoritePublicCourse,
  type CourseSearchGroup,
  type PublicSort,
} from '@/api/public'
import { useCoursesStore } from '@/stores/courses'
import AutoAvatar from '@/components/AutoAvatar.vue'
import MnColumns from '@/components/MnColumns.vue'
import MnText from '@/components/MnText.vue'
import type { PublicCourse, PublicCourseFacets } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()
const courses = useCoursesStore()

const PAGE = 12
type SourceFilter = 'all' | 'mine' | 'favorited'

const q = ref('')
const sort = ref<PublicSort>('new')
const source = ref<SourceFilter>('all')
const stage = ref('')
const authorId = ref<number | null>(null)

const items = ref<PublicCourse[]>([])
const total = ref(0)
const hasMore = ref(false)
const loading = ref(false)
const error = ref('')
const favoriting = ref<number | null>(null)
const facets = ref<PublicCourseFacets | null>(null)

/** 展开预览：直接拿列表里已经切好的 outline / previewWords，不再拉整份 */
const expandedId = ref<number | null>(null)
const fullOutline = ref<{ unit: string; lesson: string; words: number }[]>([])
const fullLoading = ref(false)

const authors = computed(() => facets.value?.authors ?? [])
const stages = computed(() => (facets.value?.stages ?? []).filter((s) => s.count > 0))
const totals = computed(() => facets.value?.totals ?? { all: 0, mine: 0, favorited: 0 })
const activeAuthor = computed(() => authors.value.find((a) => a.id === authorId.value) ?? null)
const filtering = computed(
  () => Boolean(authorId.value || stage.value || q.value.trim() || source.value !== 'all')
)

let seq = 0
async function load(reset = true) {
  const my = ++seq
  loading.value = true
  error.value = ''
  try {
    const res = await listPublicCourses({
      q: q.value,
      sort: sort.value,
      stage: stage.value || undefined,
      author: authorId.value ?? undefined,
      mine: source.value === 'mine',
      favorited: source.value === 'favorited',
      limit: PAGE,
      offset: reset ? 0 : items.value.length,
    })
    if (my !== seq) return
    items.value = reset ? res.items : [...items.value, ...res.items]
    total.value = res.total
    hasMore.value = res.hasMore
  } catch (err) {
    if (my !== seq) return
    error.value = err instanceof ApiError ? err.message : '加载失败'
  } finally {
    if (my === seq) loading.value = false
  }
}

async function loadFacets() {
  try {
    facets.value = await getPublicCourseFacets()
  } catch {
    /* 计数失败不挡列表 */
  }
}

let timer: ReturnType<typeof setTimeout> | undefined
watch([q], () => {
  clearTimeout(timer)
  timer = setTimeout(() => {
    void load()
    void searchContent(q.value)
  }, 300)
})
watch([sort, source, stage, authorId], () => void load())

/* ── 内容检索（P3）──────────────────────────────────────────────
   列表那个 q 只搜标题/说明；这里额外搜"哪一课讲过这个词"。
   命中来自服务端发布时摊平的索引，所以只含线上那一版。 */
const hitGroups = ref<CourseSearchGroup[]>([])
const hitTotal = ref(0)
const hitLoading = ref(false)
const hitOpen = ref(true)
let hitSeq = 0

async function searchContent(text: string) {
  const word = text.trim()
  const mine = ++hitSeq
  if (word.length < 2) {
    hitGroups.value = []
    hitTotal.value = 0
    return
  }
  hitLoading.value = true
  try {
    const res = await searchPublicCourses(word, 8)
    if (mine !== hitSeq) return
    hitGroups.value = res.groups
    hitTotal.value = res.total
  } catch {
    if (mine !== hitSeq) return
    hitGroups.value = []
    hitTotal.value = 0
  } finally {
    if (mine === hitSeq) hitLoading.value = false
  }
}

/** 内容命中直接跳到那一册的分享页（只读，能翻到那一课） */
function openHitBook(item: PublicCourse) {
  if (!item.shareCode) {
    emit('toast', 'warn', '这册课还没有分享码，先在列表里打开看目录')
    return
  }
  window.open(`/c/${item.shareCode}`, '_blank', 'noopener')
}

function pickSource(next: SourceFilter) {
  source.value = next
  authorId.value = null
}
function pickStage(next: string) {
  stage.value = stage.value === next ? '' : next
}
function pickAuthor(next: number | null) {
  authorId.value = next
}
function setSort(next: PublicSort) {
  sort.value = next
}
function clearFilters() {
  q.value = ''
  stage.value = ''
  source.value = 'all'
  authorId.value = null
}

async function togglePreview(item: PublicCourse) {
  if (expandedId.value === item.id) {
    expandedId.value = null
    return
  }
  expandedId.value = item.id
  fullOutline.value = item.outline
  /* 卡片上只带了前 6 条，展开时再取整份目录（不取正文，省流量） */
  fullLoading.value = true
  try {
    const res = await getPublicCourse(item.id)
    const units = res.payload?.units ?? []
    fullOutline.value = units.flatMap((u) =>
      (u.lessons ?? []).map((l) => ({ unit: u.title, lesson: l.title, words: l.words?.length ?? 0 }))
    )
  } catch {
    /* 拉不到就显示摘要那 6 条，不影响其它操作 */
  } finally {
    fullLoading.value = false
  }
}

async function favorite(item: PublicCourse) {
  if (favoriting.value !== null) return
  favoriting.value = item.id
  try {
    const res = await favoritePublicCourse(item.id)
    /* 服务端已建好云端副本；这里把 payload 直接落到本机，点完就能学 */
    courses.adoptFavorite(res.payload, { id: res.ownBook.id, revision: 1 }, item.id)
    await courses.load()
    items.value = items.value.map((b) =>
      b.id === item.id ? { ...b, favorited: true, ownBookId: res.ownBook.id, favoriteCount: b.favoriteCount + 1 } : b
    )
    void loadFacets()
    emit('toast', 'ok', `已收藏「${res.ownBook.title}」，去「教科书学习」里就能学`)
  } catch (err) {
    const text = err instanceof ApiError ? err.message : '收藏失败'
    emit('toast', err instanceof ApiError && err.status === 409 ? 'warn' : 'err', text)
  } finally {
    favoriting.value = null
  }
}

async function cancelFavorite(item: PublicCourse) {
  if (!window.confirm('取消收藏？\n\n你本地那份课程会保留（想删就去「教科书学习」里删）。')) return
  try {
    await unfavoritePublicCourse(item.id)
    items.value = items.value.map((b) =>
      b.id === item.id
        ? { ...b, favorited: false, ownBookId: null, favoriteCount: Math.max(0, b.favoriteCount - 1) }
        : b
    )
    void loadFacets()
    emit('toast', 'ok', '已取消收藏（本地那份还在）')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '取消收藏失败')
  }
}

async function copyShareCode(item: PublicCourse) {
  if (!item.shareCode) {
    emit('toast', 'warn', '这册课还没有分享码（作者打开「公开 / 分享」时会生成）')
    return
  }
  try {
    await navigator.clipboard.writeText(item.shareCode)
    emit('toast', 'ok', '分享码已复制')
  } catch {
    window.prompt('浏览器不让自动复制，请手动复制：', item.shareCode)
  }
}

function openSharePage(item: PublicCourse) {
  if (!item.shareCode) return copyShareCode(item)
  window.open(`/c/${item.shareCode}`, '_blank', 'noopener')
}

onMounted(() => {
  void load()
  void loadFacets()
})
onBeforeUnmount(() => clearTimeout(timer))
/** 登录态变化（比如刚登录）时刷新"我发布的/我收藏的"计数 */
watch(
  () => facets.value?.loggedIn,
  () => void loadFacets()
)
</script>

<template>
  <div class="pc">
    <aside class="pc-nav">
      <p class="pc-nav__title"><T>来源</T></p>
      <div class="pc-group">
        <button type="button" class="pc-cat" :class="{ 'is-on': source === 'all' }" @click="pickSource('all')">
          <span class="pc-cat__label"><T>全部公开</T></span>
          <span class="pc-cat__n">{{ totals.all }}</span>
        </button>
        <template v-if="facets?.loggedIn">
          <button type="button" class="pc-cat" :class="{ 'is-on': source === 'mine' }" @click="pickSource('mine')">
            <span class="pc-cat__label"><T>我发布的</T></span>
            <span class="pc-cat__n">{{ totals.mine }}</span>
          </button>
          <button
            type="button"
            class="pc-cat"
            :class="{ 'is-on': source === 'favorited' }"
            @click="pickSource('favorited')"
          >
            <span class="pc-cat__label"><T>我收藏的</T></span>
            <span class="pc-cat__n">{{ totals.favorited }}</span>
          </button>
        </template>
      </div>

      <template v-if="stages.length">
        <p class="pc-nav__title"><T>学段</T></p>
        <div class="pc-group">
          <button
            v-for="s in stages"
            :key="s.key"
            type="button"
            class="pc-cat"
            :class="{ 'is-on': stage === s.key }"
            @click="pickStage(s.key)"
          >
            <span class="pc-cat__label"><T :k="s.key" /></span>
            <span class="pc-cat__n">{{ s.count }}</span>
          </button>
        </div>
      </template>

      <p class="pc-nav__title"><T>排序</T></p>
      <div class="pc-group">
        <button type="button" class="pc-cat" :class="{ 'is-on': sort === 'new' }" @click="setSort('new')">
          <span class="pc-cat__label"><T>最新</T></span>
          <span class="pc-cat__n">NEW</span>
        </button>
        <button type="button" class="pc-cat" :class="{ 'is-on': sort === 'hot' }" @click="setSort('hot')">
          <span class="pc-cat__label"><T>最热</T></span>
          <span class="pc-cat__n">HOT</span>
        </button>
      </div>

      <template v-if="authors.length">
        <p class="pc-nav__title"><T>作者</T></p>
        <div class="pc-group">
          <button type="button" class="pc-cat" :class="{ 'is-on': authorId === null }" @click="pickAuthor(null)">
            <span class="pc-cat__label"><T>全部作者</T></span>
            <span class="pc-cat__n">{{ authors.length }}</span>
          </button>
          <button
            v-for="a in authors"
            :key="a.id"
            type="button"
            class="pc-cat pc-cat--author"
            :class="{ 'is-on': authorId === a.id }"
            @click="pickAuthor(a.id)"
          >
            <AutoAvatar :name="a.displayName" :value="a.avatar" :size="20" />
            <span class="pc-cat__label">{{ a.displayName }}</span>
            <span class="pc-cat__n">{{ a.count }}</span>
          </button>
        </div>
      </template>
    </aside>

    <section class="pc-main">
      <div class="pc__bar">
        <input v-model="q" class="pc__search" data-dir="off" :placeholder="t('搜公开课程的标题 / 说明…')" />
        <span class="pc__count">{{ total }}<T>册</T></span>
        <button v-if="filtering" type="button" class="pc-btn" @click="clearFilters"><T>清除筛选</T></button>
      </div>

      <p v-if="filtering && !error" class="pc__active">
        <span v-if="source === 'mine'"><T>我发布的</T></span>
        <span v-if="source === 'favorited'"><T>我收藏的</T></span>
        <span v-if="stage">学段：{{ stage }}</span>
        <span v-if="activeAuthor">作者：{{ activeAuthor.displayName }}</span>
        <span v-if="q.trim()">关键词：{{ q.trim() }}</span>
      </p>

      <!-- 内容命中：搜的是"课里的词"，和上面的册列表分开显示 -->
      <section v-if="q.trim().length >= 2 && (hitLoading || hitTotal > 0)" class="pc-hits">
        <button type="button" class="pc-hits__head" @click="hitOpen = !hitOpen">
          <span class="pc-hits__title">
            <T>课程内容里也找到</T> {{ hitTotal }} <T>处</T>
            <span v-if="hitLoading" class="pc-hits__load">·</span>
          </span>
          <span class="pc-hits__toggle">{{ t(hitOpen ? '收起' : '展开') }}</span>
        </button>
        <ul v-if="hitOpen" class="pc-hits__list">
          <li v-for="g in hitGroups" :key="g.book.id" class="pc-hit">
            <p class="pc-hit__book">
              <button type="button" class="pc__link" @click="openHitBook(g.book)">{{ g.book.title }}</button>
              <span class="pc-hit__n">{{ g.hitCount }} <T>处</T></span>
            </p>
            <ul class="pc-hit__lessons">
              <li v-for="(h, i) in g.hits" :key="i">
                <span class="pc-hit__lesson">{{ h.lessonTitle }}</span>
                <span class="pc-hit__words">
                  <span v-for="(w, j) in h.words" :key="j" class="pc-hit__word">
                    <span class="pc-hit__mn"><MnText :text="w.text" /></span>
                    <em>{{ w.meaning }}</em>
                  </span>
                </span>
              </li>
            </ul>
          </li>
        </ul>
      </section>

      <p v-if="error" class="pc__note pc__note--err">{{ error }}</p>
      <p v-else-if="loading && items.length === 0" class="pc__note"><T>加载中…</T></p>
      <p v-else-if="items.length === 0" class="pc__note">
        <template v-if="filtering">
          <T>这个筛选下没有课程。</T>
          <button type="button" class="pc__link" @click="clearFilters"><T>清除筛选</T></button>
        </template>
        <template v-else>
          <T>还没有公开课程 —— 在「教科书学习」里选一册，点「公开 / 分享」，过审后别人就能在这里收藏。</T>
        </template>
      </p>

      <ul v-else class="pc__list">
        <li v-for="b in items" :key="b.id" class="pc-card">
          <div class="pc-card__head">
            <AutoAvatar :name="b.author.displayName" :value="b.author.avatar" :size="34" />
            <div class="pc-card__main">
              <p class="pc-card__name">
                {{ b.title }}
                <span v-if="b.isSystem" class="pc-card__sys"><T>官方</T></span>
              </p>
              <p class="pc-card__meta">
                <template v-if="b.stage">{{ b.stage }}<template v-if="b.volumeNo"> · {{ b.volumeNo }}</template> · </template>
                {{ b.lessonCount }}<T>课</T> · {{ b.wordCount }}<T>词</T> ·
                来自 {{ b.author.displayName }}
                <template v-if="b.favoriteCount > 0"> · ★ {{ b.favoriteCount }}<T>人收藏</T></template>
                <template v-if="b.mine"> <T>· 我发的</T></template>
              </p>
              <p v-if="b.titleMn" class="pc-card__mn"><MnColumns :text="b.titleMn" /></p>
            </div>
            <div class="pc-card__ops">
              <button type="button" class="pc-btn" @click="togglePreview(b)">
                {{ t(expandedId === b.id ? '收起' : '目录') }}
              </button>
              <button type="button" class="pc-btn" @click="openSharePage(b)"><T>分享页</T></button>
              <button v-if="b.mine" type="button" class="pc-btn" disabled><T>我发的</T></button>
              <button v-else-if="b.favorited" type="button" class="pc-btn pc-btn--on" @click="cancelFavorite(b)">
                <T>已收藏 ✓</T>
              </button>
              <button
                v-else
                type="button"
                class="pc-btn pc-btn--fav"
                :disabled="favoriting === b.id"
                @click="favorite(b)"
              >{{ t(favoriting === b.id ? '收藏中…' : '收藏') }}</button>
            </div>
          </div>

          <p v-if="b.description" class="pc-card__desc">{{ b.description }}</p>

          <div v-if="expandedId === b.id" class="pc-card__preview">
            <p class="pc-card__outline-head">
              <T>目录</T>
              <span v-if="fullLoading"><T>· 加载中…</T></span>
            </p>
            <ol class="pc-outline">
              <li v-for="(o, i) in fullOutline" :key="i">
                <span class="pc-outline__unit">{{ o.unit }}</span>
                <span class="pc-outline__lesson">{{ o.lesson }}</span>
                <span class="pc-outline__n">{{ o.words }} <T>词</T></span>
              </li>
            </ol>
            <template v-if="b.previewWords.length">
              <p class="pc-card__outline-head"><T>第一课的词</T></p>
              <ul class="pc-words">
                <li v-for="(w, i) in b.previewWords" :key="i">
                  <span class="pc-words__mn"><MnText :text="w.text" /></span>
                  <span class="pc-words__mean">{{ w.meaning }}</span>
                  <span v-if="w.phonetic" class="pc-words__ph">{{ w.phonetic }}</span>
                </li>
              </ul>
            </template>
            <p class="pc__note">
              <T>收藏后就是你自己的课程：可以改、可以加词、也能再公开。学完的进度只在你本机。</T>
            </p>
          </div>
        </li>
      </ul>

      <div class="pc__more">
        <button v-if="hasMore" type="button" class="pc-btn" :disabled="loading" @click="load(false)">
          {{ t(loading ? '加载中…' : '加载更多') }}
        </button>
        <span v-else-if="items.length > 0" class="pc__note">没有更多了（共 {{ total }}<T>册</T>）</span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.pc { display: grid; grid-template-columns: minmax(min(100%, 11rem), 14rem) minmax(0, 1fr); gap: 1.2rem; align-items: start; min-height: 0; }
.pc-nav { display: flex; flex-direction: column; gap: 0.25rem; min-width: 0; }
.pc-nav__title { margin: 0.55rem 0 0.2rem; font-size: 0.64rem; letter-spacing: 0.2em; color: var(--read-muted, #6b7d8f); }
.pc-group { display: flex; flex-direction: column; gap: 0.12rem; }
.pc-cat {
  display: flex; align-items: center; gap: 0.35rem; width: 100%;
  border: 1px solid transparent; background: none; border-radius: 7px;
  padding: 0.28rem 0.4rem; cursor: pointer; color: var(--read-text, #24313d); font-size: 0.76rem; text-align: left;
}
.pc-cat:hover { background: color-mix(in srgb, var(--read-accent, #3b8a04) 6%, transparent); }
.pc-cat.is-on { background: color-mix(in srgb, var(--read-accent, #3b8a04) 12%, transparent); color: var(--read-accent, #3b8a04); }
.pc-cat__label { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-cat__n { font-size: 0.64rem; color: var(--read-muted, #6b7d8f); }
.pc-cat--author { gap: 0.3rem; }

.pc-main { display: flex; flex-direction: column; gap: 0.55rem; min-width: 0; }
.pc__bar { display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap; }
.pc__search { flex: 1; min-width: 8rem; border: 1px solid var(--read-line, #dbe4ee); background: var(--read-panel, #fff); color: var(--read-text, #24313d); border-radius: 8px; padding: 0.34rem 0.55rem; font-size: 0.78rem; }
.pc__count { font-size: 0.72rem; color: var(--read-muted, #6b7d8f); }
.pc__active { margin: 0; display: flex; gap: 0.6rem; flex-wrap: wrap; font-size: 0.7rem; color: var(--read-muted, #6b7d8f); }
.pc__note { margin: 0; font-size: 0.74rem; line-height: 1.7; color: var(--read-muted, #6b7d8f); }
.pc__note--err { color: #b4443a; }

/* ── 内容命中（P3） ─────────────────────────────────── */
.pc-hits {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 0.55rem 0.7rem 0.65rem;
  border: 1px dashed var(--read-line, #dbe4ee);
  border-radius: 12px;
  background: color-mix(in srgb, var(--read-accent, #3b8a04) 4%, transparent);
}
.pc-hits__head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; border: 0; background: none; padding: 0; cursor: pointer; width: 100%; }
.pc-hits__title { font-size: 0.76rem; color: var(--read-text, #24313d); }
.pc-hits__load { color: var(--read-accent, #3b8a04); }
.pc-hits__toggle { font-size: 0.68rem; color: var(--read-accent, #3b8a04); }
.pc-hits__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.4rem; }
.pc-hit { display: flex; flex-direction: column; gap: 0.15rem; }
.pc-hit__book { margin: 0; display: flex; align-items: baseline; gap: 0.4rem; }
.pc-hit__n { font-size: 0.64rem; color: var(--read-muted, #6b7d8f); }
.pc-hit__lessons { list-style: none; margin: 0; padding: 0 0 0 0.5rem; display: flex; flex-direction: column; gap: 0.15rem; }
.pc-hit__lessons > li { display: flex; align-items: baseline; gap: 0.45rem; flex-wrap: wrap; font-size: 0.7rem; }
.pc-hit__lesson { color: var(--read-muted, #6b7d8f); }
.pc-hit__words { display: flex; gap: 0.5rem; flex-wrap: wrap; }
.pc-hit__word { display: inline-flex; align-items: center; gap: 0.22rem; }
.pc-hit__word em { font-style: normal; color: var(--read-text, #24313d); }
.pc-hit__mn { color: var(--read-accent, #3b8a04); font-size: 0.86rem; }
.pc__link { border: 0; background: none; color: var(--read-accent, #3b8a04); cursor: pointer; font-size: inherit; text-decoration: underline; }
.pc__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.6rem; }
.pc-card { border: 1px solid var(--read-line, #dbe4ee); border-radius: 12px; background: var(--read-panel, #fff); padding: 0.7rem 0.8rem; display: flex; flex-direction: column; gap: 0.45rem; }
.pc-card__head { display: flex; align-items: flex-start; gap: 0.55rem; }
.pc-card__main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.15rem; }
.pc-card__name { margin: 0; font-size: 0.88rem; font-weight: 500; display: flex; align-items: center; gap: 0.35rem; }
.pc-card__sys { font-size: 0.6rem; border: 1px solid var(--read-line, #dbe4ee); border-radius: 5px; padding: 0 0.25rem; color: var(--read-muted, #6b7d8f); }
.pc-card__meta { margin: 0; font-size: 0.7rem; color: var(--read-muted, #6b7d8f); }
.pc-card__mn { margin: 0.1rem 0 0; font-size: 0.78rem; line-height: 1.3; color: var(--read-accent, #3b8a04); }
.pc-card__ops { display: flex; gap: 0.25rem; flex-wrap: wrap; justify-content: flex-end; }
.pc-card__desc { margin: 0; font-size: 0.76rem; line-height: 1.7; color: var(--read-text, #24313d); }
.pc-card__preview { border-top: 1px dashed var(--read-line, #dbe4ee); padding-top: 0.5rem; display: flex; flex-direction: column; gap: 0.35rem; }
.pc-card__outline-head { margin: 0; font-size: 0.7rem; color: var(--read-muted, #6b7d8f); }
.pc-outline { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.12rem; max-height: 16rem; overflow: auto; }
.pc-outline li { display: grid; grid-template-columns: 8rem 1fr auto; gap: 0.4rem; font-size: 0.74rem; padding: 0.1rem 0; }
.pc-outline__unit { color: var(--read-muted, #6b7d8f); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-outline__n { color: var(--read-muted, #6b7d8f); font-size: 0.68rem; }
.pc-words { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 0.4rem; }
.pc-words li { display: flex; align-items: baseline; gap: 0.25rem; border: 1px solid var(--read-line, #dbe4ee); border-radius: 7px; padding: 0.15rem 0.4rem; font-size: 0.74rem; }
.pc-words__mn { color: var(--read-accent, #3b8a04); }
.pc-words__ph { font-size: 0.64rem; color: var(--read-muted, #6b7d8f); }
.pc__more { display: flex; justify-content: center; padding: 0.3rem 0 0.6rem; }
.pc-btn { border: 1px solid var(--read-line, #dbe4ee); background: var(--read-panel, #fff); color: var(--read-text, #24313d); border-radius: 7px; padding: 0.24rem 0.5rem; font-size: 0.72rem; cursor: pointer; white-space: nowrap; }
.pc-btn:hover:not(:disabled) { border-color: var(--read-accent, #3b8a04); }
.pc-btn:disabled { opacity: 0.5; cursor: default; }
.pc-btn--on { border-color: var(--read-accent, #3b8a04); color: var(--read-accent, #3b8a04); }
.pc-btn--fav { background: var(--read-accent, #3b8a04); border-color: var(--read-accent, #3b8a04); color: #fff; }
@media (max-width: 720px) {
  .pc { grid-template-columns: 1fr; }
  .pc-nav { flex-direction: row; flex-wrap: wrap; gap: 0.3rem; }
  .pc-nav__title { width: 100%; margin: 0.2rem 0 0; }
  .pc-group { flex-direction: row; flex-wrap: wrap; }
  .pc-cat { width: auto; }
}
</style>
