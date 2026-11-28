<script setup lang="ts">
/**
 * 「公共资源」面板：大家公开出来的单词本，可以预览、复制分享码、一键收藏成自己的。
 *
 * 布局（P4 改版）：左侧分类栏 / 右侧卡片列表。
 *   左栏四个维度，可以叠加 —— 分类 × 来源 × 作者，排序单独作用：
 *     · 分类：语法类别（后端枚举，'none' = 未分类）
 *     · 来源：全部 / 我发布的 / 我收藏的（未登录时不显示这一组）
 *     · 排序：最新 / 最热
 *     · 作者：点某个人只看他的本子
 *   计数来自 `GET /api/public/facets`，按**全量**算 —— 如果在当前页 12 条里
 *   现场 group by，第一页只会显示一个作者，数字是假的。
 *
 * 其它约定不变：
 *   · 只显示"过审 + public"的本子（后端过滤）；
 *   · 收藏 = 复制一份到自己名下（快照），作者之后改/删都不影响你；
 *   · 收藏后自动把副本设成「词库」面板里当前打开的那本；
 *   · `.mini-btn` 是 MainView 的 scoped 样式，作用不到组件内部，所以自带 .pub-btn。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ApiError } from '@/api/client'
import {
  favoritePublicBook,
  getPublicBook,
  getPublicFacets,
  listPublicBooks,
  unfavoritePublicBook,
  type PublicSort,
} from '@/api/public'
import { BOOK_CATEGORIES } from '@/data/bookCategories'
import { groupCode } from '@/composables/useShareCode'
import { useWordbooksStore } from '@/stores/wordbooks'
import AutoAvatar from '@/components/AutoAvatar.vue'
import MnText from '@/components/MnText.vue'
import PublicGrammarPanel from '@/components/PublicGrammarPanel.vue'
import PublicCoursePanel from '@/components/PublicCoursePanel.vue'
import type { BookCategory, PublicBook, PublicEntry, PublicFacets } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()
const wordbooks = useWordbooksStore()

/** 这个面板现在有三种内容：别人的单词本 / 语法册（P4.10）/ 课程（P4.31） */
type TabKey = 'books' | 'grammar' | 'course'
const TAB_KEYS: TabKey[] = ['books', 'grammar', 'course']
const view = ref<TabKey>('books')

/* 页签跟着地址栏走（?panel=resources&tab=course）：
   主页汇总块、别人发来的链接都能直接落到对应的那一栏，
   在这里切换页签也写回地址栏 —— 刷新、转发都停在同一个页签。 */
const route = useRoute()
const router = useRouter()
const tabOf = (v: unknown): TabKey | null =>
  typeof v === 'string' && (TAB_KEYS as string[]).includes(v) ? (v as TabKey) : null

const PAGE = 12
const PREVIEW_N = 5

/** '' = 全部分类；'none' = 只看未分类 */
type CatFilter = BookCategory | 'none' | ''
type SourceFilter = 'all' | 'mine' | 'favorited'

const q = ref('')
const sort = ref<PublicSort>('new')
const cat = ref<CatFilter>('')
const source = ref<SourceFilter>('all')
const authorId = ref<number | null>(null)

const items = ref<PublicBook[]>([])
const total = ref(0)
const hasMore = ref(false)
const loading = ref(false)
const error = ref('')
const favoriting = ref<number | null>(null)
const facets = ref<PublicFacets | null>(null)

const expandedId = ref<number | null>(null)
const previewEntries = ref<PublicEntry[]>([])
const previewLoading = ref(false)

/* ── 左栏数据 ─────────────────────────────────────────── */
const categories = computed(() => facets.value?.categories ?? [])
const authors = computed(() => facets.value?.authors ?? [])
const totals = computed(() => facets.value?.totals ?? { all: 0, uncategorized: 0, mine: 0, favorited: 0 })
const activeAuthor = computed(() => authors.value.find((a) => a.id === authorId.value) ?? null)

