<script setup lang="ts">
/**
 * 免登录分享页（/s/:code，P4.5）。
 *
 * 为什么单独一个路由而不是复用 /main?book=id：
 *   · 收到分享码的人是站外人，不该被登录墙挡住，也不该看到主界面的导航/侧栏；
 *   · `unlisted`（链接可见）本来就不进公共列表，它唯一的存在方式就是这一页；
 *   · 已公开（public + approved）的本子也用同一个码 —— 作者只记一个码。
 *
 * 为什么地址里是码不是 id：id 是自增的，顺着 /s/1、/s/2 试就能翻到别人的本子；
 * 码是随机的 8 位，猜不出来。界面上也只展示码，不展示这个地址。
 *
 * 后端 `GET /api/public/share/:code` 是 auth: 'optional'：
 *   · 匿名 → 能看 public+approved 与 unlisted；
 *   · 私有 / 待审 / 被拒 / 被下架 → 一律 404（连"存在但没公开"都不透露）；
 *   · 带着 token 来 → 才知道"我收藏过没"，按钮才不会骗人。
 *
 * 词条一次最多拿 2000 条（后端上限），这里按 30 条一批往前放 ——
 * 2000 条全渲染会让首屏卡住，而且大部分访客看不到那么远。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ApiError } from '@/api/client'
import {
  favoritePublicBook,
  favoritePublicGrammar,
  getSharedBook,
  unfavoritePublicBook,
  unfavoritePublicGrammar,
} from '@/api/public'
import { groupCode, isValidCode, normalizeCode } from '@/composables/useShareCode'
import { useUserStore } from '@/stores/user'
import AutoAvatar from '@/components/AutoAvatar.vue'
import MnText from '@/components/MnText.vue'
import type { GrammarEntry, PublicBook, PublicEntry, PublicGrammar } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const route = useRoute()
const router = useRouter()
const user = useUserStore()

const PAGE = 30

/* 一张分享码可能指向词本，也可能指向语法册（P4.10）。
   两份数据分开存，模板按 kind 走不同分支 —— 混在一个数组里会让
   "这条有没有 phonetic/meaning"变成运行时猜谜。 */
const kind = ref<'wordbook' | 'grammar'>('wordbook')
const book = ref<PublicBook | PublicGrammar | null>(null)
const wordEntries = ref<PublicEntry[]>([])
const grammarEntries = ref<GrammarEntry[]>([])
const loading = ref(true)
const error = ref('')
const missing = ref(false)

const wordBook = computed(() => (kind.value === 'wordbook' ? (book.value as PublicBook) : null))
const grammarBook = computed(() => (kind.value === 'grammar' ? (book.value as PublicGrammar) : null))

const q = ref('')
const shown = ref(PAGE)
const favoriting = ref(false)
const toast = ref('')

/** 地址里的码：清洗成 8 位大写（手输时可能带连字符或小写） */
const shareCode = computed(() => normalizeCode(String(route.params.code ?? '')))
const codeLabel = computed(() => groupCode(shareCode.value))

/** 本地过滤：一次已经拿到全量（词本 ≤2000 / 语法册 ≤500），再打接口反而慢 */
const filteredWords = computed(() => {
  const needle = q.value.trim().toLowerCase()
  if (!needle) return wordEntries.value
  return wordEntries.value.filter((e) =>
    [e.text, e.phonetic, e.meaning, e.note, ...(e.tags ?? [])].join(' ').toLowerCase().includes(needle)
  )
})
const visibleWords = computed(() => filteredWords.value.slice(0, shown.value))
const wordHasMore = computed(() => filteredWords.value.length > shown.value)

const filteredGrammar = computed(() => {
  const needle = q.value.trim().toLowerCase()
  if (!needle) return grammarEntries.value
  return grammarEntries.value.filter((e) =>
    [e.title, e.en, e.summary, ...e.body, ...e.examples.flatMap((x) => [x.mn, x.zh, x.note ?? '']), ...e.tips]
      .join(' ')
      .toLowerCase()
      .includes(needle)
  )
})
const visibleGrammar = computed(() => filteredGrammar.value.slice(0, shown.value))
const grammarHasMore = computed(() => filteredGrammar.value.length > shown.value)

