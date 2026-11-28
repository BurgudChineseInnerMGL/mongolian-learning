<script setup lang="ts">
/**
 * 「公共资源」里的语法册列表（P4.10）。
 *
 * 和词本列表同一套交互：左栏来源 / 排序 / 作者，右侧卡片，可预览、复制分享码、收藏。
 * 少一个「分类」维度 —— 语法册本身没有分类，它的分类在条目上（由内置库提供 6 类）。
 *
 * 收藏 = 复制一份语法册到自己名下（快照），之后作者改/删都不影响你；
 * 收藏后自动切到「语法库」面板里那一本，和词本的体验保持一致。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ApiError } from '@/api/client'
import {
  favoritePublicGrammar,
  getPublicGrammar,
  getPublicGrammarFacets,
  listPublicGrammar,
  unfavoritePublicGrammar,
  type PublicSort,
} from '@/api/public'
import { groupCode } from '@/composables/useShareCode'
import { useGrammarStore } from '@/stores/grammar'
import AutoAvatar from '@/components/AutoAvatar.vue'
import type { GrammarEntry, PublicGrammar, PublicGrammarFacets } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()
const grammar = useGrammarStore()

const PAGE = 12
const PREVIEW_N = 5

type SourceFilter = 'all' | 'mine' | 'favorited'

const q = ref('')
const sort = ref<PublicSort>('new')
const source = ref<SourceFilter>('all')
const authorId = ref<number | null>(null)

const items = ref<PublicGrammar[]>([])
const total = ref(0)
const hasMore = ref(false)
const loading = ref(false)
const error = ref('')
const favoriting = ref<number | null>(null)
const facets = ref<PublicGrammarFacets | null>(null)

const expandedId = ref<number | null>(null)
const previewEntries = ref<GrammarEntry[]>([])
const previewLoading = ref(false)

const authors = computed(() => facets.value?.authors ?? [])
const totals = computed(() => facets.value?.totals ?? { all: 0, mine: 0, favorited: 0 })
const activeAuthor = computed(() => authors.value.find((a) => a.id === authorId.value) ?? null)

const filtering = computed(
  () => Boolean(authorId.value || q.value.trim() || source.value !== 'all')
)

async function load(reset = false) {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const offset = reset ? 0 : items.value.length
    const res = await listPublicGrammar({
      q: q.value,
      sort: sort.value,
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
    error.value = err instanceof ApiError ? err.message : '拉取公共语法册失败'
  } finally {
    loading.value = false
  }
}

async function loadFacets() {
  try {
    facets.value = await getPublicGrammarFacets()
  } catch {
    /* 计数失败不挡列表 */
  }
}

function reload() {
  expandedId.value = null
  void load(true)
}

function loadMore() {
  void load(false)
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
  void load(true)
  void loadFacets()
})

async function togglePreview(item: PublicGrammar) {
  if (expandedId.value === item.id) {
    expandedId.value = null
    return
  }
  expandedId.value = item.id
  previewEntries.value = []
  previewLoading.value = true
  try {
    const res = await getPublicGrammar(item.id, PREVIEW_N)
    previewEntries.value = res.entries
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '预览失败')
    expandedId.value = null
  } finally {
    previewLoading.value = false
  }
}

function applyFavorite(id: number, favorited: boolean, ownBookId: number | null, favoriteCount: number) {
  items.value = items.value.map((b) => (b.id === id ? { ...b, favorited, ownBookId, favoriteCount } : b))
}

async function favorite(item: PublicGrammar) {
  if (favoriting.value !== null) return
  favoriting.value = item.id
  try {
    const res = await favoritePublicGrammar(item.id)
    applyFavorite(item.id, true, res.ownBook.id, res.book.favoriteCount)
    await grammar.loadBooks()
    await grammar.open(res.ownBook.id)
    void loadFacets()
    const tail = res.truncated > 0 ? `（只复制了前 ${res.added} 条）` : ''
    emit('toast', 'ok', `已收藏到「${res.ownBook.name}」，共 ${res.added} 条${tail}`)
  } catch (err) {
    const text = err instanceof ApiError ? err.message : '收藏失败'
    emit('toast', err instanceof ApiError && err.status === 409 ? 'warn' : 'err', text)
  } finally {
    favoriting.value = null
  }
}

