<script setup lang="ts">
/**
 * 主页「公共资源」板块（P5）。
 *
 * 为什么放在学习面板而不是再开一页：
 *   公开的词本 / 语法册 / 课程本来就散在「公共资源」面板的三个页签里，
 *   而人每天进来先看到的是学习面板 —— 看不到就等于没有。这一块只做三件事：
 *     1. 报数：三类各有几册（一次请求，见 GET /api/public/overview）；
 *     2. 报新：最新公开的几条，混排成一行行，点一下就能去对应的页签；
 *     3. 给一个明确出口：查看全部 → 公共资源面板。
 *   真正的浏览、筛选、预览、收藏仍然只有一处 —— 公共资源面板，
 *   这里**不做第二套列表**，否则两边状态迟早对不上。
 *
 * 未登录时不显示：这一块只对有账号的人有意义（收藏/进度都要登录），
 * 而且接口虽然允许匿名，但 /main 本身是登录后才进得来的。
 */
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getPublicOverview } from '@/api/public'
import T from '@/components/T.vue'
import type { PublicOverview } from '@/types'

const router = useRouter()
const route = useRoute()

const data = ref<PublicOverview | null>(null)
const loading = ref(true)
const failed = ref(false)

type Kind = 'books' | 'grammar' | 'courses'

const groups = computed(() =>
  data.value
    ? [
        { key: 'books' as Kind, label: '单词本', total: data.value.books.total },
        { key: 'grammar' as Kind, label: '语法册', total: data.value.grammar.total },
        { key: 'courses' as Kind, label: '课程', total: data.value.courses.total },
      ]
    : []
)

interface RecentRow {
  kind: Kind
  id: number
  title: string
  meta: string
  author: string
  at: string
}

/** 三类混排：按公开时间倒序，取前 6 条 —— 主页是"最近有什么"，不是全部 */
const recent = computed<RecentRow[]>(() => {
  if (!data.value) return []
  const rows: RecentRow[] = [
    ...data.value.books.latest.map((b) => ({
      kind: 'books' as Kind,
      id: b.id,
      title: b.name,
      meta: `${b.entryCount} 词`,
      author: b.author.displayName,
      at: b.publishedAt ?? '',
    })),
    ...data.value.grammar.latest.map((g) => ({
      kind: 'grammar' as Kind,
      id: g.id,
      title: g.name,
      meta: `${g.entryCount} 条`,
      author: g.author.displayName,
      at: g.publishedAt ?? '',
    })),
    ...data.value.courses.latest.map((c) => ({
      kind: 'courses' as Kind,
      id: c.id,
      title: c.title,
      meta: `${c.lessonCount} 课 · ${c.wordCount} 词`,
      author: c.author.displayName,
      at: c.publishedAt ?? '',
    })),
  ]
  return rows.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6)
})

const total = computed(() => groups.value.reduce((n, g) => n + g.total, 0))

const kindLabel = (k: Kind) => (k === 'books' ? '词本' : k === 'grammar' ? '语法' : '课程')

/**
 * 去公共资源面板的某个页签。
 * `tab` 由 PublicBooksPanel 自己读（它管三个页签的切换），这里只负责把意图写进地址栏，
 * 这样刷新之后还停在同一个页签，也能直接把链接发给别人。
 */
/* 面板那边的页签 id 是单数（course），这里是复数（courses）——
   两边各自按自己的语义命名，映射就写在这里，别为了"少写一行"把三处都改歪。 */
const TAB_PARAM: Record<Kind, string> = { books: 'books', grammar: 'grammar', courses: 'course' }

function open(kind: Kind) {
  void router.push({ name: 'main', query: { ...route.query, panel: 'resources', tab: TAB_PARAM[kind] } })
}

