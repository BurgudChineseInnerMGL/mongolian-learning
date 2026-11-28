<script setup lang="ts">
/**
 * 语法库面板（P4.10 重写）：左栏语法册 + 分类 / 右栏条目。
 *
 * 与词库面板同构：
 *   · 左栏是"容器"（内置语法库 + 我的册 + 收藏来的副本），右栏是选中册的条目；
 *   · 册可以新建 / 改名 / 删除 / 公开 / 分享码；条目可以增删改、批量导入导出；
 *   · 内置库 isSystem=1 只有站主能写，普通用户看到的是只读的参考内容，
 *     想改就「收藏一份副本」——收藏是快照，之后随便改。
 *
 * 为什么分类仍然留在左栏：
 *   内置库有 25 条、按 6 个语法类分；把分类做成右栏顶部的一排胶囊，
 *   读长条目时就会被挤到视野外。左栏固定，翻到一半也能直接换类。
 *
 * 数据来源全部走接口（内容已经入库），页面不再 import 静态 grammar.ts。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useGrammarStore } from '@/stores/grammar'
import { useUserStore } from '@/stores/user'
import { ApiError } from '@/api/client'
import { favoritePublicGrammar } from '@/api/public'
import type { GrammarEntryInput } from '@/api/grammar'
import {
  downloadGrammarFile,
  grammarFileName,
  guessGrammarKind,
  parseGrammarFile,
  type GrammarFileKind,
} from '@/utils/grammarTransfer'
import MnText from '@/components/MnText.vue'
import GrammarEntryModal from '@/components/GrammarEntryModal.vue'
import GrammarShareModal from '@/components/GrammarShareModal.vue'
import type { GrammarBook, GrammarEntry } from '@/types'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const store = useGrammarStore()
const user = useUserStore()
const emit = defineEmits<{ (e: 'toast', kind: 'ok' | 'warn' | 'err', text: string): void }>()

const ALL = 'all'

const activeCat = ref<string>(ALL)
const q = ref('')
const openId = ref<number | null>(null)

/** 新建册 */
const createOpen = ref(false)
const newName = ref('')
const newDesc = ref('')

/** 内联改名 */
const renaming = ref(false)
const renameName = ref('')
const renameDesc = ref('')

/** 导入：文件选择框用 ref 触发 */
const fileInput = ref<HTMLInputElement | null>(null)
const importing = ref(false)

const book = computed(() => store.openBook)
const entries = computed(() => store.entries)
const isAdmin = computed(() => user.user?.role === 'admin')
/** 内置库：站主可写，其他人只读 */
const readOnly = computed(() => Boolean(book.value?.isSystem) && !isAdmin.value)

/** 当前册里每个分类的条数（左栏角标） */
const counts = computed(() => {
  const map = new Map<string, number>()
  for (const e of entries.value) map.set(e.category, (map.get(e.category) ?? 0) + 1)
  return map
})

/** 分类元数据按后端给的顺序；只显示有内容的分类 + 一个"全部" */
const catList = computed(() =>
  store.categories
    .map((c) => ({ ...c, count: counts.value.get(c.id) ?? 0 }))
    .filter((c) => c.count > 0)
)

const searching = computed(() => q.value.trim().length > 0)

/** 搜索文本：标题 / 摘要 / 正文 / 例句 / 提示 都能命中 */
function entryText(e: GrammarEntry) {
  return [
    e.title,
    e.en,
    e.summary,
    ...e.body,
    ...e.examples.flatMap((x) => [x.mn, x.zh, x.note ?? '']),
    ...e.tips,
  ]
    .join(' ')
    .toLowerCase()
}

const list = computed<GrammarEntry[]>(() => {
  const needle = q.value.trim().toLowerCase()
  const base = needle
    ? entries.value.filter((e) => entryText(e).includes(needle))
    : activeCat.value === ALL
      ? entries.value
      : entries.value.filter((e) => e.category === activeCat.value)
  return base
})

const activeCatMeta = computed(() => store.categories.find((c) => c.id === activeCat.value) ?? null)
const catLabel = (id: string) => store.categories.find((c) => c.id === id)?.label ?? id

/** 换册 / 换分类 / 搜索时默认摊开第一条 —— 进来就有内容 */
watch(
  () => [book.value?.id, activeCat.value, q.value] as const,
  () => {
    const first = list.value[0]
    openId.value = first ? first.id : null
  },
  { immediate: true }
)

onMounted(() => {
  if (store.books.length === 0) void store.loadBooks()
  void store.loadCategories()
})

