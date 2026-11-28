/**
 * 公共词本（P3，见 公开词库设计.md §6.3、§6.4）。
 *
 * 读接口允许匿名（后端 auth: 'optional'）—— 这里默认还是带 token：
 * 带着才知道"哪些我已经收藏了"，界面上的按钮才不会骗人。
 */
import { request } from './client'
import type {
  BookCategory,
  GrammarEntry,
  PublicBook,
  PublicEntry,
  PublicFacets,
  PublicGrammar,
  PublicGrammarFacets,
  PublicCourse,
  PublicCourseFacets,
  PublicOverview,
  CoursePayload,
} from '@/types'

export type PublicSort = 'new' | 'hot'

/** 公共资源左栏的选择状态：分类 / 来源 / 作者 / 排序 组合起来就是一次查询 */
export interface PublicQuery {
  q?: string
  sort?: PublicSort
  /** 'none' = 只看未分类；BookCategory = 只看该分类；省略 = 全部 */
  category?: BookCategory | 'none'
  /** 作者用户 id */
  author?: number
  /** 我发布的 */
  mine?: boolean
  /** 我收藏的 */
  favorited?: boolean
  limit?: number
  offset?: number
}

export function listPublicBooks(params: PublicQuery = {}) {
  const search = new URLSearchParams()
  if (params.q && params.q.trim()) search.set('q', params.q.trim())
  if (params.sort) search.set('sort', params.sort)
  if (params.category) search.set('category', params.category)
  if (params.author) search.set('author', String(params.author))
  if (params.mine) search.set('mine', '1')
  if (params.favorited) search.set('favorited', '1')
  if (params.limit) search.set('limit', String(params.limit))
  if (params.offset) search.set('offset', String(params.offset))
  const qs = search.toString()
  return request<{ items: PublicBook[]; total: number; hasMore: boolean; sort: string; query: string }>(
    `/public/wordbooks${qs ? `?${qs}` : ''}`
  )
}

/** 左栏计数（按全量算，不受分页影响；未登录时 mine/favorited 恒为 0） */
export function getPublicFacets() {
  return request<PublicFacets>('/public/facets')
}

/** 详情；limit 给小就是"预览前 N 条" */
export function getPublicBook(id: number, limit?: number) {
  return request<{ book: PublicBook; entries: PublicEntry[] }>(
    `/public/wordbooks/${id}${limit ? `?limit=${limit}` : ''}`
  )
}

/**
 * 凭分享码打开（免登录）。码是 8 位大写字数组合，展示时带连字符（ABCD-EFGH），
 * 后端会自己清洗大小写和空格；这里先去掉所有非字母数字，避免用户带着连字符进来。
 */
export function getSharedBook(code: string, limit?: number) {
  const clean = code.replace(/[^0-9A-Za-z]/g, '').toUpperCase()
  return request<
    | { kind: 'wordbook'; book: PublicBook; entries: PublicEntry[] }
    | { kind: 'grammar'; book: PublicGrammar; entries: GrammarEntry[] }
  >(`/public/share/${clean}${limit ? `?limit=${limit}` : ''}`)
}

/** 收藏 = 复制成自己的一个单词本（快照，记忆状态重置） */
export function favoritePublicBook(id: number, payload: { name?: string; copyNotes?: boolean } = {}) {
  return request<{
    book: PublicBook
    ownBook: { id: number; name: string }
    added: number
    truncated: number
    copiedNotes: boolean
  }>(`/public/wordbooks/${id}/favorite`, { method: 'POST', body: JSON.stringify(payload) })
}

/** 取消收藏；默认保留副本，deleteOwn=true 时连副本一起删 */
export function unfavoritePublicBook(id: number, deleteOwn = false) {
  return request<{ ok: boolean; deletedOwn: boolean }>(
    `/public/wordbooks/${id}/favorite${deleteOwn ? '?deleteOwn=1' : ''}`,
    { method: 'DELETE' }
  )
}

/* ── 公共语法册（P4.10）────────────────────────────────────────── */

export interface PublicGrammarQuery {
  q?: string
  sort?: PublicSort
  author?: number
  mine?: boolean
  favorited?: boolean
  limit?: number
  offset?: number
}

export function listPublicGrammar(params: PublicGrammarQuery = {}) {
  const search = new URLSearchParams()
  if (params.q && params.q.trim()) search.set('q', params.q.trim())
  if (params.sort) search.set('sort', params.sort)
  if (params.author) search.set('author', String(params.author))
  if (params.mine) search.set('mine', '1')
  if (params.favorited) search.set('favorited', '1')
  if (params.limit) search.set('limit', String(params.limit))
  if (params.offset) search.set('offset', String(params.offset))
  const qs = search.toString()
  return request<{ items: PublicGrammar[]; total: number; hasMore: boolean; sort: string; query: string }>(
    `/public/grammar${qs ? `?${qs}` : ''}`
  )
}

export function getPublicGrammarFacets() {
  return request<PublicGrammarFacets>('/public/grammar/facets')
}

export function getPublicGrammar(id: number, limit?: number) {
  return request<{ kind: 'grammar'; book: PublicGrammar; entries: GrammarEntry[] }>(
    `/public/grammar/${id}${limit ? `?limit=${limit}` : ''}`
  )
}

