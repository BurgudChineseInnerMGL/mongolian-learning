/**
 * 单词本：列表 + 当前选中的词本（词库面板右侧浏览用）+ 编辑器弹窗。
 *
 * 词库面板是左（单词本列表）/ 右（选中本的词条）两栏：点左侧某本 → open()
 * 把数据填进 openBook / entries，右侧直接渲染，不再弹窗。新增 / 编辑词条、
 * 改本子名才用 WordbookModal 弹窗（modalOpen 单独控制，和浏览解耦）。
 * 所有写操作成功后会刷新列表计数，保证「词条数 / 笔记数」是准的。
 */
import { ref } from 'vue'
import { defineStore } from 'pinia'
import * as api from '@/api/wordbooks'
import type { EntryInput } from '@/api/wordbooks'
import { ApiError } from '@/api/client'
import type { BookCategory, BookVisibility, Wordbook, WordbookEntry } from '@/types'

export const useWordbooksStore = defineStore('wordbooks', () => {
  const books = ref<Wordbook[]>([])
  const loading = ref(false)
  const busy = ref(false)
  const error = ref('')

  /** 当前在「词库」面板右侧浏览 / 选中的词本（也作为编辑器弹窗的数据来源） */
  const openBook = ref<Wordbook | null>(null)
  const entries = ref<WordbookEntry[]>([])
  const entriesLoading = ref(false)
  /** 词条过滤词（走后端 ?q=） */
  const entryQuery = ref('')

  /** 编辑器弹窗是否打开 —— 和「浏览选中」分离：在词库面板里点开某本只浏览，不弹窗 */
  const modalOpen = ref(false)
  /** 导入本地词库的弹窗是否打开 */
  const importOpen = ref(false)
  /** 公开设置弹窗是否打开 + 正在设置哪一本 */
  const publishOpen = ref(false)
  const publishTarget = ref<Wordbook | null>(null)
  /** 弹窗里正在编辑的条目 id（null = 新增条目） */
  const editingEntryId = ref<number | null>(null)
  /** 弹窗是否处于「改本子名」状态 */
  const renamingBook = ref(false)

  /** 「＋加词」：选中并打开该本，弹窗进入新增条目状态（不清空浏览） */
  async function startAdd(id?: number) {
    if (id != null && openBook.value?.id !== id) await open(id)
    renamingBook.value = false
    editingEntryId.value = null
    modalOpen.value = true
  }

  /** 编辑某条词条：弹窗进入编辑状态 */
  async function startEdit(entryId: number, bookId?: number) {
    if (bookId != null && openBook.value?.id !== bookId) await open(bookId)
    renamingBook.value = false
    editingEntryId.value = entryId
    modalOpen.value = true
  }

  /** 改本子名：弹窗进入改名状态 */
  async function startRename(id?: number) {
    if (id != null && openBook.value?.id !== id) await open(id)
    renamingBook.value = true
    editingEntryId.value = null
    modalOpen.value = true
  }

  /** 关掉编辑器弹窗，但保留左侧选中 / 右侧浏览（只收起弹窗本身） */
  function closeModal() {
    modalOpen.value = false
    renamingBook.value = false
    editingEntryId.value = null
  }

  /** 打开「导入本地词库」弹窗；给了 id 就顺便把那本选中（默认目标是当前选中的本子） */
  function startImport(id?: number) {
    if (id != null && openBook.value?.id !== id) void open(id)
    importOpen.value = true
  }

  function closeImport() {
    importOpen.value = false
  }

  /** 打开「公开设置」弹窗（传 id 就切到那一本） */
  function startPublish(id: number) {
    publishTarget.value = books.value.find((b) => b.id === id) ?? null
    if (!publishTarget.value) return
    if (openBook.value?.id !== id) void open(id)
    publishOpen.value = true
  }

  function closePublish() {
    publishOpen.value = false
    publishTarget.value = null
  }

  /** 列表 / 当前本子 / 弹窗里的那条都换成后端返回的最新值（徽章立刻变） */
  function mergeBook(book: Wordbook) {
    books.value = books.value.map((b) => (b.id === book.id ? { ...b, ...book } : b))
    if (openBook.value?.id === book.id) openBook.value = { ...openBook.value, ...book }
    if (publishTarget.value?.id === book.id) publishTarget.value = { ...publishTarget.value, ...book }
    return book
  }

  /**
   * 公开设置：private 撤回 / unlisted 链接可见 / public 提交审核。
   * 成功返回更新后的本子（带 reviewStatus），失败返回 null（原因在 error）。
   */
  async function publish(id: number, payload: { visibility: BookVisibility; includeNotes?: boolean }) {
    busy.value = true
    error.value = ''
    try {
      const { book } = await api.publishBook(id, payload)
      return mergeBook(book)
    } catch (err) {
      fail(err)
      return null
    } finally {
      busy.value = false
    }
  }

  /** 公开页的标题/说明/分类/是否带笔记（走同一个 PATCH 接口）；改这些不必重新审核 */
  async function updatePublishMeta(
    id: number,
    patch: {
      publicTitle?: string
      publicDescription?: string
      includeNotes?: boolean
      category?: BookCategory | ''
    }
  ) {
    const book = await renameBook(id, patch)
    return book
  }

  /**
   * 批量导入词条（文件在前端解析，这里只送结构化数据）。
   * 成功返回后端统计（新增/重复/不合格/超上限 + 带行号的错误）；失败返回 null，错误在 error 里。
   */
  async function importEntries(bookId: number, entries: EntryInput[], skipDuplicates = true) {
    busy.value = true
    error.value = ''
    try {
      const res = await api.importEntries(bookId, entries, skipDuplicates)
      await refreshAfterEntryChange()
      await loadBooks()
      return res
    } catch (err) {
      fail(err)
      return null
    } finally {
      busy.value = false
    }
  }

  const fail = (err: unknown) => {
    error.value = err instanceof ApiError ? err.message : '操作失败，稍后再试'
    return error.value
  }

  async function loadBooks() {
    loading.value = true
    error.value = ''
    try {
      books.value = (await api.listBooks()).items
    } catch (err) {
      fail(err)
    } finally {
      loading.value = false
    }
  }

  async function createBook(name: string, description?: string) {
    busy.value = true
    error.value = ''
    try {
      const { book } = await api.createBook(name, description)
      books.value = [book, ...books.value]
      return book
    } catch (err) {
      fail(err)
      return null
    } finally {
      busy.value = false
    }
  }

  /** 改名字/描述，或公开页的标题/说明/是否带笔记（同一个 PATCH 接口） */
  async function renameBook(
    id: number,
    patch: {
      name?: string
      description?: string
      publicTitle?: string
      publicDescription?: string
      includeNotes?: boolean
      category?: BookCategory | ''
    }
  ) {
    error.value = ''
    try {
      const { book } = await api.updateBook(id, patch)
      books.value = books.value.map((b) => (b.id === id ? { ...b, ...book } : b))
      if (openBook.value?.id === id) openBook.value = { ...openBook.value, ...book }
      return book
    } catch (err) {
      fail(err)
      return null
    }
  }

  async function removeBook(id: number) {
    error.value = ''
    try {
      await api.deleteBook(id)
      books.value = books.value.filter((b) => b.id !== id)
      if (openBook.value?.id === id) closeBook()
      return true
    } catch (err) {
      fail(err)
      return false
    }
  }

  async function open(id: number, q = '') {
    entriesLoading.value = true
    error.value = ''
    entryQuery.value = q
    try {
      const res = await api.getBook(id, q)
      openBook.value = res.book
      entries.value = res.entries
    } catch (err) {
      fail(err)
    } finally {
      entriesLoading.value = false
    }
  }

  function closeBook() {
    openBook.value = null
    entries.value = []
    entryQuery.value = ''
  }

  /** 词条变动后：刷新当前词本 + 列表里的计数 */
  async function refreshAfterEntryChange() {
    const book = openBook.value
    if (book) await open(book.id, entryQuery.value)
    await loadBooks()
  }

  async function addEntry(bookId: number, input: EntryInput) {
    busy.value = true
    error.value = ''
    try {
      const { entry } = await api.createEntry(bookId, input)
      await refreshAfterEntryChange()
      return entry
    } catch (err) {
      fail(err)
      return null
    } finally {
      busy.value = false
    }
  }

  async function editEntry(bookId: number, entryId: number, patch: EntryInput) {
    error.value = ''
    try {
      const { entry } = await api.updateEntry(bookId, entryId, patch)
      entries.value = entries.value.map((e) => (e.id === entryId ? entry : e))
      await loadBooks()
      return entry
    } catch (err) {
      fail(err)
      return null
    }
  }

  async function removeEntry(bookId: number, entryId: number) {
    error.value = ''
    try {
      await api.deleteEntry(bookId, entryId)
      await refreshAfterEntryChange()
      return true
    } catch (err) {
      fail(err)
      return false
    }
  }

  return {
    books,
    loading,
    busy,
    error,
    openBook,
    entries,
    entriesLoading,
    entryQuery,
    modalOpen,
    importOpen,
    publishOpen,
    publishTarget,
    editingEntryId,
    renamingBook,
    loadBooks,
    createBook,
    renameBook,
    removeBook,
    open,
    startAdd,
    startEdit,
    startRename,
    startImport,
    closeImport,
    startPublish,
    closePublish,
    publish,
    updatePublishMeta,
    importEntries,
    closeModal,
    closeBook,
    addEntry,
    editEntry,
    removeEntry,
  }
})