/** 有没有任何筛选（决定空状态要不要给"清除筛选"） */
const filtering = computed(
  () => Boolean(cat.value || authorId.value || q.value.trim() || source.value !== 'all')
)

const catLabel = (key: BookCategory | '') => BOOK_CATEGORIES.find((c) => c.key === key)?.label ?? ''

async function load(reset = false) {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const offset = reset ? 0 : items.value.length
    const res = await listPublicBooks({
      q: q.value,
      sort: sort.value,
      category: cat.value || undefined,
      author: authorId.value ?? undefined,
      mine: source.value === 'mine',
      favorited: source.value === 'favorited',
      limit: PAGE,
      offset,
    })
    items.value = reset ? res.items : [...items.value, ...res.items]
    total.value = res.total
    hasMore.value = res.hasMore
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : '拉取公共词本失败'
  } finally {
    loading.value = false
  }
}

/** 计数失败不该挡住列表：静默保留上一次的数字 */
async function loadFacets() {
  try {
    facets.value = await getPublicFacets()
  } catch {
    /* ignore */
  }
}

function reload() {
  expandedId.value = null
  void load(true)
}

function loadMore() {
  void load(false)
}

/* ── 筛选操作 ─────────────────────────────────────────── */
function pickCat(next: CatFilter) {
  if (cat.value === next) return
  cat.value = next
  reload()
}

function pickSource(next: SourceFilter) {
  if (source.value === next) return
  source.value = next
  reload()
}

function pickAuthor(next: number | null) {
  if (authorId.value === next) return
  authorId.value = next
  reload()
}

function setSort(next: PublicSort) {
  if (sort.value === next) return
  sort.value = next
  reload()
}

function clearFilters() {
  q.value = ''
  cat.value = ''
  source.value = 'all'
  authorId.value = null
  reload()
}

let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(q, () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => reload(), 300)
})
onBeforeUnmount(() => clearTimeout(searchTimer))

onMounted(() => {
  const wanted = tabOf(route.query.tab)
  if (wanted) view.value = wanted
  void load(true)
  void loadFacets()
})

watch(
  () => route.query.tab,
  (v) => {
    const wanted = tabOf(v)
    if (wanted && wanted !== view.value) view.value = wanted
  }
)

watch(view, (v) => {
  /* 只在面板真的在地址栏里时才写 tab：否则会把别的面板里的浏览状态也塞进 URL */
  if (route.query.panel !== 'resources' || route.query.tab === v) return
  void router.replace({ query: { ...route.query, tab: v } })
})

/** 预览前几条 —— 先看清楚再收藏，别盲收 */
async function togglePreview(book: PublicBook) {
  if (expandedId.value === book.id) {
    expandedId.value = null
    return
  }
  expandedId.value = book.id
  previewEntries.value = []
  previewLoading.value = true
  try {
    const res = await getPublicBook(book.id, PREVIEW_N)
    previewEntries.value = res.entries
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '预览失败')
    expandedId.value = null
  } finally {
    previewLoading.value = false
  }
}

/** 就地更新某一条的收藏状态（不用整页刷新） */
function applyFavorite(id: number, favorited: boolean, ownBookId: number | null, favoriteCount: number) {
  items.value = items.value.map((b) => (b.id === id ? { ...b, favorited, ownBookId, favoriteCount } : b))
}

async function favorite(book: PublicBook) {
  if (favoriting.value !== null) return
  favoriting.value = book.id
  try {
    const res = await favoritePublicBook(book.id)
    applyFavorite(book.id, true, res.ownBook.id, res.book.favoriteCount)
    await wordbooks.loadBooks()
    await wordbooks.open(res.ownBook.id)
    void loadFacets()
    const tail = res.truncated > 0 ? `（这个本子超过 2000 条，只收了前 ${res.added} 条）` : ''
    emit('toast', 'ok', `已收藏到「${res.ownBook.name}」，共 ${res.added} 词${tail}`)
  } catch (err) {
    const text = err instanceof ApiError ? err.message : '收藏失败'
    emit('toast', err instanceof ApiError && err.status === 409 ? 'warn' : 'err', text)
  } finally {
    favoriting.value = null
  }
}