/** 当前正文的条数（模板里要显示"共 N 条"） */
const entryCount = computed(() =>
  kind.value === 'wordbook' ? wordEntries.value.length : grammarEntries.value.length
)
const filteredCount = computed(() =>
  kind.value === 'wordbook' ? filteredWords.value.length : filteredGrammar.value.length
)
const hasMore = computed(() => (kind.value === 'wordbook' ? wordHasMore.value : grammarHasMore.value))

const publishedText = computed(() => {
  const raw = book.value?.publishedAt
  if (!raw) return ''
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
})

async function load() {
  loading.value = true
  error.value = ''
  missing.value = false
  try {
    // 未登录时请求也会成功（后端 auth: 'optional'），不需要为了看这页去登录。
    // limit 传后端的单本上限：分享页要"整本可读"，分页在本地做（一次拿完，搜索才是本地过滤）
    const res = await getSharedBook(shareCode.value, 2000)
    kind.value = res.kind
    book.value = res.book
    if (res.kind === 'wordbook') {
      wordEntries.value = res.entries
      grammarEntries.value = []
    } else {
      grammarEntries.value = res.entries
      wordEntries.value = []
    }
    document.title = `${res.book.name} · 背单词`
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      missing.value = true
    } else {
      error.value = err instanceof ApiError ? err.message : '加载失败，请稍后重试'
    }
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  // 长度/字符集不对就不用打接口（后端也是同一套判断）
  if (!isValidCode(shareCode.value)) {
    missing.value = true
    loading.value = false
    return
  }
  void load()
})

// 搜索时回到第一批，不然"搜了却没结果"只是因为还停在很靠后的分页
watch(q, () => {
  shown.value = PAGE
})

onBeforeUnmount(() => {
  document.title = '背单词'
})

function showToast(text: string) {
  toast.value = text
  window.setTimeout(() => {
    if (toast.value === text) toast.value = ''
  }, 2600)
}

async function copyCode() {
  try {
    await navigator.clipboard.writeText(codeLabel.value)
    showToast('分享码已复制')
  } catch {
    // 老浏览器 / 非 HTTPS 下 clipboard 不可用：退回到选中让用户自己复制
    const el = document.querySelector<HTMLElement>('.share-code__value')
    if (el) {
      const range = document.createRange()
      range.selectNodeContents(el)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    }
    showToast('已选中分享码，按 Ctrl+C 复制')
  }
}

/** 收藏要登录：把人送去登录页，登录后回到这一页继续 */
function goLogin() {
  void router.push({ name: 'login', query: { redirect: `/s/${shareCode.value}` } })
}

async function favorite() {
  const b = book.value
  if (!b || favoriting.value) return
  if (!user.isLoggedIn) {
    goLogin()
    return
  }
  favoriting.value = true
  try {
    if (kind.value === 'grammar') {
      const res = await favoritePublicGrammar(b.id)
      book.value = { ...b, favorited: true, ownBookId: res.ownBook.id, favoriteCount: res.book.favoriteCount }
      showToast(`已收藏到「${res.ownBook.name}」，共 ${res.added} 条`)
    } else {
      const res = await favoritePublicBook(b.id)
      book.value = { ...b, favorited: true, ownBookId: res.ownBook.id, favoriteCount: res.book.favoriteCount }
      showToast(`已收藏到「${res.ownBook.name}」，共 ${res.added} 词`)
    }
  } catch (err) {
    showToast(err instanceof ApiError ? err.message : '收藏失败')
  } finally {
    favoriting.value = false
  }
}

async function cancelFavorite() {
  const b = book.value
  if (!b || favoriting.value) return
  const noun = kind.value === 'grammar' ? '语法册' : '单词本'
  const where = kind.value === 'grammar' ? '语法库' : '词库'
  if (!window.confirm(`取消收藏？\n\n你复制出来的那份${noun}会留在你的${where}里，不会被删。`)) return
  favoriting.value = true
  try {
    if (kind.value === 'grammar') await unfavoritePublicGrammar(b.id)
    else await unfavoritePublicBook(b.id)
    book.value = { ...b, favorited: false, ownBookId: null, favoriteCount: Math.max(0, b.favoriteCount - 1) }
    showToast(`已取消收藏（副本还在你的${where}里）`)
  } catch (err) {
    showToast(err instanceof ApiError ? err.message : '取消收藏失败')
  } finally {
    favoriting.value = false
  }
}