/* ── 册的操作 ─────────────────────────────────────────── */
function pickBook(b: GrammarBook) {
  if (book.value?.id === b.id) return
  activeCat.value = ALL
  q.value = ''
  renaming.value = false
  void store.open(b.id)
}

function pickCat(id: string) {
  activeCat.value = id
  q.value = ''
}

function toggle(entry: GrammarEntry) {
  openId.value = openId.value === entry.id ? null : entry.id
}

async function createBook() {
  const name = newName.value.trim()
  if (!name) return
  const created = await store.createBook(name, newDesc.value.trim())
  if (!created) {
    emit('toast', 'err', store.error || '新建失败')
    return
  }
  newName.value = ''
  newDesc.value = ''
  createOpen.value = false
  activeCat.value = ALL
  emit('toast', 'ok', `已新建「${created.name}」`)
}

function startRename() {
  const b = book.value
  if (!b) return
  renameName.value = b.name
  renameDesc.value = b.description
  renaming.value = true
}

async function saveRename() {
  const b = book.value
  if (!b) return
  const name = renameName.value.trim()
  if (!name) return
  const updated = await store.renameBook(b.id, name, renameDesc.value.trim())
  if (!updated) {
    emit('toast', 'err', store.error || '改名失败')
    return
  }
  renaming.value = false
  emit('toast', 'ok', '已保存')
}

async function removeBook() {
  const b = book.value
  if (!b || b.isSystem) return
  if (!window.confirm(`删除语法册「${b.name}」？\n\n其中的 ${b.entryCount} 条语法条目会一起删掉，不能撤销。`)) return
  const ok = await store.removeBook(b.id)
  if (ok) emit('toast', 'ok', '已删除')
  else emit('toast', 'err', store.error || '删除失败')
}

async function removeEntry(entry: GrammarEntry) {
  if (!window.confirm(`删除条目「${entry.title}」？`)) return
  const ok = await store.removeEntry(entry)
  if (ok) emit('toast', 'ok', '条目已删除')
  else emit('toast', 'err', store.error || '删除失败')
}

/* ── 收藏副本（内置库 / 别人的公开册）─────────────────── */
const copying = ref(false)
async function copyToMine() {
  const b = book.value
  if (!b || copying.value) return
  copying.value = true
  try {
    const res = await favoritePublicGrammar(b.id)
    await store.loadBooks()
    await store.open(res.ownBook.id)
    emit('toast', 'ok', `已复制到「${res.ownBook.name}」，之后可以随便改`)
  } catch (err) {
    emit('toast', 'err', err instanceof ApiError ? err.message : '复制失败')
  } finally {
    copying.value = false
  }
}

/* ── 导入 / 导出 ────────────────────────────────────────
   三种格式都能进能出：
     JSON     无损备份（含表格、方向），导出原样导回来
     Markdown 给人读和改，`### 例句` 就是例句块
     CSV      给 Excel，一行一条
   导入时按扩展名猜格式，猜不出再按内容猜 ——
   从别处拿来的 .md / .csv 通常也能直接读。 */
function triggerImport() {
  if (readOnly.value) return
  fileInput.value?.click()
}

async function onFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (file.size > 4 * 1024 * 1024) {
    emit('toast', 'warn', '文件超过 4MB，请拆小一点')
    return
  }
  importing.value = true
  try {
    const text = await file.text()
    const kind = guessGrammarKind(file.name, text)
    const parsed = parseGrammarFile(kind, text)
    if (!parsed || parsed.entries.length === 0) {
      emit('toast', 'err', `认不出这个文件（按 ${kind.toUpperCase()} 读的）：需要标题，且至少一条条目`)
      return
    }
    const res = await store.importParsed(parsed.entries)
    if (!res) {
      emit('toast', 'err', store.error || '导入失败')
      return
    }
    const parts = [`导入 ${res.added} 条`]
    if (res.duplicates) parts.push(`跳过重名 ${res.duplicates}`)
    if (res.invalid) parts.push(`格式不对 ${res.invalid}`)
    if (res.overflow) parts.push(`超出上限 ${res.overflow}`)
    emit('toast', res.added > 0 ? 'ok' : 'warn', parts.join('，'))
  } finally {
    importing.value = false
  }
}

const exportOpen = ref(false)

function exportAs(kind: GrammarFileKind) {
  exportOpen.value = false
  const b = book.value
  if (!b) return
  const text = store.exportText(kind)
  if (!text) return
  downloadGrammarFile(grammarFileName(b.name, kind), kind, text)
  emit('toast', 'ok', `已导出 ${entries.value.length} 条（${kind.toUpperCase()}）`)
}

/* ── 单条的方向：竖排时正文与例句按竖列读，列左→右推进 ────────── */
const flippingId = ref<number | null>(null)