async function cancelFavorite(book: PublicBook) {
  const ownName = wordbooks.books.find((b) => b.id === book.ownBookId)?.name ?? '你词库里的副本'
  if (!window.confirm(`取消收藏「${book.name}」？\n\n「${ownName}」会保留在你的词库里（想一起删就去词库删）。`)) return
  try {
    await unfavoritePublicBook(book.id)
    applyFavorite(book.id, false, null, Math.max(0, book.favoriteCount - 1))
    void loadFacets()
    emit('toast', 'ok', '已取消收藏（副本还在你的词库里）')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '取消收藏失败')
  }
}

/** 复制分享码（卡片上的快捷入口，完整状态说明在词库的「分享」弹窗里） */
async function copyShareCode(book: PublicBook) {
  if (!book.shareCode) {
    emit('toast', 'warn', '这份本子还没有分享码（作者打开「分享」时会自动生成）')
    return
  }
  const text = groupCode(book.shareCode)
  try {
    await navigator.clipboard.writeText(text)
    emit('toast', 'ok', '分享码已复制')
  } catch {
    window.prompt('浏览器不让自动复制，请手动复制这个分享码：', text)
  }
}
</script>

<template>
  <div class="pub-wrap">
    <!-- 公共资源现在装两类内容：词本与语法册。各自有独立的左栏与列表，
         用一个 tab 切换，而不是硬合并成一种卡片 —— 两种卡片能做的操作不一样。 -->
    <div class="pub-tabs">
      <button type="button" class="pub-tab" :class="{ 'is-on': view === 'books' }" @click="view = 'books'">
        <T>单词本</T>
      </button>
      <button type="button" class="pub-tab" :class="{ 'is-on': view === 'grammar' }" @click="view = 'grammar'">
        <T>语法册</T>
      </button>
      <button type="button" class="pub-tab" :class="{ 'is-on': view === 'course' }" @click="view = 'course'">
        <T>课程</T>
      </button>
      <span class="pub-tabs__hint">
        {{
          t(
            view === 'books'
              ? '别人公开的词本，可预览、收藏成自己的'
              : view === 'grammar'
                ? '别人公开的语法册，可预览、收藏成自己的'
                : '别人公开的课程（整册课本），可看目录、收藏成自己的'
          )
        }}
      </span>
    </div>

    <div v-if="view === 'books'" class="pub">
    <!-- 左：分类 -->
    <aside class="pub-nav">
      <p class="pub-nav__title"><T>分类</T></p>
      <div class="pub-group">
        <button type="button" class="pub-cat" :class="{ 'is-on': cat === '' }" @click="pickCat('')">
          <span class="pub-cat__label"><T>全部公开</T></span>
          <span class="pub-cat__n">{{ totals.all }}</span>
        </button>
        <button
          v-for="c in categories"
          :key="c.key"
          type="button"
          class="pub-cat"
          :class="{ 'is-on': cat === c.key }"
          @click="pickCat(c.key)"
        >
          <span class="pub-cat__label">{{ c.label }}</span>
          <span class="pub-cat__n">{{ c.count }}</span>
        </button>
        <button
          v-if="totals.uncategorized > 0"
          type="button"
          class="pub-cat"
          :class="{ 'is-on': cat === 'none' }"
          @click="pickCat('none')"
        >
          <span class="pub-cat__label"><T>未分类</T></span>
          <span class="pub-cat__n">{{ totals.uncategorized }}</span>
        </button>
      </div>

      <!-- 来源：未登录时没有意义，直接不显示 -->
      <template v-if="facets?.loggedIn">
        <p class="pub-nav__title"><T>来源</T></p>
        <div class="pub-group">
          <button type="button" class="pub-cat" :class="{ 'is-on': source === 'all' }" @click="pickSource('all')">
            <span class="pub-cat__label"><T>全部</T></span>
            <span class="pub-cat__n">{{ totals.all }}</span>
          </button>
          <button type="button" class="pub-cat" :class="{ 'is-on': source === 'mine' }" @click="pickSource('mine')">
            <span class="pub-cat__label"><T>我发布的</T></span>
            <span class="pub-cat__n">{{ totals.mine }}</span>
          </button>
          <button
            type="button"
            class="pub-cat"
            :class="{ 'is-on': source === 'favorited' }"
            @click="pickSource('favorited')"
          >
            <span class="pub-cat__label"><T>我收藏的</T></span>
            <span class="pub-cat__n">{{ totals.favorited }}</span>
          </button>
        </div>
      </template>

      <p class="pub-nav__title"><T>排序</T></p>
      <div class="pub-group">
        <button type="button" class="pub-cat" :class="{ 'is-on': sort === 'new' }" @click="setSort('new')">
          <span class="pub-cat__label"><T>最新</T></span>
          <span class="pub-cat__n">NEW</span>
        </button>
        <button type="button" class="pub-cat" :class="{ 'is-on': sort === 'hot' }" @click="setSort('hot')">
          <span class="pub-cat__label"><T>最热</T></span>
          <span class="pub-cat__n">HOT</span>
        </button>
      </div>

      <template v-if="authors.length > 0">
        <p class="pub-nav__title"><T>作者</T></p>
        <div class="pub-group">
          <button type="button" class="pub-cat" :class="{ 'is-on': authorId === null }" @click="pickAuthor(null)">
            <span class="pub-cat__label"><T>全部作者</T></span>
            <span class="pub-cat__n">{{ authors.length }}</span>
          </button>
          <button
            v-for="a in authors"
            :key="a.id"
            type="button"
            class="pub-cat pub-cat--author"
            :class="{ 'is-on': authorId === a.id }"
            @click="pickAuthor(a.id)"
          >
            <AutoAvatar :name="a.displayName" :value="a.avatar" :size="20" />
            <span class="pub-cat__label">{{ a.displayName }}</span>
            <span class="pub-cat__n">{{ a.count }}</span>
          </button>
        </div>
      </template>
    </aside>

    <!-- 右：内容 -->
    <section class="pub-main">
      <div class="pub__bar">
        <input v-model="q" class="pub__search" data-dir="off" :placeholder="t('搜公开词本的标题 / 说明…')" />
        <span class="pub__count">{{ total }}<T>本</T></span>
        <button v-if="filtering" type="button" class="pub-btn" @click="clearFilters"><T>清除筛选</T></button>
      </div>

      <!-- 当前生效的筛选，给一眼睛能看懂的说明 -->
      <p v-if="filtering && !error" class="pub__active">
        <span v-if="cat">分类：{{ cat === 'none' ? '未分类' : catLabel(cat) }}</span>
        <span v-if="source === 'mine'"><T>我发布的</T></span>
        <span v-if="source === 'favorited'"><T>我收藏的</T></span>
        <span v-if="activeAuthor">作者：{{ activeAuthor.displayName }}</span>
        <span v-if="q.trim()">关键词：{{ q.trim() }}</span>
        <span>排序：{{ sort === 'new' ? '最新' : '最热' }}</span>
      </p>

      <p v-if="error" class="pub__note pub__note--err">{{ error }}</p>
      <p v-else-if="loading && items.length === 0" class="pub__note"><T>加载中…</T></p>
      <p v-else-if="items.length === 0" class="pub__note">
        <template v-if="filtering">
          <T>这个筛选下没有词本。</T><button type="button" class="pub__link" @click="clearFilters"><T>清除筛选</T></button> <T>试试全部。</T>
        </template>
        <template v-else>
          <T>还没有公开词本 —— 在「词库」里点某个本子的状态徽章，就能申请公开；通过后别人就能在这里收藏。</T>
        </template>
      </p>

      <ul v-else class="pub__list">
        <li v-for="b in items" :key="b.id" class="pub-card">
          <div class="pub-card__head">
            <AutoAvatar :name="b.author.displayName" :value="b.author.avatar" :size="34" />
            <div class="pub-card__main">
              <p class="pub-card__name">
                {{ b.name }}
                <span v-if="b.categoryLabel" class="pub-card__cat">{{ b.categoryLabel }}</span>
              </p>
              <p class="pub-card__meta">
                来自 {{ b.author.displayName }} · {{ b.entryCount }} 词
                <template v-if="!b.includeNotes"> <T>· 不含笔记</T></template>
                <template v-if="b.favoriteCount > 0"> · ★ {{ b.favoriteCount }}<T>人收藏</T></template>
                <template v-if="b.mine"> <T>· 我发的</T></template>
              </p>
            </div>
            <div class="pub-card__ops">
              <button type="button" class="pub-btn" @click="togglePreview(b)">
                {{ t(expandedId === b.id ? '收起' : '预览') }}
              </button>
              <button type="button" class="pub-btn" :title="t('复制分享码，对方在首页输码即可打开')" @click="copyShareCode(b)"><T>分享码</T></button>
              <button v-if="b.mine" type="button" class="pub-btn" disabled><T>我发的</T></button>
              <button v-else-if="b.favorited" type="button" class="pub-btn pub-btn--on" @click="cancelFavorite(b)">
                <T>已收藏 ✓</T>
              </button>
              <button
                v-else
                type="button"
                class="pub-btn pub-btn--fav"
                :disabled="favoriting === b.id"
                @click="favorite(b)"
              >{{ t(favoriting === b.id ? '收藏中…' : '收藏') }}</button>
            </div>
          </div>

          <p v-if="b.description" class="pub-card__desc">{{ b.description }}</p>

          <div v-if="expandedId === b.id" class="pub-card__preview">
            <p v-if="previewLoading" class="pub__note"><T>加载中…</T></p>
            <template v-else>
              <ul>
                <li v-for="e in previewEntries" :key="e.id">
                  <span class="pub-card__text"><MnText :text="e.text" /></span>
                  <span v-if="e.phonetic" class="pub-card__phon">/{{ e.phonetic }}/</span>
                  <span v-if="e.meaning" class="pub-card__meaning"><MnText :text="e.meaning" /></span>
                  <span v-if="e.note" class="pub-card__note">笔记：{{ e.note }}</span>
                </li>
              </ul>
              <p class="pub__note">
                这是前 {{ previewEntries.length }}<T>条</T><template v-if="b.entryCount > previewEntries.length">（共 {{ b.entryCount }} 词）</template><T>；
                收藏后就是你自己的本子，可以随便改。</T>
              </p>
            </template>
          </div>
        </li>
      </ul>

      <div class="pub__more">
        <button v-if="hasMore" type="button" class="pub-btn" :disabled="loading" @click="loadMore">
          {{ t(loading ? '加载中…' : '加载更多') }}
        </button>
        <span v-else-if="items.length > 0" class="pub__note">没有更多了（共 {{ total }}<T>本</T>）</span>
      </div>
    </section>
    </div>

    <PublicGrammarPanel v-else-if="view === 'grammar'" @toast="(kind, text) => emit('toast', kind, text)" />
    <PublicCoursePanel v-else @toast="(kind, text) => emit('toast', kind, text)" />
  </div>