/** 去自己的库里看：自己发的 → 打开原件；收藏来的 → 打开副本 */
function openInLibrary() {
  const b = book.value
  if (!b) return
  const id = b.mine ? b.id : b.ownBookId
  if (!id) return
  if (kind.value === 'grammar') {
    void router.push({ path: '/main', query: { panel: 'grammar', grammar: String(id) } })
    return
  }
  void router.push({ path: '/main', query: { panel: 'library', book: String(id) } })
}
</script>

<template>
  <div class="share">
    <!-- 顶栏：站外人也要有个"这什么网站"的出口 -->
    <header class="share-top">
      <div class="share-brand">
        <span class="share-brand__mark">ᠮ</span>
        <span class="share-brand__text">
          <b><T>背单词</T></b>
          <i>MONGOLIAN VOCABULARY</i>
        </span>
      </div>
      <div class="share-top__ops">
        <button type="button" class="s-btn" @click="copyCode"><T>复制分享码</T></button>
        <RouterLink v-if="user.isLoggedIn" to="/main" class="s-btn s-btn--ghost"><T>返回主界面</T></RouterLink>
        <RouterLink v-else :to="{ name: 'login', query: { redirect: `/s/${shareCode}` } }" class="s-btn s-btn--ghost">
          <T>登录</T>
        </RouterLink>
      </div>
    </header>

    <div class="share-scroll">
      <!-- 加载中 -->
      <div v-if="loading" class="share-card share-card--center">
        <p class="share-note"><T>正在打开这份单词本…</T></p>
      </div>

      <!-- 码无效 / 没公开 / 已被换码 -->
      <div v-else-if="missing" class="share-card share-card--center">
        <p class="share-empty__title"><T>分享码无效或已失效</T></p>
        <p class="share-note">
          <T>码可能抄错了，或者作者换了新码、撤回了分享。</T><br />
          <T>私有、待审核、被下架的本子，别人输码也会看到这一页 —— 不是你的网络问题。</T>
        </p>
        <RouterLink to="/" class="s-btn s-btn--primary"><T>去首页输码</T></RouterLink>
      </div>

      <div v-else-if="error" class="share-card share-card--center">
        <p class="share-empty__title"><T>打开失败</T></p>
        <p class="share-note">{{ error }}</p>
        <button type="button" class="s-btn" @click="load"><T>重试</T></button>
      </div>

      <template v-else-if="book">
        <!-- 头部信息 -->
        <section class="share-hero">
          <div class="share-hero__top">
            <p class="share-hero__kicker">{{ kind === 'wordbook' ? 'SHARED WORDBOOK' : 'SHARED GRAMMAR' }}</p>
            <h1 class="share-hero__title">{{ book.name }}</h1>
            <p v-if="book.description" class="share-hero__desc">{{ book.description }}</p>
          </div>

          <div class="share-hero__meta">
            <div class="share-author">
              <AutoAvatar :name="book.author.displayName" :value="book.author.avatar" :size="38" />
              <span class="share-author__text">
                <b>{{ book.author.displayName }}</b>
                <!-- 内置库没有作者，署名是"官方"而不是某个分享者 -->
                <i>{{ grammarBook?.isSystem ? '官方内置' : '分享者' }}</i>
              </span>
            </div>
            <ul class="share-chips">
              <li v-if="kind === 'wordbook'">{{ book.entryCount }} 词</li>
              <li v-else>{{ book.entryCount }} 条语法</li>
              <li v-if="wordBook?.categoryLabel">{{ wordBook.categoryLabel }}</li>
              <li v-if="grammarBook?.isSystem"><T>内置语法库</T></li>
              <li v-if="wordBook && !wordBook.includeNotes"><T>不含笔记</T></li>
              <li v-if="book.favoriteCount > 0">★ {{ book.favoriteCount }}<T>人收藏</T></li>
              <li v-if="publishedText">{{ publishedText }} 发布</li>
            </ul>
          </div>

          <div class="share-hero__ops">
            <!-- 自己发的 -->
            <template v-if="book.mine">
              <button type="button" class="s-btn s-btn--primary" @click="openInLibrary">
                {{ kind === 'wordbook' ? '在词库中打开' : '在语法库中打开' }}
              </button>
              <span class="share-hint"><T>这是你自己分享的内容</T></span>
            </template>
            <!-- 已收藏 -->
            <template v-else-if="book.favorited">
              <button type="button" class="s-btn s-btn--primary" @click="openInLibrary"><T>打开我的副本</T></button>
              <button type="button" class="s-btn" :disabled="favoriting" @click="cancelFavorite"><T>取消收藏</T></button>
            </template>
            <!-- 未收藏 -->
            <template v-else>
              <button type="button" class="s-btn s-btn--primary" :disabled="favoriting" @click="favorite">
                {{
                  favoriting
                    ? '收藏中…'
                    : user.isLoggedIn
                      ? kind === 'wordbook'
                        ? '收藏到我的词库'
                        : '收藏到我的语法库'
                      : '登录后收藏'
                }}
              </button>
              <span class="share-hint">
                收藏 = 复制一份到你的{{ kind === 'wordbook' ? '词库' : '语法库' }}，之后随便改
              </span>
            </template>
          </div>

          <p v-if="toast" class="share-toast">{{ toast }}</p>
        </section>

        <!-- 正文：词本 / 语法册两套（同一张码，kind 决定用哪一套） -->
        <section class="share-card">
          <div class="share-toolbar">
            <input
              v-model="q"
              class="share-search"
              :placeholder="kind === 'wordbook' ? '在这份单词本里找…' : '在这份语法册里找…'"
            />
            <span class="share-count">
              <template v-if="q.trim()">匹配 {{ filteredCount }} / {{ entryCount }}<T>条</T></template>
              <template v-else>共 {{ entryCount }}<T>条</T></template>
            </span>
          </div>

          <p v-if="entryCount === 0" class="share-note">
            {{ kind === 'wordbook' ? '这份单词本还没有词条。' : '这份语法册还没有条目。' }}
          </p>
          <p v-else-if="filteredCount === 0" class="share-note">
            没有匹配「{{ q.trim() }}」的{{ kind === 'wordbook' ? '词条' : '语法条目' }}。
          </p>

          <ul v-else-if="kind === 'wordbook'" class="share-entries">
            <li v-for="e in visibleWords" :key="e.id" class="share-entry">
              <!-- 左：蒙文（竖排块本身很高很窄）/ 右：读音、释义、笔记、变形例句 -->
              <div class="share-entry__mn"><MnText :text="e.text" /></div>
              <div class="share-entry__body">
                <div class="share-entry__top">
                  <span v-if="e.phonetic" class="share-entry__phon">/{{ e.phonetic }}/</span>
                  <span v-for="tag in e.tags" :key="tag" class="share-entry__tag">#{{ tag }}</span>
                </div>
                <p v-if="e.meaning" class="share-entry__meaning"><MnText :text="e.meaning" /></p>
                <p v-if="e.note" class="share-entry__note">笔记：{{ e.note }}</p>

                <div v-if="e.forms?.length" class="share-detail">
                  <span class="share-detail__label"><T>变形</T></span>
                  <p v-for="(f, i) in e.forms" :key="'f' + i" class="share-detail__line">
                    <span class="share-detail__tag">{{ f.label }}</span>
                    <span class="share-detail__mn"><MnText :text="f.form" /></span>
                    <span v-if="f.note" class="share-detail__zh">{{ f.note }}</span>
                  </p>
                </div>
                <div v-if="e.examples?.length" class="share-detail">
                  <span class="share-detail__label"><T>例句</T></span>
                  <p v-for="(ex, i) in e.examples" :key="'e' + i" class="share-detail__line">
                    <span class="share-detail__mn"><MnText :text="ex.mn" /></span>
                    <span class="share-detail__zh">{{ ex.zh }}</span>
                    <span v-if="ex.source" class="share-detail__src">— {{ ex.source }}</span>
                  </p>
                </div>
                <div v-if="e.phrases?.length" class="share-detail">
                  <span class="share-detail__label"><T>词组</T></span>
                  <p v-for="(p, i) in e.phrases" :key="'p' + i" class="share-detail__line">
                    <span class="share-detail__mn"><MnText :text="p.text" /></span>
                    <span class="share-detail__zh">{{ p.zh }}</span>
                  </p>
                </div>
              </div>
            </li>
          </ul>

          <!-- 语法册：标题 + 摘要 + 正文 / 表格 / 例句 / 提示。
               不像词条那样左右分栏 —— 语法条目是成段的说明文，
               宽度给足才读得下去。 -->
          <ul v-else class="share-grammar">
            <li v-for="e in visibleGrammar" :key="e.id" class="sg-item">
              <header class="sg-head">
                <h3 class="sg-title">{{ e.title }}</h3>
                <span v-if="e.en" class="sg-en">{{ e.en }}</span>
              </header>
              <p v-if="e.summary" class="sg-summary">{{ e.summary }}</p>
              <p v-for="(p, i) in e.body" :key="'p' + i" class="sg-p">{{ p }}</p>

              <div v-if="e.table" class="sg-table-wrap">
                <table class="sg-table">
                  <thead>
                    <tr><th v-for="(h, i) in e.table.head" :key="'h' + i">{{ h }}</th></tr>
                  </thead>
                  <tbody>
                    <tr v-for="(row, ri) in e.table.rows" :key="'r' + ri">
                      <td v-for="(cell, ci) in row" :key="'c' + ci"><MnText :text="cell" /></td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div v-if="e.examples?.length" class="sg-block">
                <span class="sg-label"><T>例句</T></span>
                <p v-for="(ex, i) in e.examples" :key="'e' + i" class="sg-ex">
                  <span class="sg-ex__mn"><MnText :text="ex.mn" /></span>
                  <span class="sg-ex__zh">{{ ex.zh }}</span>
                  <span v-if="ex.note" class="sg-ex__note">{{ ex.note }}</span>
                </p>
              </div>

              <div v-if="e.tips?.length" class="sg-block">
                <span class="sg-label"><T>注意</T></span>
                <ul class="sg-tips">
                  <li v-for="(t, i) in e.tips" :key="'t' + i">{{ t }}</li>
                </ul>
              </div>
            </li>
          </ul>

          <div v-if="hasMore" class="share-more">
            <button type="button" class="s-btn" @click="shown += PAGE">
              加载更多（还有 {{ filteredCount - shown }}<T>条</T>）
            </button>
          </div>
          <p v-else-if="filteredCount > PAGE" class="share-note share-note--center">
            已经到底了（共 {{ filteredCount }}<T>条</T>）
          </p>
        </section>

        <!-- 底部：分享码本身 + 行动号召 -->
        <section class="share-card share-card--foot">
          <div class="share-code">
            <span class="share-code__label"><T>分享码</T></span>
            <span class="share-code__value">{{ codeLabel }}</span>
            <button type="button" class="s-btn" @click="copyCode"><T>复制</T></button>
          </div>
          <p class="share-note">
            把这个码发给朋友，他们在首页输一下就能打开这份{{ kind === 'wordbook' ? '单词本' : '语法册' }}，不用登录；收藏到自己名下才需要账号。
            <template v-if="book.favoriteCount === 0"> <T>还是第一个收藏它的人。</T></template>
          </p>
          <div class="share-cta">
            <RouterLink v-if="!user.isLoggedIn" :to="{ name: 'login', query: { redirect: `/s/${shareCode}` } }" class="s-btn s-btn--primary">
              <T>注册并收藏这份单词本</T>
            </RouterLink>
            <RouterLink v-else to="/main" class="s-btn">
              {{ kind === 'wordbook' ? '回我的词库' : '回我的语法库' }}
            </RouterLink>
          </div>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* 父级（App.vue）把高度锁在视口内，所以滚动条要自己管 */
