/** 单词本 —— 对应 backend/src/routes/wordbooks.mjs */
import { request } from './client'
import type {
  BookCategory,
  BookVisibility,
  EntryExample,
  EntryForm,
  EntryPhrase,
  Wordbook,
  WordbookEntry,
} from '@/types'

export interface EntryInput {
  text?: string
  phonetic?: string
  meaning?: string
  note?: string
  tags?: string[]
  /** 变形 / 例句 / 词组 —— 后端存进 extras JSON（一直支持，只是前端类型以前没声明） */
  forms?: EntryForm[]
  examples?: EntryExample[]
  phrases?: EntryPhrase[]
}

export function listBooks() {
  return request<{ items: Wordbook[] }>('/wordbooks')
}

export function createBook(name: string, description?: string) {
  return request<{ book: Wordbook }>('/wordbooks', {
    method: 'POST',
    body: JSON.stringify({ name, description }),
  })
}

/** 单词本详情；q 只在本子里查；limit 不传就按后端默认（500），导出时传 2000 拿全本 */
export function getBook(id: number, q?: string, limit?: number) {
  const params = new URLSearchParams()
  if (q && q.trim()) params.set('q', q.trim())
  if (limit) params.set('limit', String(limit))
  const query = params.toString() ? `?${params}` : ''
  return request<{ book: Wordbook; entries: WordbookEntry[]; query: string }>(`/wordbooks/${id}${query}`)
}

export function updateBook(
  id: number,
  patch: {
    name?: string
    description?: string
    publicTitle?: string
    publicDescription?: string
    includeNotes?: boolean
    visibility?: BookVisibility
    /** '' = 未分类 */
    category?: BookCategory | ''
  }
) {
  return request<{ book: Wordbook }>(`/wordbooks/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

/**
 * 公开设置（作者本人）：
 *   private  撤回公开
 *   unlisted 链接可见，立即生效（不进公共列表、不审核）
 *   public   提交站主审核（通过后才进公共列表）
 * 返回更新后的单词本（带 reviewStatus / reviewNote）。
 */
export function publishBook(id: number, payload: { visibility: BookVisibility; includeNotes?: boolean }) {
  return request<{ book: Wordbook }>(`/wordbooks/${id}/publish`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function deleteBook(id: number) {
  return request<void>(`/wordbooks/${id}`, { method: 'DELETE' })
}

/** 取分享码：没生成过就当场建一个（幂等），作者第一次打开分享弹窗时调用 */
export function ensureShareCode(id: number) {
  return request<{ shareCode: string }>(`/wordbooks/${id}/share`, { method: 'POST' })
}

/** 换一个新码，旧码立刻失效（码泄漏时收回用） */
export function resetShareCode(id: number) {
  return request<{ shareCode: string }>(`/wordbooks/${id}/share/reset`, { method: 'POST' })
}

export function createEntry(bookId: number, input: EntryInput) {
  return request<{ entry: WordbookEntry }>(`/wordbooks/${bookId}/entries`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

/** 批量导入的结果（对应后端 importEntries） */
export interface ImportResult {
  /** 真正写进去的条数 */
  added: number
  /** 因为单词本里已经有同形词而跳过的 */
  duplicates: number
  /** 这一行不合法（没有词形、字段太长等）而跳过的 */
  invalid: number
  /** 单词本满（2000 条）之后放不下的 */
  overflow: number
  /** 文件里一共多少行 */
  total: number
  /** 导入后这个单词本的总条数 */
  entryCount: number
  /** 前若干条"为什么不收"，带行号 */
  errors: { row: number; message: string }[]
}

/**
 * 批量导入词条。
 * 文件是在浏览器里解析成 EntryInput[] 的（原始文件不上传），这里整批送上去；
 * 一次最多 2000 条（后端上限），多了要拆文件。
 */
export function importEntries(bookId: number, entries: EntryInput[], skipDuplicates = true) {
  return request<ImportResult>(`/wordbooks/${bookId}/entries/import`, {
    method: 'POST',
    body: JSON.stringify({ entries, skipDuplicates }),
  })
}

export function updateEntry(bookId: number, entryId: number, patch: EntryInput) {
  return request<{ entry: WordbookEntry }>(`/wordbooks/${bookId}/entries/${entryId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export function deleteEntry(bookId: number, entryId: number) {
  return request<void>(`/wordbooks/${bookId}/entries/${entryId}`, { method: 'DELETE' })
}

/** 搜索范围：搜哪儿 */
export type SearchScope = 'all' | 'text' | 'meaning' | 'phrase' | 'example' | 'note' | 'tags'
/** 匹配方式：fuzzy 子串（默认）/ exact 整词 */
export type SearchMatch = 'fuzzy' | 'exact'

/** 跨所有单词本查；scope 限定范围，match 决定匹配方式；多个词按"同时包含"处理 */
export function searchEntries(
  q: string,
  limit = 50,
  scope: SearchScope = 'all',
  match: SearchMatch = 'fuzzy'
) {
  const args = [`q=${encodeURIComponent(q.trim())}`, `limit=${limit}`]
  if (scope !== 'all') args.push(`scope=${scope}`)
  if (match !== 'fuzzy') args.push(`match=${match}`)
  return request<{ items: WordbookEntry[]; query: string; scope?: string; match?: string }>(
    `/search/entries?${args.join('&')}`
  )
}