async function cancelFavorite(item: PublicGrammar) {
  const ownName = grammar.books.find((b) => b.id === item.ownBookId)?.name ?? '你语法库里的副本'
  if (!window.confirm(`取消收藏「${item.name}」？\n\n「${ownName}」会保留在你的语法库里（想一起删就去语法库删）。`)) return
  try {
    await unfavoritePublicGrammar(item.id)
    applyFavorite(item.id, false, null, Math.max(0, item.favoriteCount - 1))
    void loadFacets()
    emit('toast', 'ok', '已取消收藏（副本还在你的语法库）')
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '取消收藏失败')
  }
}

async function copyShareCode(item: PublicGrammar) {
  if (!item.shareCode) {
    emit('toast', 'warn', '这本语法册还没有分享码（作者打开「分享」时会自动生成）')
    return
  }
  const text = groupCode(item.shareCode)
  try {
    await navigator.clipboard.writeText(text)
    emit('toast', 'ok', '分享码已复制')
  } catch {
    window.prompt('浏览器不让自动复制，请手动复制这个分享码：', text)
  }
}
</script>

<template>
  <div class="pg">
    <!-- 左：来源 / 排序 / 作者 -->
    <aside class="pg-nav">
      <p class="pg-nav__title"><T>来源</T></p>
      <div class="pg-group">
        <button type="button" class="pg-cat" :class="{ 'is-on': source === 'all' }" @click="pickSource('all')">
          <span class="pg-cat__label"><T>全部公开</T></span>
          <span class="pg-cat__n">{{ totals.all }}</span>
        </button>
        <template v-if="facets?.loggedIn">
          <button type="button" class="pg-cat" :class="{ 'is-on': source === 'mine' }" @click="pickSource('mine')">
            <span class="pg-cat__label"><T>我发布的</T></span>
            <span class="pg-cat__n">{{ totals.mine }}</span>
          </button>
          <button
            type="button"
            class="pg-cat"
            :class="{ 'is-on': source === 'favorited' }"
            @click="pickSource('favorited')"
          >
            <span class="pg-cat__label"><T>我收藏的</T></span>
            <span class="pg-cat__n">{{ totals.favorited }}</span>
          </button>
        </template>
      </div>

      <p class="pg-nav__title"><T>排序</T></p>
      <div class="pg-group">
        <button type="button" class="pg-cat" :class="{ 'is-on': sort === 'new' }" @click="setSort('new')">
          <span class="pg-cat__label"><T>最新</T></span>
          <span class="pg-cat__n">NEW</span>
        </button>
        <button type="button" class="pg-cat" :class="{ 'is-on': sort === 'hot' }" @click="setSort('hot')">
          <span class="pg-cat__label"><T>最热</T></span>
          <span class="pg-cat__n">HOT</span>
        </button>
      </div>

      <template v-if="authors.length > 0">
        <p class="pg-nav__title"><T>作者</T></p>
        <div class="pg-group">
          <button type="button" class="pg-cat" :class="{ 'is-on': authorId === null }" @click="pickAuthor(null)">
            <span class="pg-cat__label"><T>全部作者</T></span>
            <span class="pg-cat__n">{{ authors.length }}</span>
          </button>
          <button
            v-for="a in authors"
            :key="a.id"
            type="button"
            class="pg-cat pg-cat--author"
            :class="{ 'is-on': authorId === a.id }"
            @click="pickAuthor(a.id)"
          >
            <AutoAvatar :name="a.displayName" :value="a.avatar" :size="20" />
            <span class="pg-cat__label">{{ a.displayName }}</span>
            <span class="pg-cat__n">{{ a.count }}</span>
          </button>
        </div>
      </template>
    </aside>

    <section class="pg-main">
      <div class="pg__bar">
        <input v-model="q" class="pg__search" data-dir="off" :placeholder="t('搜公开语法册的标题 / 说明…')" />
        <span class="pg__count">{{ total }}<T>本</T></span>
        <button v-if="filtering" type="button" class="pg-btn" @click="clearFilters"><T>清除筛选</T></button>
      </div>

      <p v-if="filtering && !error" class="pg__active">
        <span v-if="source === 'mine'"><T>我发布的</T></span>
        <span v-if="source === 'favorited'"><T>我收藏的</T></span>
        <span v-if="activeAuthor">作者：{{ activeAuthor.displayName }}</span>
        <span v-if="q.trim()">关键词：{{ q.trim() }}</span>
        <span>排序：{{ sort === 'new' ? '最新' : '最热' }}</span>
      </p>

      <p v-if="error" class="pg__note pg__note--err">{{ error }}</p>
      <p v-else-if="loading && items.length === 0" class="pg__note"><T>加载中…</T></p>
      <p v-else-if="items.length === 0" class="pg__note">
        <template v-if="filtering">
          <T>这个筛选下没有语法册。</T><button type="button" class="pg__link" @click="clearFilters"><T>清除筛选</T></button> <T>试试全部。</T>
        </template>
        <template v-else>
          <T>还没有公开语法册 —— 在「语法库」里点某本的「分享 / 公开」，过审后别人就能在这里收藏。</T>
        </template>
      </p>

      <ul v-else class="pg__list">
        <li v-for="b in items" :key="b.id" class="pg-card">
          <div class="pg-card__head">
            <AutoAvatar :name="b.author.displayName" :value="b.author.avatar" :size="34" />
            <div class="pg-card__main">
              <p class="pg-card__name">
                {{ b.name }}
                <span v-if="b.isSystem" class="pg-card__sys"><T>内置</T></span>
              </p>
              <p class="pg-card__meta">
                来自 {{ b.author.displayName }} · {{ b.entryCount }}<T>条</T>
                <template v-if="b.favoriteCount > 0"> · ★ {{ b.favoriteCount }}<T>人收藏</T></template>
                <template v-if="b.mine"> <T>· 我发的</T></template>
              </p>
            </div>
            <div class="pg-card__ops">
              <button type="button" class="pg-btn" @click="togglePreview(b)">
                {{ t(expandedId === b.id ? '收起' : '预览') }}
              </button>
              <button type="button" class="pg-btn" @click="copyShareCode(b)"><T>分享码</T></button>
              <button v-if="b.mine" type="button" class="pg-btn" disabled><T>我发的</T></button>
              <button v-else-if="b.favorited" type="button" class="pg-btn pg-btn--on" @click="cancelFavorite(b)">
                <T>已收藏 ✓</T>
              </button>
              <button
                v-else
                type="button"
                class="pg-btn pg-btn--fav"
                :disabled="favoriting === b.id"
                @click="favorite(b)"
              >{{ t(favoriting === b.id ? '收藏中…' : '收藏') }}</button>
            </div>
          </div>

          <p v-if="b.description" class="pg-card__desc">{{ b.description }}</p>

          <div v-if="expandedId === b.id" class="pg-card__preview">
            <p v-if="previewLoading" class="pg__note"><T>加载中…</T></p>
            <template v-else>
              <ul>
                <li v-for="e in previewEntries" :key="e.id">
                  <span class="pg-card__title">{{ e.title }}</span>
                  <span v-if="e.summary" class="pg-card__summary">{{ e.summary }}</span>
                </li>
              </ul>
              <p class="pg__note">
                这是前 {{ previewEntries.length }}<T>条</T><template v-if="b.entryCount > previewEntries.length">（共 {{ b.entryCount }}<T>条</T>）</template><T>；
                收藏后就是你自己的语法册，可以随便改。</T>
              </p>
            </template>
          </div>
        </li>
      </ul>

      <div class="pg__more">
        <button v-if="hasMore" type="button" class="pg-btn" :disabled="loading" @click="loadMore">
          {{ t(loading ? '加载中…' : '加载更多') }}
        </button>
        <span v-else-if="items.length > 0" class="pg__note">没有更多了（共 {{ total }}<T>本</T>）</span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.pg {
  display: grid;
  grid-template-columns: minmax(min(100%, 12rem), 15.5rem) minmax(0, 1fr);
  gap: 1.2rem;
  align-items: start;
  min-height: 0;
}
.pg-nav {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 0;
}
.pg-nav__title {
  margin: 0.55rem 0 0.2rem;
  font-size: 0.64rem;
  letter-spacing: 0.2em;
  color: #a8b6c4;
}
.pg-nav__title:first-child {
  margin-top: 0;
}
.pg-group {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.pg-cat {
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
.pg-cat:hover {
  background: rgb(255 255 255 / 0.92);
  border-color: var(--brand-accent-line, #dbe9c9);
}
.pg-cat.is-on {
  background: var(--brand-accent-soft, #f0fbe4);
  border-color: var(--brand-accent-lift, #a5ed6e);
  box-shadow: inset 3px 0 0 var(--brand-accent, #58cc02);
}
.pg-cat__label {
  flex: 1;
  min-width: 0;
  font-size: 0.8rem;
  color: #33465c;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pg-cat.is-on .pg-cat__label {
  color: var(--brand-accent-ink, #3f8f02);
}
.pg-cat__n {
  flex: none;
  min-width: 1.2rem;
  text-align: center;
  padding: 0.02rem 0.3rem;
  border-radius: 999px;
  background: #f1f6fb;
  font-size: 0.64rem;
  color: #8a99a8;
}
.pg-cat.is-on .pg-cat__n {
  background: var(--brand-accent-line, #d9f2c3);
  color: var(--brand-accent-ink, #3f8f02);
}
.pg-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}
.pg__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.pg__search {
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
.pg__search:focus {
  border-color: var(--brand-accent, #58cc02);
  background: #fff;
  box-shadow: 0 0 0 2px rgb(88 204 2 / 0.16);
}
.pg__count {
  font-size: 0.72rem;
  color: #8a99a8;
}
.pg__active {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin: 0;
  font-size: 0.7rem;
  color: #7f8f9f;
}
.pg__active span {
  padding: 0.1rem 0.45rem;
  border-radius: 999px;
  background: var(--brand-accent-soft, #f4f9ef);
  border: 1px solid var(--brand-accent-line, #e1f0d3);
  color: var(--brand-accent-ink, #4c7a20);
}
.pg__note {
  margin: 0.1rem 0;
  font-size: 0.78rem;
  line-height: 1.7;
  color: #6b7a8c;
}
.pg__note--err {
  color: #b3261e;
}
.pg__link {
  border: none;
  background: none;
  padding: 0;
  color: var(--brand-accent, #58cc02);
  font-size: inherit;
  text-decoration: underline;
  cursor: pointer;
}
.pg__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}
.pg-card {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 0.7rem 0.85rem;
  background: rgb(255 255 255 / 0.66);
  -webkit-backdrop-filter: blur(14px) saturate(1.4);
  backdrop-filter: blur(14px) saturate(1.4);
  border: 1px solid rgb(255 255 255 / 0.8);
  border-radius: 14px;
}
.pg-card__head {
  display: flex;
  align-items: center;
  gap: 0.65rem;
}
.pg-card__main {
  flex: 1;
  min-width: 0;
}
.pg-card__name {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.95rem;
  color: #24313f;
}
.pg-card__sys {
  padding: 0.02rem 0.4rem;
  border-radius: 6px;
  background: #eef2f7;
  border: 1px solid #e2e9f0;
  font-size: 0.62rem;
  color: #5b6b7b;
}
.pg-card__meta {
  margin: 0.15rem 0 0;
  font-size: 0.72rem;
  color: #6b7a8c;
}
.pg-card__desc {
  margin: 0;
  font-size: 0.79rem;
  line-height: 1.65;
  color: #4b5b6b;
}
.pg-card__ops {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  flex-shrink: 0;
}
.pg-card__preview {
  margin-top: 0.2rem;
  padding: 0.5rem 0.7rem;
  background: #f8fbfd;
  border: 1px solid #eef2f7;
  border-radius: 10px;
}
.pg-card__preview ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.pg-card__preview li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.5rem;
  font-size: 0.8rem;
  color: #33465c;
}
.pg-card__title {
  font-size: 0.84rem;
  color: #24313f;
}
.pg-card__summary {
  color: #6b7a8c;
}
.pg__more {
  display: flex;
  justify-content: center;
  padding-top: 0.4rem;
}
.pg-btn {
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
.pg-btn:hover:not(:disabled) {
  background: var(--brand-accent-soft, #f0fbe5);
}
.pg-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.pg-btn--fav {
  background: var(--brand-accent, #58cc02);
  border-color: var(--brand-accent, #58cc02);
  color: #fff;
}
.pg-btn--fav:hover:not(:disabled) {
  background: #4bb302;
}
.pg-btn--on {
  background: var(--brand-accent-soft, #f0fbe4);
  border-color: var(--brand-accent-lift, #a5ed6e);
  color: var(--brand-accent-ink, #3f8f02);
}
@media (max-width: 820px) {
  .pg {
    grid-template-columns: minmax(0, 1fr);
  }
  .pg-nav {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.3rem;
  }
  .pg-nav__title {
    margin: 0;
    flex: none;
  }
  .pg-group {
    flex-direction: row;
    flex-wrap: wrap;
    gap: 0.25rem;
  }
}
</style>
