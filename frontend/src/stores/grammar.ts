/**
 * 语法册：列表 + 当前选中的册（语法库面板右侧浏览）+ 条目编辑弹窗。
 *
 * 和 stores/wordbooks.ts 是同构的，但内容形态不同：
 *   · 语法条目是长文（正文 / 表格 / 例句 / 提示），一次最多 500 条，全部拉到前端本地筛选；
 *   · 内置语法库（isSystem）是只读的，只有站主能改 —— 前端只把按钮藏起来，权限在后端；
 *   · 没有"背单词"这类学习状态，所以不需要复习调度相关字段。
 */
import { ref } from 'vue'
import { defineStore } from 'pinia'
import * as api from '@/api/grammar'
import type { GrammarEntryInput } from '@/api/grammar'
import { ApiError } from '@/api/client'
import { buildGrammarFile, type GrammarFileKind } from '@/utils/grammarTransfer'
import type { BookVisibility, GrammarBook, GrammarCategoryMeta, GrammarEntry } from '@/types'

const msg = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback)

export const useGrammarStore = defineStore('grammar', () => {
  const books = ref<GrammarBook[]>([])
  const categories = ref<GrammarCategoryMeta[]>([])
  const loading = ref(false)
  const busy = ref(false)
  const error = ref('')

  /** 面板右侧正在看的册 */
  const openBook = ref<GrammarBook | null>(null)
  const entries = ref<GrammarEntry[]>([])
  const entriesLoading = ref(false)
  /** 本地过滤词（跨分类） */
  const entryQuery = ref('')

  /** 条目编辑弹窗（null = 新增） */
  const entryOpen = ref(false)
  const editingEntry = ref<GrammarEntry | null>(null)
  /** 分享 / 公开弹窗 */
  const shareOpen = ref(false)
  const shareTarget = ref<GrammarBook | null>(null)

  /* 分类元数据只需要拉一次 */
  let catsLoaded = false
  async function loadCategories() {
    if (catsLoaded) return
    try {
      categories.value = (await api.listCategories()).items
      catsLoaded = true
    } catch {
      /* 分类拉不到不该挡住列表：界面会退回"全部" */
    }
  }

  function mergeBook(book: GrammarBook) {
    books.value = books.value.map((b) => (b.id === book.id ? { ...b, ...book } : b))
    if (openBook.value?.id === book.id) openBook.value = { ...openBook.value, ...book }
    if (shareTarget.value?.id === book.id) shareTarget.value = { ...shareTarget.value, ...book }
    return book
  }

  async function loadBooks() {
    loading.value = true
    error.value = ''
    try {
      const res = await api.listBooks()
      books.value = res.items
      // 打开的是内置库或之前那本；否则默认内置库
      const keep = openBook.value ? res.items.find((b) => b.id === openBook.value?.id) : null
      const target = keep ?? res.items.find((b) => b.isSystem) ?? res.items[0] ?? null
      if (target) await open(target.id)
      else {
        openBook.value = null
        entries.value = []
      }
    } catch (err) {
      error.value = msg(err, '语法册加载失败')
    } finally {
      loading.value = false
    }
  }

  async function open(id: number) {
    if (entriesLoading.value) return
    entriesLoading.value = true
    error.value = ''
    try {
      const res = await api.getBook(id)
      openBook.value = res.book
      entries.value = res.entries
      entryQuery.value = ''
      mergeBook(res.book)
    } catch (err) {
      error.value = msg(err, '这本语法册打不开')
    } finally {
      entriesLoading.value = false
    }
  }

  /** 加/改条目成功后更新列表和计数，不整册重拉 */
  function applyEntry(entry: GrammarEntry, isNew: boolean) {
    entries.value = isNew
      ? [...entries.value, entry]
      : entries.value.map((e) => (e.id === entry.id ? entry : e))
    if (openBook.value) {
      const book = { ...openBook.value, entryCount: entries.value.length }
      openBook.value = book
      mergeBook(book)
    }
  }

  async function createBook(name: string, description?: string) {
    busy.value = true
    error.value = ''
    try {
      const { book } = await api.createBook(name, description)
      books.value = [book, ...books.value]
      await open(book.id)
      return book
    } catch (err) {
      error.value = msg(err, '新建语法册失败')
      return null
    } finally {
      busy.value = false
    }
  }

  async function renameBook(id: number, name: string, description: string) {
    busy.value = true
    error.value = ''
    try {
      const { book } = await api.updateBook(id, { name, description })
      mergeBook(book)
      return book
    } catch (err) {
      error.value = msg(err, '改名失败')
      return null
    } finally {
      busy.value = false
    }
  }

  async function removeBook(id: number) {
    busy.value = true
    error.value = ''
    try {
      await api.deleteBook(id)
      books.value = books.value.filter((b) => b.id !== id)
      if (openBook.value?.id === id) {
        const next = books.value[0]
        if (next) await open(next.id)
        else {
          openBook.value = null
          entries.value = []
        }
      }
      return true
    } catch (err) {
      error.value = msg(err, '删除失败')
      return false
    } finally {
      busy.value = false
    }
  }

  async function publish(id: number, visibility: BookVisibility) {
    busy.value = true
    error.value = ''
    try {
      const { book } = await api.publishBook(id, visibility)
      mergeBook(book)
      return book
    } catch (err) {
      error.value = msg(err, '公开设置失败')
      return null
    } finally {
      busy.value = false
    }
  }

  function startAdd() {
    editingEntry.value = null
    entryOpen.value = true
  }

  function startEdit(entry: GrammarEntry) {
    editingEntry.value = entry
    entryOpen.value = true
  }

  function closeEntry() {
    entryOpen.value = false
    editingEntry.value = null
  }

  /** 保存条目：有 editingEntry 就是改，否则新增 */
  async function saveEntry(input: GrammarEntryInput) {
    const book = openBook.value
    if (!book) return null
    busy.value = true
    error.value = ''
    try {
      if (editingEntry.value) {
        const { entry } = await api.updateEntry(book.id, editingEntry.value.id, input)
        applyEntry(entry, false)
        return entry
      }
      const { entry } = await api.createEntry(book.id, input)
      applyEntry(entry, true)
      return entry
    } catch (err) {
      error.value = msg(err, '保存条目失败')
      return null
    } finally {
      busy.value = false
    }
  }

  async function removeEntry(entry: GrammarEntry) {
    const book = openBook.value
    if (!book) return false
    error.value = ''
    try {
      await api.deleteEntry(book.id, entry.id)
      entries.value = entries.value.filter((e) => e.id !== entry.id)
      const next = { ...book, entryCount: entries.value.length }
      openBook.value = next
      mergeBook(next)
      return true
    } catch (err) {
      error.value = msg(err, '删除条目失败')
      return false
    }
  }

  async function importEntries(list: GrammarEntryInput[]) {
    const book = openBook.value
    if (!book) return null
    busy.value = true
    error.value = ''
    try {
      const res = await api.importEntries(book.id, list, true)
      await open(book.id)
      return res
    } catch (err) {
      error.value = msg(err, '导入失败')
      return null
    } finally {
      busy.value = false
    }
  }

  /**
   * 导出当前册。三种格式（JSON / Markdown / CSV）都在浏览器里拼，不经过后端。
   * JSON 是无损备份（含表格与方向），Markdown 给人读和改，CSV 给 Excel。
   */
  function exportText(kind: GrammarFileKind): string {
    const book = openBook.value
    if (!book) return ''
    return buildGrammarFile(kind, { name: book.name, description: book.description }, entries.value)
  }

  /** 单个条目的展示方向（横排 / 竖排）—— 改完立刻生效，失败时不回填 */
  async function setEntryDir(id: number, dir: 'h' | 'v') {
    const book = openBook.value
    if (!book) return false
    try {
      const { entry } = await api.updateEntry(book.id, id, { dir })
      applyEntry(entry, false)
      return true
    } catch (err) {
      error.value = msg(err, '切换方向失败')
      return false
    }
  }

  async function importParsed(list: GrammarEntryInput[]) {
    const book = openBook.value
    if (!book) return null
    busy.value = true
    error.value = ''
    try {
      const res = await api.importEntries(book.id, list, true)
      await open(book.id)
      return res
    } catch (err) {
      error.value = msg(err, '导入失败')
      return null
    } finally {
      busy.value = false
    }
  }

  function startShare(book: GrammarBook) {
    shareTarget.value = book
    shareOpen.value = true
  }

  function closeShare() {
    shareOpen.value = false
    shareTarget.value = null
  }

  return {
    books,
    categories,
    loading,
    busy,
    error,
    openBook,
    entries,
    entriesLoading,
    entryQuery,
    entryOpen,
    editingEntry,
    shareOpen,
    shareTarget,
    loadCategories,
    loadBooks,
    open,
    createBook,
    renameBook,
    removeBook,
    publish,
    startAdd,
    startEdit,
    closeEntry,
    saveEntry,
    removeEntry,
    importEntries,
    importParsed,
    exportText,
    setEntryDir,
    startShare,
    closeShare,
    mergeBook,
  }
})