.share {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  gap: 0.9rem;
}

/* ── 顶栏 ─────────────────────────────────────────────── */
.share-top {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0 0.25rem 0.7rem;
  border-bottom: 1px solid #eef2f7;
}
.share-brand {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  min-width: 0;
}
.share-brand__mark {
  display: grid;
  place-items: center;
  width: 2.2rem;
  height: 2.2rem;
  border-radius: 12px;
  background: linear-gradient(140deg, #58cc02, #3f8f02);
  color: #fff;
  font-size: 1.25rem;
  line-height: 1;
}
.share-brand__text {
  display: flex;
  flex-direction: column;
  line-height: 1.3;
  min-width: 0;
}
.share-brand__text b {
  font-size: 0.98rem;
  letter-spacing: 0.14em;
  color: #24313f;
}
.share-brand__text i {
  font-style: normal;
  font-size: 0.6rem;
  letter-spacing: 0.2em;
  color: #9aa8b6;
}
.share-top__ops {
  display: flex;
  gap: 0.45rem;
  flex-shrink: 0;
}

/* ── 滚动区 ───────────────────────────────────────────── */
.share-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  padding: 0.1rem 0.2rem 1.4rem;
  max-width: 62rem;
  width: 100%;
  margin: 0 auto;
}

/* ── 卡片 ─────────────────────────────────────────────── */
.share-card {
  padding: 1.1rem 1.25rem;
  background: rgb(255 255 255 / 0.97);
  border: 2px solid #e8eef5;
  border-radius: 20px;
  box-shadow: 0 10px 28px rgb(31 58 95 / 0.06);
}
.share-card--center {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.6rem;
  text-align: center;
  padding: 2.6rem 1.5rem;
}
.share-card--foot {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

/* ── 头部 ─────────────────────────────────────────────── */
.share-hero {
  position: relative;
  padding: 1.4rem 1.5rem 1.2rem;
  border-radius: 22px;
  border: 2px solid #e3f3d5;
  background:
    radial-gradient(120% 140% at 100% 0%, rgb(240 251 228 / 0.9), transparent 60%),
    rgb(255 255 255 / 0.97);
  box-shadow: 0 12px 30px rgb(63 143 2 / 0.07);
}
.share-hero__kicker {
  margin: 0 0 0.35rem;
  font-size: 0.62rem;
  letter-spacing: 0.26em;
  color: #a8b6c4;
}
.share-hero__title {
  margin: 0;
  font-size: 1.7rem;
  line-height: 1.35;
  letter-spacing: 0.04em;
  color: #1f2c39;
  word-break: break-word;
}
.share-hero__desc {
  margin: 0.45rem 0 0;
  font-size: 0.86rem;
  line-height: 1.7;
  color: #5b6b7c;
  max-width: 44rem;
}
.share-hero__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.7rem;
  margin-top: 1rem;
  padding-top: 0.9rem;
  border-top: 1px dashed #e4eddd;
}
.share-author {
  display: flex;
  align-items: center;
  gap: 0.55rem;
}
.share-author__text {
  display: flex;
  flex-direction: column;
  line-height: 1.3;
}
.share-author__text b {
  font-size: 0.86rem;
  color: #24313f;
}
.share-author__text i {
  font-style: normal;
  font-size: 0.66rem;
  letter-spacing: 0.14em;
  color: #9aa8b6;
}
.share-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  list-style: none;
  margin: 0;
  padding: 0;
}
.share-chips li {
  padding: 0.2rem 0.55rem;
  border-radius: 999px;
  background: #f4f9ef;
  border: 1px solid #e1f0d3;
  font-size: 0.72rem;
  color: #4c7a20;
  white-space: nowrap;
}
.share-hero__ops {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
  margin-top: 1rem;
}
.share-hint {
  font-size: 0.72rem;
  color: #8a99a8;
}
.share-toast {
  margin: 0.7rem 0 0;
  padding: 0.45rem 0.7rem;
  border-radius: 10px;
  background: #f0fbe4;
  border: 1px solid #cdeeb0;
  font-size: 0.78rem;
  color: #3f8f02;
}