async function flipDir(e: GrammarEntry) {
  if (flippingId.value !== null) return
  const next = e.dir === 'v' ? 'h' : 'v'
  const prev = e.dir
  e.dir = next
  flippingId.value = e.id
  const ok = await store.setEntryDir(e.id, next)
  if (!ok) e.dir = prev
  flippingId.value = null
}

/* ── 徽章文案 ─────────────────────────────────────────── */
function bookBadge(b: GrammarBook): { text: string; tone: string } {
  if (b.isSystem) return { text: '内置', tone: 'sys' }
  if (b.visibility === 'hidden') return { text: '已下架', tone: 'bad' }
  if (b.visibility === 'public') {
    if (b.reviewStatus === 'approved') return { text: '已公开', tone: 'ok' }
    if (b.reviewStatus === 'pending') return { text: '审核中', tone: 'wait' }
    if (b.reviewStatus === 'rejected') return { text: '未通过', tone: 'bad' }
    return { text: '公开', tone: 'wait' }
  }
  if (b.visibility === 'unlisted') return { text: '凭码可见', tone: 'ok' }
  return { text: '私有', tone: 'mute' }
}
</script>

<template>
  <div class="gr">
    <!-- 左：语法册 + 分类 -->
    <aside class="gr-nav">
      <div class="gr-books">
        <p class="gr-nav__title"><T>语法册</T></p>
        <button
          v-for="b in store.books"
          :key="b.id"
          type="button"
          class="gb"
          :class="{ 'is-on': book?.id === b.id }"
          @click="pickBook(b)"
        >
          <span class="gb__main">
            <b class="gb__name">{{ b.name }}</b>
            <i class="gb__desc">{{ b.description || '（没有描述）' }}</i>
          </span>
          <span class="gb__side">
            <span class="gb__n">{{ b.entryCount }}</span>
            <span class="gb__badge" :class="'gb__badge--' + bookBadge(b).tone"><T :k="bookBadge(b).text" /></span>
          </span>
        </button>

        <p v-if="store.loading" class="gr-nav__note"><T>加载中…</T></p>
        <p v-else-if="store.books.length === 0" class="gr-nav__note"><T>还没有语法册，点下面新建一本。</T></p>

        <!-- 新建 -->
        <div v-if="!createOpen" class="gb-actions">
          <button type="button" class="gb-btn gb-btn--main" @click="createOpen = true"><T>＋ 新建语法册</T></button>
        </div>
        <div v-else class="gb-create">
          <input v-model="newName" class="gr-search" maxlength="40" :placeholder="t('语法册名字')" @keyup.enter="createBook" />
          <input v-model="newDesc" class="gr-search" maxlength="200" :placeholder="t('描述（可留空）')" />
          <div class="gb-actions">
            <button type="button" class="gb-btn" @click="createOpen = false"><T>取消</T></button>
            <button
              type="button"
              class="gb-btn gb-btn--main"
              :disabled="store.busy || !newName.trim()"
              @click="createBook"
            ><T>创建</T></button>
          </div>
        </div>
      </div>

      <!-- 分类 -->
      <p class="gr-nav__title gr-nav__title--gap">
        <T>分类</T>
        <span v-if="book" class="gr-nav__count">{{ entries.length }}</span>
      </p>
      <nav class="gr-nav__list gr-cat-list">
        <button type="button" class="gr-cat" :class="{ 'is-on': !searching && activeCat === ALL }" @click="pickCat(ALL)">
          <span class="gr-cat__main"><b><T>全部</T></b><i>ALL</i></span>
          <span class="gr-cat__n">{{ entries.length }}</span>
        </button>
        <button
          v-for="c in catList"
          :key="c.id"
          type="button"
          class="gr-cat"
          :class="{ 'is-on': !searching && activeCat === c.id }"
          @click="pickCat(c.id)"
        >
          <span class="gr-cat__main">
            <b>{{ c.label }}</b>
            <i>{{ c.en }}</i>
          </span>
          <span class="gr-cat__n">{{ c.count }}</span>
        </button>
      </nav>

      <p class="gr-nav__note">
        <template v-if="book?.isSystem">
          <T>内置语法库所有人可读。</T>{{ t(isAdmin ? '你是站主，可以直接改。' : '想改内容就「收藏一份副本」，副本归你。') }}
        </template>
        <template v-else>
          <T>语法册归你所有，可以改、可以分享；公开后别人能在「公共资源」里收藏。</T>
        </template>
      </p>
    </aside>

    <!-- 右：条目 -->
    <section class="gr-main">
      <header class="gr-head">
        <div class="gr-head__left">
          <template v-if="renaming">
            <input v-model="renameName" class="gr-search gr-search--head" maxlength="40" />
            <input v-model="renameDesc" class="gr-search gr-search--head" maxlength="200" :placeholder="t('描述')" />
            <div class="gr-head__ops">
              <button type="button" class="gb-btn" @click="renaming = false"><T>取消</T></button>
              <button type="button" class="gb-btn gb-btn--main" :disabled="store.busy" @click="saveRename"><T>保存</T></button>
            </div>
          </template>
          <template v-else>
            <h3 class="gr-head__title">{{ book?.name || '语法库' }}</h3>
            <p v-if="book?.description" class="gr-head__desc">{{ book.description }}</p>
            <p class="gr-head__meta">
              {{ searching ? '搜索结果' : activeCatMeta ? activeCatMeta.label : '全部' }} · {{ list.length }}<T>条</T>
              <span v-if="book?.isSystem" class="gr-tag"><T>内置</T></span>
              <span v-if="readOnly" class="gr-tag gr-tag--mute"><T>只读</T></span>
            </p>
          </template>
        </div>

        <div v-if="!renaming && book" class="gr-head__ops">
          <button v-if="!readOnly" type="button" class="gb-btn gb-btn--main" @click="store.startAdd()"><T>＋ 加条目</T></button>
          <button v-if="!readOnly" type="button" class="gb-btn" @click="triggerImport">
            {{ importing ? '导入中…' : '导入' }}
          </button>
          <div class="gb-export">
            <button
              type="button"
              class="gb-btn"
              :disabled="entries.length === 0"
              :aria-expanded="exportOpen"
              @click="exportOpen = !exportOpen"
            >
              <T>导出 ⌄</T>
            </button>
            <div v-if="exportOpen" class="gb-export__menu">
              <button type="button" @click="exportAs('json')"><T>JSON（无损备份）</T></button>
              <button type="button" @click="exportAs('markdown')"><T>Markdown（可读可改）</T></button>
              <button type="button" @click="exportAs('csv')">CSV（Excel）</button>
            </div>
          </div>
          <button v-if="readOnly" type="button" class="gb-btn" :disabled="copying" @click="copyToMine">
            {{ copying ? '复制中…' : '收藏一份副本' }}
          </button>
          <template v-if="!book.isSystem">
            <button type="button" class="gb-btn" @click="store.startShare(book)"><T>分享 / 公开</T></button>
            <button type="button" class="gb-btn" @click="startRename"><T>改名</T></button>
            <button type="button" class="gb-btn gb-btn--danger" @click="removeBook"><T>删除</T></button>
          </template>
          <button v-else-if="isAdmin" type="button" class="gb-btn" @click="startRename"><T>改名</T></button>
        </div>
      </header>

      <input
        ref="fileInput"
        type="file"
        accept=".json,.md,.markdown,.csv,application/json,text/markdown,text/csv"
        class="gr-file"
        @change="onFile"
      />

      <div class="gr-toolbar">
        <input v-model="q" class="gr-search" data-dir="off" :placeholder="t('搜语法点 / 例句 / 正文…')" />
        <span class="gr-toolbar__n">{{ list.length }}<T>条</T></span>
      </div>

      <p v-if="store.error" class="gr-empty gr-empty--err">{{ store.error }}</p>
      <p v-else-if="store.entriesLoading" class="gr-empty"><T>加载中…</T></p>
      <p v-else-if="!book" class="gr-empty"><T>左边选一本语法册，条目就显示在这里。</T></p>
      <p v-else-if="searching && list.length === 0" class="gr-empty">
        没找到匹配「{{ q.trim() }}」的条目。试试搜后缀，比如「-аар」「属格」「байна」。
      </p>
      <p v-else-if="list.length === 0" class="gr-empty">
        <template v-if="readOnly"><T>这个分类还没有条目。</T></template>
        <template v-else><T>这本语法册还是空的，点右上角「＋ 加条目」写第一条。</T></template>
      </p>

      <ul v-else class="gr-items gr-list">
        <li v-for="e in list" :key="e.id" class="gr-item" :class="{ 'is-open': openId === e.id }">
          <div class="gr-item__row">
            <button type="button" class="gr-item__head" @click="toggle(e)">
              <span class="gr-item__lead">
                <b class="gr-item__title">{{ e.title }}</b>
                <span class="gr-item__summary">{{ e.summary }}</span>
                <span v-if="searching" class="gr-item__cat">{{ catLabel(e.category) }}</span>
              </span>
              <span class="gr-item__chev" :class="{ 'is-open': openId === e.id }">⌄</span>
            </button>
            <div class="gr-item__ops">
              <!-- 竖排是给传统蒙文用的：正文与例句按竖列排，向右翻 -->
              <button
                type="button"
                class="gb-btn gb-btn--sm gb-btn--dir"
                :class="{ 'is-v': e.dir === 'v' }"
                :disabled="flippingId !== null"
                :title="e.dir === 'v' ? '现在是竖排，点一下转横排' : '现在是横排，点一下转竖排'"
                @click="flipDir(e)"
              >
                {{ t(e.dir === 'v' ? '⇅ 竖排' : '⇅ 横排') }}
              </button>
              <template v-if="!readOnly">
                <button type="button" class="gb-btn gb-btn--sm" @click="store.startEdit(e)"><T>编辑</T></button>
                <button type="button" class="gb-btn gb-btn--sm gb-btn--danger" @click="removeEntry(e)"><T>删除</T></button>
              </template>
            </div>
          </div>

          <div v-if="openId === e.id" class="gr-item__body" :class="{ 'is-v': e.dir === 'v' }">
            <p v-for="(p, i) in e.body" :key="'p' + i" class="gr-p">{{ p }}</p>
            <p v-if="e.body.length === 0 && !e.table && !e.examples?.length" class="gr-p gr-p--mute">
              <T>（这条还没有正文）</T>
            </p>

            <div v-if="e.table" class="gr-table-wrap">
              <table class="gr-table">
                <thead>
                  <tr>
                    <th v-for="(h, i) in e.table.head" :key="'h' + i">{{ h }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(row, ri) in e.table.rows" :key="'r' + ri">
                    <td v-for="(cell, ci) in row" :key="'c' + ci"><MnText :text="cell" /></td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div v-if="e.examples?.length" class="gr-examples">
              <p class="gr-sub"><T>例句</T></p>
              <ul>
                <li v-for="(ex, i) in e.examples" :key="'e' + i" class="gr-ex">
                  <span class="gr-ex__mn"><MnText :text="ex.mn" /></span>
                  <span class="gr-ex__zh">{{ ex.zh }}</span>
                  <span v-if="ex.note" class="gr-ex__note">{{ ex.note }}</span>
                </li>
              </ul>
            </div>

            <div v-if="e.tips?.length" class="gr-tips">
              <p class="gr-sub"><T>注意</T></p>
              <ul>
                <li v-for="(t, i) in e.tips" :key="'t' + i">{{ t }}</li>
              </ul>
            </div>

            <p class="gr-item__en">{{ e.en }}</p>
          </div>
        </li>
      </ul>
    </section>

    <GrammarEntryModal @toast="(kind, text) => emit('toast', kind, text)" />
    <GrammarShareModal @toast="(kind, text) => emit('toast', kind, text)" />
  </div>
</template>

<style scoped>
/* 左窄右宽，和词库 / 公共资源同一套比例 */
.gr {
  display: grid;
  grid-template-columns: minmax(min(100%, 13rem), 17rem) minmax(0, 1fr);
  gap: 1.2rem;
  align-items: start;
  min-height: 0;
}

/* ── 左栏 ─────────────────────────────────────────────── */
.gr-nav {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  min-width: 0;
}
.gr-books {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  min-width: 0;
}
.gr-nav__title {
  margin: 0 0 0.15rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 0.64rem;
  letter-spacing: 0.2em;
  color: #a8b6c4;
}
.gr-nav__title--gap {
  margin-top: 0.7rem;
}
.gr-nav__count {
  letter-spacing: 0;
  color: #c9d4de;
}
.gb {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.45rem;
  padding: 0.45rem 0.55rem;
  border: 1px solid transparent;
  border-radius: 11px;
  background: rgb(255 255 255 / 0.55);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.gb:hover {
  background: rgb(255 255 255 / 0.92);
  border-color: var(--brand-accent-line, #dbe9c9);
}
.gb.is-on {
  background: var(--brand-accent-soft, #f0fbe4);
  border-color: var(--brand-accent-lift, #a5ed6e);
  box-shadow: inset 3px 0 0 var(--brand-accent, #58cc02);
}
.gb__main {
  display: flex;
  flex-direction: column;
  gap: 0.06rem;
  min-width: 0;
}
.gb__name {
  font-size: 0.82rem;
  color: #24313f;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gb.is-on .gb__name {
  color: var(--brand-accent-ink, #3f8f02);
}
.gb__desc {
  font-style: normal;
  font-size: 0.66rem;
  color: #8a99a8;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gb__side {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0.12rem;
}
.gb__n {
  min-width: 1.2rem;
  text-align: center;
  padding: 0.02rem 0.3rem;
  border-radius: 999px;
  background: #f1f6fb;
  font-size: 0.64rem;
  color: #8a99a8;
}
.gb__badge {
  padding: 0.02rem 0.32rem;
  border-radius: 6px;
  font-size: 0.58rem;
  letter-spacing: 0.04em;
  white-space: nowrap;
}
.gb__badge--sys {
  background: #eef2f7;
  color: #5b6b7b;
}
.gb__badge--ok {
  background: var(--brand-accent-soft, #f0fbe4);
  color: var(--brand-accent-ink, #3f8f02);
}
.gb__badge--wait {
  background: #fffaf0;
  color: #8a5a00;
}
.gb__badge--bad {
  background: #fff1f0;
  color: #b3261e;
}
.gb__badge--mute {
  background: #f4f7fa;
  color: #9aa8b6;
}

.gb-actions {
  display: flex;
  gap: 0.35rem;
  margin-top: 0.25rem;
}
.gb-create {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  margin-top: 0.25rem;
}
.gb-btn {
  padding: 0.34rem 0.6rem;
  border: 1px solid #e2e9f0;
  border-radius: 8px;
  background: #fff;
  color: #4b5b6b;
  font-size: 0.72rem;
  white-space: nowrap;
  cursor: pointer;
}
.gb-btn:hover:not(:disabled) {
  border-color: var(--brand-accent-line, #dbe9c9);
  background: var(--brand-accent-soft, #f7fbf2);
}
.gb-btn--main {
  border-color: var(--brand-accent-lift, #a5ed6e);
  color: var(--brand-accent-ink, #3f8f02);
}
.gb-btn--danger {
  color: #b3261e;
}
.gb-btn--danger:hover:not(:disabled) {
  border-color: #f3c2be;
  background: #fff6f5;
}
.gb-btn--sm {
  padding: 0.22rem 0.45rem;
  font-size: 0.68rem;
}
.gb-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

/* 方向钮：竖排时整块变绿，一眼能看出这条现在是竖着读的 */
.gb-btn--dir.is-v {
  border-color: var(--brand-accent-lift, #a5ed6e);
  background: var(--brand-accent-soft, #f0fbe4);
  color: var(--brand-accent-ink, #45a000);
}

/* 导出菜单：点「导出 ⌄」展开三个格式。
   用 absolute + 相对父级定位，不占布局高度，弹出时不会把工具栏顶下去。 */
.gb-export {
  position: relative;
}
.gb-export__menu {
  position: absolute;
  z-index: 20;
  top: calc(100% + 0.25rem);
  right: 0;
  display: flex;
  flex-direction: column;
  min-width: 11rem;
  padding: 0.25rem;
  background: #fff;
  border: 1px solid #e5e5e5;
  border-radius: 8px;
  box-shadow: 0 8px 22px rgb(20 40 60 / 0.12);
}
.gb-export__menu button {
  padding: 0.4rem 0.55rem;
  border: none;
  border-radius: 6px;
  background: none;
  color: #40536a;
  font-size: 0.74rem;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}
.gb-export__menu button:hover {
  background: var(--brand-accent-soft, #f0fbe4);
  color: var(--brand-accent-ink, #45a000);
}

.gr-search {
  width: 100%;
  box-sizing: border-box;
  padding: 0.45rem 0.65rem;
  border: 1px solid #e2e9f0;
  border-radius: 10px;
  background: rgb(255 255 255 / 0.9);
  color: #33465c;
  font-size: 0.8rem;
  outline: none;
}
.gr-search:focus {
  border-color: var(--brand-accent, #58cc02);
  background: #fff;
  box-shadow: 0 0 0 2px rgb(88 204 2 / 0.16);
}
.gr-search--head {
  max-width: 22rem;
}
.gr-file {
  display: none;
}

.gr-nav__list {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.gr-cat {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.42rem 0.55rem;
  border: 1px solid transparent;
  border-radius: 10px;
  background: rgb(255 255 255 / 0.5);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.gr-cat:hover {
  background: rgb(255 255 255 / 0.9);
  border-color: var(--brand-accent-line, #dbe9c9);
}
.gr-cat.is-on {
  background: var(--brand-accent-soft, #f0fbe4);
  border-color: var(--brand-accent-lift, #a5ed6e);
  box-shadow: inset 3px 0 0 var(--brand-accent, #58cc02);
}
.gr-cat__main {
  display: flex;
  flex-direction: column;
  gap: 0.05rem;
  min-width: 0;
  line-height: 1.3;
}
.gr-cat__main b {
  font-size: 0.8rem;
  color: #24313f;
}
.gr-cat__main i {
  font-style: normal;
  font-size: 0.58rem;
  letter-spacing: 0.16em;
  color: #a8b6c4;
}
.gr-cat.is-on .gr-cat__main b {
  color: var(--brand-accent-ink, #3f8f02);
}
.gr-cat__n {
  flex: none;
  min-width: 1.2rem;
  text-align: center;
  padding: 0.02rem 0.3rem;
  border-radius: 999px;
  background: #f1f6fb;
  font-size: 0.64rem;
  color: #8a99a8;
}
.gr-cat.is-on .gr-cat__n {
  background: var(--brand-accent-line, #d9f2c3);
  color: var(--brand-accent-ink, #3f8f02);
}
.gr-nav__note {
  margin: 0.5rem 0 0;
  font-size: 0.66rem;
  line-height: 1.7;
  color: #9aa8b6;
}

/* ── 右栏 ─────────────────────────────────────────────── */
.gr-main {
  min-width: 0;
  padding: 0.9rem 1rem 1.05rem;
  border: 1px solid rgb(88 204 2 / 0.18);
  border-radius: 16px;
  background: rgb(255 255 255 / 0.72);
  /* 和词库右侧一致：条目多时自己滚，左栏不动 */
  max-height: calc(64vh - var(--nav-gap-y, 0rem));
  overflow-y: auto;
}
.gr-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.6rem;
  padding-bottom: 0.55rem;
  margin-bottom: 0.55rem;
  border-bottom: 1px dashed #e2ecdb;
}
.gr-head__left {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 0;
  flex: 1 1 14rem;
}
.gr-head__title {
  margin: 0;
  font-size: 1rem;
  letter-spacing: 0.06em;
  color: #24313f;
}
.gr-head__desc {
  margin: 0;
  font-size: 0.74rem;
  line-height: 1.65;
  color: #6b7a8c;
}
.gr-head__meta {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.68rem;
  letter-spacing: 0.1em;
  color: #a8b6c4;
}
.gr-head__ops {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  flex-shrink: 0;
}
.gr-tag {
  padding: 0.02rem 0.35rem;
  border-radius: 999px;
  background: var(--brand-accent-soft, #f4f9ef);
  border: 1px solid var(--brand-accent-line, #e1f0d3);
  color: var(--brand-accent-ink, #4c7a20);
  letter-spacing: 0;
}
.gr-tag--mute {
  background: #f4f7fa;
  border-color: #e6ecf2;
  color: #8a99a8;
}
.gr-toolbar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.5rem;
}
.gr-toolbar__n {
  flex: none;
  font-size: 0.68rem;
  color: #a8b6c4;
}
.gr-empty {
  margin: 0.5rem 0;
  font-size: 0.8rem;
  line-height: 1.8;
  color: #7f8f9f;
}
.gr-empty--err {
  color: #b3261e;
}
.gr-items {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.gr-item {
  border: 1px solid #eef2f7;
  border-radius: 13px;
  background: rgb(255 255 255 / 0.86);
  overflow: hidden;
}
.gr-item.is-open {
  border-color: #cdebb0;
  box-shadow: 0 4px 16px rgb(63 143 2 / 0.06);
}
.gr-item__row {
  display: flex;
  align-items: flex-start;
  gap: 0.4rem;
}
.gr-item__head {
  flex: 1;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.7rem;
  min-width: 0;
  padding: 0.65rem 0.85rem;
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.gr-item__head:hover .gr-item__title {
  color: var(--brand-accent-ink, #3f8f02);
}
.gr-item__lead {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  min-width: 0;
}
.gr-item__title {
  font-size: 0.88rem;
  color: #24313f;
  transition: color 0.15s ease;
}
.gr-item__summary {
  font-size: 0.74rem;
  line-height: 1.65;
  color: #6b7a8c;
}
.gr-item__cat {
  align-self: flex-start;
  margin-top: 0.12rem;
  padding: 0.02rem 0.4rem;
  border-radius: 6px;
  background: var(--brand-accent-soft, #f4f9ef);
  border: 1px solid var(--brand-accent-line, #e1f0d3);
  font-size: 0.64rem;
  color: var(--brand-accent-ink, #4c7a20);
}
.gr-item__chev {
  flex: none;
  width: 1.1rem;
  text-align: center;
  font-size: 0.9rem;
  line-height: 1.2;
  color: #a8b6c4;
  transition: transform 0.18s ease;
}
.gr-item__chev.is-open {
  transform: rotate(180deg);
  color: var(--brand-accent, #58cc02);
}
.gr-item__ops {
  flex: none;
  display: flex;
  gap: 0.25rem;
  padding: 0.6rem 0.7rem 0 0;
}
.gr-item__body {
  padding: 0.7rem 0.85rem 0.85rem;
  border-top: 1px dashed #eef2f7;
}

/* ── 竖排条目（P4.12）───────────────────────────────────────
   只加 `writing-mode: vertical-lr` 就够了：块轴变成横向，
   于是 .gr-p 每段自成一条竖列、例句 ul 的每个 li 也是一条竖列，
   列从左往右推进（传统蒙文就是这么排的），超出高度就横向滚动。
   两处必须拨回横排，否则没法看：
     · 表格 —— 竖排容器里的行列会一起躺倒；
     · 英文原名 —— Latin 在 mixed 下会被整体旋转 90°。
   height 必须是确定值（不是 max-height）：高度不定就不折列，只会撑成一条长列。 */
.gr-item__body.is-v {
  height: 15rem;
  overflow-x: auto;
  overflow-y: hidden;
  writing-mode: vertical-lr;
  text-orientation: mixed;
  line-height: 1.75;
}
.gr-item__body.is-v .gr-table-wrap,
.gr-item__body.is-v .gr-table,
.gr-item__body.is-v .gr-item__en {
  writing-mode: horizontal-tb;
}
.gr-item__body.is-v .gr-p {
  margin: 0 0.55rem 0 0;
  font-size: 0.84rem;
}
.gr-item__body.is-v .gr-ex {
  padding: 0.3rem 0.4rem;
  font-size: 0.82rem;
}
.gr-item__body.is-v .gr-tips li {
  padding-left: 1.3rem;
}
.gr-item__body.is-v .gr-item__en {
  margin: 0 0.6rem 0 0;
}
.gr-p {
  margin: 0 0 0.5rem;
  font-size: 0.81rem;
  line-height: 1.85;
  color: #40536a;
}
.gr-p--mute {
  color: #a8b6c4;
}
.gr-sub {
  margin: 0.8rem 0 0.35rem;
  font-size: 0.64rem;
  letter-spacing: 0.16em;
  color: #a8b6c4;
}
.gr-table-wrap {
  margin: 0.6rem 0;
  overflow-x: auto;
  border: 1px solid #eef2f7;
  border-radius: 10px;
}
.gr-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.76rem;
  color: #40536a;
}
.gr-table th {
  padding: 0.45rem 0.6rem;
  background: #f6faf3;
  font-weight: 400;
  font-size: 0.68rem;
  letter-spacing: 0.08em;
  color: #6b8a4f;
  text-align: left;
  white-space: nowrap;
}
.gr-table td {
  padding: 0.42rem 0.6rem;
  border-top: 1px solid #f1f5f8;
  vertical-align: top;
  line-height: 1.7;
}
.gr-table tbody tr:hover td {
  background: #fbfdf9;
}
.gr-examples ul,
.gr-tips ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.gr-ex {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.45rem;
  padding: 0.35rem 0.55rem;
  border-radius: 8px;
  background: #f9fcf7;
  font-size: 0.8rem;
}
.gr-ex__mn {
  color: #1f2c39;
  font-size: 0.86rem;
}
.gr-ex__zh {
  color: #4b5b6b;
}
.gr-ex__note {
  font-size: 0.7rem;
  color: #9aa8b6;
}
.gr-tips li {
  position: relative;
  padding: 0.4rem 0.6rem 0.4rem 1.4rem;
  border-radius: 8px;
  background: #fffaf0;
  border: 1px solid #f6e8c8;
  font-size: 0.76rem;
  line-height: 1.75;
  color: #8a5a00;
}
.gr-tips li::before {
  content: '!';
  position: absolute;
  left: 0.55rem;
  top: 0.42rem;
  width: 0.95rem;
  height: 0.95rem;
  border-radius: 50%;
  background: #f2c230;
  color: #fff;
  font-size: 0.62rem;
  line-height: 0.95rem;
  text-align: center;
}
.gr-item__en {
  margin: 0.8rem 0 0;
  font-size: 0.58rem;
  letter-spacing: 0.2em;
  color: #c9d4de;
}

/* 窄屏：册与分类横排成一行可滚，右侧占满 */
@media (max-width: 820px) {
  .gr {
    grid-template-columns: minmax(0, 1fr);
  }
  .gr-books {
    flex-direction: row;
    flex-wrap: wrap;
  }
  .gr-nav__list {
    flex-direction: row;
    flex-wrap: wrap;
    overflow-x: auto;
  }
  .gb {
    flex: none;
    max-width: 14rem;
  }
  .gr-main {
    max-height: none;
  }
}
</style>
