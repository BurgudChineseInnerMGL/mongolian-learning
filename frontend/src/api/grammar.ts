/** 语法册 —— 对应 backend/src/routes/grammar.mjs（P4.10） */
import { request } from './client'
import type {
  BookVisibility,
  GrammarBook,
  GrammarCategoryMeta,
  GrammarEntry,
  GrammarExample,
  GrammarTable,
} from '@/types'

/** 新建 / 修改条目时送上去的字段（都是可选的，改的时候只传变了的） */
export interface GrammarEntryInput {
  category?: string
  title?: string
  en?: string
  summary?: string
  /** 正文：数组（推荐）或一整段字符串（按空行切开，导入时用） */
  body?: string[] | string
  table?: GrammarTable | null
  examples?: GrammarExample[]
  tips?: string[]
  /** 展示方向：v 竖排（传统蒙文）/ h 横排，不传 = 横排 */
  dir?: 'h' | 'v'
}

export interface GrammarImportResult {
  added: number
  duplicates: number
  invalid: number
  overflow: number
  total: number
  entryCount: number
  errors: { row: number; message: string }[]
}

/** 分类元数据（内置 6 类 + 其他） */
export function listCategories() {
  return request<{ items: GrammarCategoryMeta[] }>('/grammar/categories')
}

/** 我可见的语法册：内置库（isSystem）+ 我自己建的 */
export function listBooks() {
  return request<{ items: GrammarBook[] }>('/grammar/books')
}

export function createBook(name: string, description?: string) {
  return request<{ book: GrammarBook }>('/grammar/books', {
    method: 'POST',
    body: JSON.stringify({ name, description }),
  })
}

export function getBook(id: number, q?: string, limit?: number) {
  const params = new URLSearchParams()
  if (q && q.trim()) params.set('q', q.trim())
  if (limit) params.set('limit', String(limit))
  const query = params.toString() ? `?${params}` : ''
  return request<{ book: GrammarBook; entries: GrammarEntry[]; query: string }>(`/grammar/books/${id}${query}`)
}

export function updateBook(
  id: number,
  patch: { name?: string; description?: string; publicTitle?: string; publicDescription?: string; visibility?: BookVisibility }
) {
  return request<{ book: GrammarBook }>(`/grammar/books/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

/** private 撤回 / unlisted 链接可见 / public 提交站主审核 */
export function publishBook(id: number, visibility: BookVisibility) {
  return request<{ book: GrammarBook }>(`/grammar/books/${id}/publish`, {
    method: 'POST',
    body: JSON.stringify({ visibility }),
  })
}

export function deleteBook(id: number) {
  return request<void>(`/grammar/books/${id}`, { method: 'DELETE' })
}

export function ensureShareCode(id: number) {
  return request<{ shareCode: string }>(`/grammar/books/${id}/share`, { method: 'POST' })
}

export function resetShareCode(id: number) {
  return request<{ shareCode: string }>(`/grammar/books/${id}/share/reset`, { method: 'POST' })
}

export function createEntry(bookId: number, input: GrammarEntryInput) {
  return request<{ entry: GrammarEntry }>(`/grammar/books/${bookId}/entries`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function updateEntry(bookId: number, entryId: number, patch: GrammarEntryInput) {
  return request<{ entry: GrammarEntry }>(`/grammar/books/${bookId}/entries/${entryId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export function deleteEntry(bookId: number, entryId: number) {
  return request<void>(`/grammar/books/${bookId}/entries/${entryId}`, { method: 'DELETE' })
}

export function importEntries(bookId: number, entries: GrammarEntryInput[], skipDuplicates = true) {
  return request<GrammarImportResult>(`/grammar/books/${bookId}/entries/import`, {
    method: 'POST',
    body: JSON.stringify({ entries, skipDuplicates }),
  })
}