/* ── 工具条 ───────────────────────────────────────────── */
.share-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
  margin-bottom: 0.8rem;
}
.share-search {
  flex: 1 1 16rem;
  min-width: 0;
  padding: 0.55rem 0.8rem;
  border: 1px solid #e2e9f0;
  border-radius: 10px;
  background: #fbfdff;
  color: #33465c;
  font-size: 0.85rem;
  outline: none;
}
.share-search:focus {
  border-color: #58cc02;
  background: #fff;
  box-shadow: 0 0 0 2px rgb(88 204 2 / 0.16);
}
.share-count {
  font-size: 0.74rem;
  color: #8a99a8;
  white-space: nowrap;
}

/* ── 词条 ─────────────────────────────────────────────── */
.share-entries {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}
.share-entry {
  display: flex;
  align-items: flex-start;
  gap: 0.9rem;
  padding: 0.7rem 0.85rem;
  border: 1px solid #eff3f8;
  border-radius: 14px;
  background: #fdfefe;
}
/* 蒙文竖排块：宽度由列数决定，不参与拉伸 */
.share-entry__mn {
  flex: none;
  max-width: 45%;
  font-size: 1.05rem;
  color: #1f2c39;
}
.share-entry__body {
  flex: 1;
  min-width: 0;
}
.share-entry__top {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.5rem;
  min-height: 1.2rem;
}
.share-entry__phon {
  font-size: 0.8rem;
  color: #58cc02;
}
.share-entry__tag {
  font-size: 0.7rem;
  color: #6b7a8c;
  padding: 0.1rem 0.4rem;
  border-radius: 6px;
  background: #f3f7fb;
}
.share-entry__meaning {
  margin: 0.25rem 0 0;
  font-size: 0.9rem;
  color: #33465c;
}
.share-entry__note {
  margin: 0.3rem 0 0;
  font-size: 0.78rem;
  line-height: 1.65;
  color: #8a5a00;
  padding-left: 0.5rem;
  border-left: 2px solid #f0dca8;
}
.share-detail {
  display: flex;
  align-items: flex-start;
  gap: 0.6rem;
  margin-top: 0.45rem;
}
.share-detail__label {
  flex: none;
  font-size: 0.68rem;
  letter-spacing: 0.1em;
  color: #a8b6c4;
  padding-top: 0.15rem;
}
.share-detail__line {
  margin: 0 0 0.25rem;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.4rem;
  font-size: 0.8rem;
  color: #4b5b6b;
}
.share-detail__tag {
  font-size: 0.68rem;
  color: #58cc02;
  padding: 0.05rem 0.35rem;
  border: 1px solid #d8f0c3;
  border-radius: 5px;
}
.share-detail__mn {
  color: #2b3b4b;
}
.share-detail__zh {
  color: #4b5b6b;
}
.share-detail__src {
  font-size: 0.7rem;
  color: #a8b6c4;
}
.share-more {
  display: flex;
  justify-content: center;
  padding-top: 0.9rem;
}