/** 收藏 = 复制成自己的语法册（快照） */
export function favoritePublicGrammar(id: number, payload: { name?: string } = {}) {
  return request<{
    book: PublicGrammar
    ownBook: { id: number; name: string }
    added: number
    truncated: number
  }>(`/public/grammar/${id}/favorite`, { method: 'POST', body: JSON.stringify(payload) })
}

export function unfavoritePublicGrammar(id: number, deleteOwn = false) {
  return request<{ ok: boolean; deletedOwn: boolean }>(
    `/public/grammar/${id}/favorite${deleteOwn ? '?deleteOwn=1' : ''}`,
    { method: 'DELETE' }
  )
}

/* ══════════════════════════════════════════════════════════════════
   公开课程（P4.31）
   ══════════════════════════════════════════════════════════════════ */

export interface PublicCourseQuery {
  q?: string
  sort?: PublicSort
  /** 学段：小学 / 初中 / 高中 / 成人 / 其他 */
  stage?: string
  author?: number
  mine?: boolean
  favorited?: boolean
  limit?: number
  offset?: number
}

export function listPublicCourses(params: PublicCourseQuery = {}) {
  const search = new URLSearchParams()
  if (params.q && params.q.trim()) search.set('q', params.q.trim())
  if (params.sort) search.set('sort', params.sort)
  if (params.stage) search.set('stage', params.stage)
  if (params.author) search.set('author', String(params.author))
  if (params.mine) search.set('mine', '1')
  if (params.favorited) search.set('favorited', '1')
  if (params.limit) search.set('limit', String(params.limit))
  if (params.offset) search.set('offset', String(params.offset))
  const qs = search.toString()
  return request<{
    items: PublicCourse[]
    total: number
    hasMore: boolean
    sort: string
    query: string
  }>(`/public/courses${qs ? `?${qs}` : ''}`)
}

export function getPublicCourseFacets() {
  return request<PublicCourseFacets>('/public/courses/facets')
}

/** 详情：对外快照 + 整份 payload（作者在待审期间看到的是自己提交的那一版） */
export function getPublicCourse(id: number) {
  return request<{ kind: 'course'; book: PublicCourse; payload: CoursePayload }>(`/public/courses/${id}`)
}

/** 免登录分享页：按码取（unlisted 也走这条） */
export function getPublicCourseByCode(code: string) {
  return request<{ kind: 'course'; book: PublicCourse; payload: CoursePayload }>(
    `/public/courses/by-code/${encodeURIComponent(code)}`
  )
}

/** 收藏 = 复制快照成自己的私有课；响应里带 payload，前端直接落本机 */
export function favoritePublicCourse(id: number, payload: { title?: string } = {}) {
  return request<{
    book: PublicCourse
    ownBook: { id: number; title: string }
    payload: CoursePayload
  }>(`/public/courses/${id}/favorite`, { method: 'POST', body: JSON.stringify(payload) })
}

export function unfavoritePublicCourse(id: number, deleteOwn = false) {
  return request<{ ok: true; deletedOwn: boolean }>(
    `/public/courses/${id}/favorite${deleteOwn ? '?deleteOwn=1' : ''}`,
    { method: 'DELETE' }
  )
}

export interface CourseSearchHit {
  unit: string
  lessonId: string
  lessonTitle: string
  words: { text: string; meaning: string }[]
}

export interface CourseSearchGroup {
  book: PublicCourse
  hitCount: number
  hits: CourseSearchHit[]
}

/** 课程内容检索（P3）：搜到"哪一课讲过这个词"，不是只搜标题 */
export function searchPublicCourses(q: string, limit = 20) {
  const search = new URLSearchParams({ q })
  if (limit) search.set('limit', String(limit))
  return request<{ q: string; total: number; groups: CourseSearchGroup[] }>(
    `/public/courses/search?${search.toString()}`
  )
}

export interface CourseComment {
  id: number
  body: string
  createdAt: string
  mine: boolean
  author: { id: number; displayName: string; avatar: string | null }
}

export interface CourseRating {
  count: number
  avg: number
  mine: number | null
}

/** 评分汇总 + 评论（P3） */
export function getCourseSocial(id: number) {
  return request<{ rating: CourseRating; comments: CourseComment[] }>(`/public/courses/${id}/social`)
}

/** 打星：重复调用就是改分 */
export function rateCourse(id: number, score: number) {
  return request<{ rating: CourseRating }>(`/public/courses/${id}/rating`, {
    method: 'POST',
    body: JSON.stringify({ score }),
  })
}

export function commentCourse(id: number, body: string) {
  return request<{ comment: CourseComment; comments: CourseComment[] }>(`/public/courses/${id}/comment`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  })
}

export function deleteCourseComment(id: number, commentId: number) {
  return request<{ ok: true; comments: CourseComment[] }>(`/public/courses/${id}/comment/${commentId}`, {
    method: 'DELETE',
  })
}

/**
 * 主页汇总：词本 / 语法册 / 课程的数量与最新几条。
 * 未登录也能调 —— 主页是给所有人看的，包括还没注册的人。
 */
export function getPublicOverview() {
  return request<PublicOverview>('/public/overview')
}