onMounted(async () => {
  try {
    data.value = await getPublicOverview()
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <section class="hr">
    <div class="hr__top">
      <p class="hr__title">
        <T>公共资源</T>
        <span class="hr__en">RESOURCES</span>
        <span v-if="total" class="hr__total">{{ total }}</span>
      </p>

      <div class="hr__side">
        <span v-if="loading" class="hr__note"><T>正在数公开的资源…</T></span>
        <span v-else-if="failed" class="hr__note"><T>公共资源暂时取不到，稍后再看。</T></span>
        <template v-else-if="data">
          <span class="hr__counts">
            <button v-for="g in groups" :key="g.key" type="button" class="hr__count" @click="open(g.key)">
              <b class="hr__num">{{ g.total }}</b>
              <span class="hr__key">{{ g.label }}</span>
            </button>
          </span>

          <ul v-if="recent.length" class="hr__list hr__list--inline">
            <li v-for="row in recent.slice(0, 3)" :key="`${row.kind}-${row.id}`" class="hr__item">
              <span class="hr__tag" :class="`is-${row.kind}`">{{ kindLabel(row.kind) }}</span>
              <button type="button" class="hr__name" @click="open(row.kind)">{{ row.title }}</button>
              <span class="hr__meta">{{ row.meta }}</span>
            </li>
          </ul>
          <span v-else class="hr__note">
            <T>还没有公开的资源 —— 你公开一份，这里就有人看见。</T>
          </span>
        </template>
      </div>
    </div>
    <button type="button" class="hr__all" @click="open('books')"><T>查看全部 →</T></button>
  </section>
</template>

<style scoped>
/* 主页上的一条横杠，不是第二套列表：左边报数、右边最新三条、中间留白。
   高度控制在两行以内 —— 学习面板的主角仍然是今天的任务。 */
.hr {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.3rem 0.7rem;
  border-top: 1px solid var(--read-line, #dbe4ee);
  padding-top: 0.45rem;
  margin: 0.2rem 0 0.5rem;
}
.hr__title {
  margin: 0;
  display: flex;
  align-items: baseline;
  gap: 0.35rem;
  font-size: 0.78rem;
  font-weight: 500;
  color: var(--read-text, #24313d);
}
.hr__en {
  font-size: 0.58rem;
  letter-spacing: 0.12em;
  color: var(--read-muted, #6b7d8f);
}
.hr__total {
  font-size: 0.64rem;
  color: var(--read-accent, #3b8a04);
}
.hr__counts {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  flex-wrap: wrap;
}
.hr__count {
  display: inline-flex;
  align-items: baseline;
  gap: 0.25rem;
  border: 1px solid var(--read-line, #dbe4ee);
  border-radius: 999px;
  background: var(--read-panel, #fff);
  padding: 0.12rem 0.5rem;
  cursor: pointer;
  color: var(--read-text, #24313d);
}
.hr__count:hover {
  border-color: var(--read-accent, #3b8a04);
}
.hr__num {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--read-accent, #3b8a04);
  font-variant-numeric: tabular-nums;
}
.hr__key {
  font-size: 0.66rem;
  color: var(--read-muted, #6b7d8f);
}
.hr__all {
  margin-left: auto;
  border: 0;
  background: none;
  padding: 0;
  font-size: 0.7rem;
  color: var(--read-accent, #3b8a04);
  cursor: pointer;
}
.hr__all:hover {
  text-decoration: underline;
}
/* 最新三条独占一行，宽度不够就换行 */
.hr__list {
  flex: 1 0 100%;
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  align-items: center;
  gap: 0.7rem;
  flex-wrap: wrap;
  min-width: 0;
}
.hr__item {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  min-width: 0;
  font-size: 0.7rem;
}
.hr__tag {
  flex: 0 0 auto;
  font-size: 0.58rem;
  border-radius: 999px;
  padding: 0.01rem 0.3rem;
  border: 1px solid var(--read-line, #dbe4ee);
  color: var(--read-muted, #6b7d8f);
}
.hr__tag.is-books {
  color: #3b6a8a;
  border-color: #bcd3e2;
}
.hr__tag.is-grammar {
  color: #7a5a1f;
  border-color: #e0d0a8;
}
.hr__tag.is-courses {
  color: var(--read-accent, #3b8a04);
  border-color: #c5ddb0;
}
.hr__name {
  border: 0;
  background: none;
  padding: 0;
  font-size: 0.72rem;
  color: var(--read-text, #24313d);
  cursor: pointer;
  max-width: 12rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hr__name:hover {
  color: var(--read-accent, #3b8a04);
}
.hr__meta {
  flex: 0 0 auto;
  font-size: 0.62rem;
  color: var(--read-muted, #6b7d8f);
}
.hr__note {
  font-size: 0.7rem;
  line-height: 1.5;
  color: var(--read-muted, #6b7d8f);
}
@media (max-width: 620px) {
  .hr__all {
    margin-left: 0;
  }
  .hr__name {
    max-width: 8rem;
  }
}
</style>