/* ── 底部链接条 ───────────────────────────────────────── */
.share-code {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
}
.share-code__label {
  font-size: 0.68rem;
  letter-spacing: 0.14em;
  color: #a8b6c4;
  white-space: nowrap;
}
/* 码牌：等宽 + 大字距。访客可能是照着别人手抄的码核对，字形必须一眼分得清 */
.share-code__value {
  flex: 1 1 12rem;
  min-width: 0;
  padding: 0.45rem 0.7rem;
  border: 1px dashed #cfe3d3;
  border-radius: 8px;
  background: #fbfff7;
  color: #2f7d02;
  font-family: ui-monospace, "Consolas", "SF Mono", "Menlo", monospace;
  font-size: 1rem;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-align: center;
}
.share-cta {
  display: flex;
  gap: 0.5rem;
  padding-top: 0.4rem;
}

/* ── 通用 ─────────────────────────────────────────────── */
.share-note {
  margin: 0.15rem 0;
  font-size: 0.78rem;
  line-height: 1.75;
  color: #6b7a8c;
}
.share-note--center {
  text-align: center;
  padding-top: 0.8rem;
}
.share-empty__title {
  margin: 0;
  font-size: 1.2rem;
  letter-spacing: 0.08em;
  color: #24313f;
}
.s-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.5rem 0.9rem;
  border: 1px solid #a5ed6e;
  border-radius: 9px;
  background: #fff;
  color: #58cc02;
  font-size: 0.78rem;
  letter-spacing: 0.06em;
  white-space: nowrap;
  text-decoration: none;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.s-btn:hover:not(:disabled) {
  background: #f0fbe5;
}
.s-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.s-btn--primary {
  background: #58cc02;
  border-color: #58cc02;
  color: #fff;
}
.s-btn--primary:hover:not(:disabled) {
  background: #4bb302;
}
.s-btn--ghost {
  border-color: #e2e9f0;
  color: #6b7a8c;
}
.s-btn--ghost:hover {
  background: #f5f9fc;
  color: #3f8f02;
}