</template>

<style scoped>
.pub-wrap {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  min-height: 0;
}
.pub-tabs {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  padding-bottom: 0.5rem;
  border-bottom: 1px dashed #e2ecdb;
}
.pub-tab {
  padding: 0.34rem 0.85rem;
  border: 1px solid transparent;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.55);
  font-size: 0.8rem;
  color: #5b6b7b;
  cursor: pointer;
}
.pub-tab:hover {
  background: #fff;
  border-color: var(--brand-accent-line, #dbe9c9);
}
.pub-tab.is-on {
  background: var(--brand-accent-soft, #f0fbe4);
  border-color: var(--brand-accent-lift, #a5ed6e);
  color: var(--brand-accent-ink, #3f8f02);
}
.pub-tabs__hint {
  margin-left: auto;
  font-size: 0.68rem;
  color: #a8b6c4;
}

/* 左窄右宽，和词库 / 语法库同一套比例 */
.pub {
  display: grid;
  grid-template-columns: minmax(min(100%, 12rem), 15.5rem) minmax(0, 1fr);
  gap: 1.2rem;
  align-items: start;
  min-height: 0;
}

/* ── 左栏 ─────────────────────────────────────────────── */
.pub-nav {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 0;
}
.pub-nav__title {
  margin: 0.55rem 0 0.2rem;
  font-size: 0.64rem;
  letter-spacing: 0.2em;
  color: #a8b6c4;
}
.pub-nav__title:first-child {
  margin-top: 0;
}
.pub-group {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.pub-cat {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.42rem 0.55rem;
  border: 1px solid transparent;
  border-radius: 10px;
  background: rgb(255 255 255 / 0.5);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.pub-cat:hover {
  background: rgb(255 255 255 / 0.92);
  border-color: var(--brand-accent-line, #dbe9c9);
}
.pub-cat.is-on {
  background: var(--brand-accent-soft, #f0fbe4);
  border-color: var(--brand-accent-lift, #a5ed6e);
  box-shadow: inset 3px 0 0 var(--brand-accent, #58cc02);
}
.pub-cat__label {
  flex: 1;
  min-width: 0;
  font-size: 0.8rem;
  color: #33465c;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pub-cat.is-on .pub-cat__label {
  color: var(--brand-accent-ink, #3f8f02);
}
.pub-cat__n {
  flex: none;
  min-width: 1.2rem;
  text-align: center;
  padding: 0.02rem 0.3rem;
  border-radius: 999px;
  background: #f1f6fb;
  font-size: 0.64rem;
  letter-spacing: 0.04em;
  color: #8a99a8;
}
.pub-cat.is-on .pub-cat__n {
  background: var(--brand-accent-line, #d9f2c3);
  color: var(--brand-accent-ink, #3f8f02);
}
.pub-cat--author {
  gap: 0.4rem;
}

/* ── 右栏 ─────────────────────────────────────────────── */
.pub-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}
.pub__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.pub__search {
  flex: 1 1 14rem;
  min-width: 0;
  padding: 0.5rem 0.7rem;
  border: 1px solid #e2e9f0;
  border-radius: 10px;
  background: rgb(255 255 255 / 0.9);
  color: #3c3c3c;
  font-size: 0.84rem;
  outline: none;
}
.pub__search:focus {
  border-color: var(--brand-accent, #58cc02);
  background: #fff;
  box-shadow: 0 0 0 2px rgb(88 204 2 / 0.16);
}
.pub__count {
  font-size: 0.72rem;
  color: #8a99a8;
  white-space: nowrap;
}
.pub__active {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin: 0;
  font-size: 0.7rem;
  color: #7f8f9f;
}
.pub__active span {
  padding: 0.1rem 0.45rem;
  border-radius: 999px;
  background: var(--brand-accent-soft, #f4f9ef);
  border: 1px solid var(--brand-accent-line, #e1f0d3);
  color: var(--brand-accent-ink, #4c7a20);
}
.pub__note {
  margin: 0.1rem 0;
  font-size: 0.78rem;
  line-height: 1.7;
  color: #6b7a8c;
}
.pub__note--err {
  color: #b3261e;
}
.pub__link {
  border: none;
  background: none;
  padding: 0;
  color: var(--brand-accent, #58cc02);
  font-size: inherit;
  text-decoration: underline;
  cursor: pointer;
}
.pub__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  min-height: 0;
}
.pub-card {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 0.7rem 0.85rem;
  /* 固定偏实的白底：卡片里是整段正文，跟着 --aero-alpha 走会透明到看不清 */
  background: rgb(255 255 255 / 0.66);
  -webkit-backdrop-filter: blur(14px) saturate(1.4);
  backdrop-filter: blur(14px) saturate(1.4);
  border: 1px solid rgb(255 255 255 / 0.8);
  border-radius: 14px;
}
.pub-card__head {
  display: flex;
  align-items: center;
  gap: 0.65rem;
}
.pub-card__main {
  flex: 1;
  min-width: 0;
}
.pub-card__name {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.95rem;
  color: #24313f;
}
.pub-card__cat {
  padding: 0.02rem 0.4rem;
  border-radius: 6px;
  background: var(--brand-accent-soft, #f4f9ef);
  border: 1px solid var(--brand-accent-line, #e1f0d3);
  font-size: 0.64rem;
  color: var(--brand-accent-ink, #4c7a20);
  white-space: nowrap;
}
.pub-card__meta {
  margin: 0.15rem 0 0;
  font-size: 0.72rem;
  color: #6b7a8c;
}
.pub-card__desc {
  margin: 0;
  font-size: 0.79rem;
  line-height: 1.65;
  color: #4b5b6b;
}
.pub-card__ops {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  flex-shrink: 0;
}
.pub-card__preview {
  margin-top: 0.2rem;
  padding: 0.5rem 0.7rem;
  background: #f8fbfd;
  border: 1px solid #eef2f7;
  border-radius: 10px;
}
.pub-card__preview ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.pub-card__preview li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.5rem;
  font-size: 0.82rem;
  color: #33465c;
}
.pub-card__text {
  font-size: 0.95rem;
}
.pub-card__phon {
  color: var(--brand-accent, #58cc02);
}
.pub-card__meaning {
  color: #4b5b6b;
}
.pub-card__note {
  font-size: 0.74rem;
  color: #8a5a00;
}
.pub__more {
  display: flex;
  justify-content: center;
  padding-top: 0.4rem;
}

/* 子组件自带按钮样式：MainView 的 .mini-btn 是 scoped 的，作用不到这里 */
.pub-btn {
  padding: 0.38rem 0.65rem;
  border: 1px solid var(--brand-accent-lift, #a5ed6e);
  border-radius: 8px;
  background: #fff;
  color: var(--brand-accent, #58cc02);
  font-size: 0.74rem;
  letter-spacing: 0.06em;
  white-space: nowrap;
  cursor: pointer;
}
.pub-btn:hover:not(:disabled) {
  background: var(--brand-accent-soft, #f0fbe5);
}
.pub-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.pub-btn.is-on {
  background: var(--brand-accent-soft, #f0fbe4);
  border-color: var(--brand-accent, #58cc02);
  color: var(--brand-accent-ink, #3f8f02);
}
.pub-btn--fav {
  background: var(--brand-accent, #58cc02);
  border-color: var(--brand-accent, #58cc02);
  color: #fff;
}
.pub-btn--fav:hover:not(:disabled) {
  background: #4bb302;
}
.pub-btn--on {
  background: var(--brand-accent-soft, #f0fbe4);
  border-color: var(--brand-accent-lift, #a5ed6e);
  color: var(--brand-accent-ink, #3f8f02);
}

/* 窄屏：分类折到上面横滚，右侧占满 */
@media (max-width: 820px) {
  .pub {
    grid-template-columns: minmax(0, 1fr);
  }
  .pub-nav {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.3rem;
  }
  .pub-nav__title {
    margin: 0;
    flex: none;
  }
  .pub-group {
    flex-direction: row;
    flex-wrap: wrap;
    gap: 0.25rem;
  }
}
</style>