/* 窄屏：顶栏折行，卡片收窄内边距 */
@media (max-width: 640px) {
  .share-top {
    flex-wrap: wrap;
  }
  .share-hero {
    padding: 1.1rem 1rem;
  }
  .share-hero__title {
    font-size: 1.35rem;
  }
  .share-card {
    padding: 0.9rem 0.85rem;
  }
}

/* ── 语法册正文（P4.10）──────────────────────────────────
   语法条目是成段说明文：单栏、行高放宽，表格横向可滚。 */
.share-grammar {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}
.sg-item {
  padding: 0.9rem 1rem 1rem;
  border: 1px solid #eef2f7;
  border-radius: 14px;
  background: #fff;
}
.sg-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
  padding-bottom: 0.45rem;
  margin-bottom: 0.55rem;
  border-bottom: 1px dashed #eef2f7;
}
.sg-title {
  margin: 0;
  font-size: 0.98rem;
  letter-spacing: 0.04em;
  color: #24313f;
}
.sg-en {
  font-size: 0.58rem;
  letter-spacing: 0.2em;
  color: #c9d4de;
}
.sg-summary {
  margin: 0 0 0.55rem;
  font-size: 0.8rem;
  line-height: 1.75;
  color: #6b7a8c;
}
.sg-p {
  margin: 0 0 0.5rem;
  font-size: 0.84rem;
  line-height: 1.9;
  color: #40536a;
}
.sg-table-wrap {
  margin: 0.6rem 0;
  overflow-x: auto;
  border: 1px solid #eef2f7;
  border-radius: 10px;
}
.sg-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.78rem;
  color: #40536a;
}
.sg-table th {
  padding: 0.45rem 0.6rem;
  background: #f6faf3;
  font-weight: 400;
  font-size: 0.7rem;
  letter-spacing: 0.08em;
  color: #6b8a4f;
  text-align: left;
  white-space: nowrap;
}
.sg-table td {
  padding: 0.42rem 0.6rem;
  border-top: 1px solid #f1f5f8;
  vertical-align: top;
  line-height: 1.7;
}
.sg-block {
  margin-top: 0.75rem;
}
.sg-label {
  display: block;
  margin-bottom: 0.3rem;
  font-size: 0.64rem;
  letter-spacing: 0.16em;
  color: #a8b6c4;
}
.sg-ex {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.45rem;
  margin: 0 0 0.35rem;
  padding: 0.35rem 0.55rem;
  border-radius: 8px;
  background: #f9fcf7;
  font-size: 0.82rem;
}
.sg-ex__mn {
  color: #1f2c39;
  font-size: 0.88rem;
}
.sg-ex__zh {
  color: #4b5b6b;
}
.sg-ex__note {
  font-size: 0.7rem;
  color: #9aa8b6;
}
.sg-tips {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.sg-tips li {
  position: relative;
  padding: 0.4rem 0.6rem 0.4rem 1.4rem;
  border-radius: 8px;
  background: #fffaf0;
  border: 1px solid #f6e8c8;
  font-size: 0.78rem;
  line-height: 1.75;
  color: #8a5a00;
}
.sg-tips li::before {
  content: '!';
  position: absolute;
  left: 0.55rem;
  top: 0.45rem;
  width: 0.95rem;
  height: 0.95rem;
  border-radius: 50%;
  background: #f2c230;
  color: #fff;
  font-size: 0.62rem;
  line-height: 0.95rem;
  text-align: center;
}
</style>
