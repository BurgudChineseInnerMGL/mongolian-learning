/**
 * 站主审核（公开词本）—— 对应 backend/src/routes/admin.mjs 与 公开词库设计.md 的 P2。
 *
 * 谁会在前端调这些：设置面板里那张「公开词本审核」卡（仅 role='admin' 的用户可见）。
 * 权限在后端每个接口里都会再校验一次 —— 前端藏入口只是 UX。
 */
import { request } from './client'
import type {
  AdminBook,
  AdminGrammarBook,
  AdminOverview,
  AdminUser,
  CourseBook,
  GrammarBook,
  Notebook,
  NotebookAsset,
  ReviewItem,
  Sponsor,
  Wordbook,
} from '@/types'

export type ReviewFilter = 'pending' | 'approved' | 'rejected' | 'all'
export type ReviewAction = 'approve' | 'reject' | 'hide'
/** 审核的是哪一类内容：词本 / 语法册（P4.10 起两路合并成一条待审流） */
export type ReviewKind = 'all' | 'wordbook' | 'grammar' | 'course'

export function listReviews(status: ReviewFilter = 'pending', kind: ReviewKind = 'all') {
  return request<{ items: ReviewItem[]; status: string; kind: string }>(
    `/admin/reviews?status=${status}&kind=${kind}`
  )
}

/** 待审数量（界面上的红点/徽章）；分项给弹窗里的标签用 */
export function reviewCount() {
  return request<{ pending: number; pendingBooks: number; pendingGrammar: number }>('/admin/reviews/count')
}

/**
 * 通过 / 拒绝（可带原因）/ 强制下架。
 * kind 必须和列表里那一条的 kind 一致 —— 两张表的 id 会撞，不传就会被当成词本。
 */
export function decideReview(
  id: number,
  action: ReviewAction,
  note?: string,
  kind: Exclude<ReviewKind, 'all'> = 'wordbook'
) {
  return request<{ kind: string; book: Wordbook | GrammarBook | CourseBook }>(`/admin/reviews/${id}`, {
    method: 'POST',
    body: JSON.stringify({ action, note, kind }),
  })
}

/* ── 后台页面（/admin）用的三个接口 ────────────────────────────
   权限同样在后端每个 handler 里 requireAdmin，前端只是入口。 */

/** 概览：首页那排数字 + 最近 7 天趋势 */
export function adminOverview() {
  return request<AdminOverview>('/admin/overview')
}

/** 用户列表（可按用户名/昵称搜，按角色筛）—— 不返回邮箱 */
export function adminListUsers(params: { q?: string; role?: '' | 'user' | 'admin'; limit?: number } = {}) {
  const sp = new URLSearchParams()
  if (params.q) sp.set('q', params.q)
  if (params.role) sp.set('role', params.role)
  if (params.limit) sp.set('limit', String(params.limit))
  const suffix = sp.toString()
  return request<{ items: AdminUser[]; owner?: string }>(`/admin/users${suffix ? `?${suffix}` : ''}`)
}

/**
 * 提/降权。**本站是唯一站长模式**，这个接口现在只剩"拒绝"这一条路能走通：
 * 改站长 → OWNER_IMMUTABLE，把别人提成 admin → OWNER_ONLY。
 * 留着这个封装是为了接口契约还在，界面已经不再调用它了。
 */
export function adminSetUserRole(id: number, role: 'user' | 'admin') {
  return request<{ ok: boolean; changed: boolean; role: string }>(`/admin/users/${id}/role`, {
    method: 'PUT',
    body: JSON.stringify({ role }),
  })
}

/** 全部词本（含私有），可按书名/作者搜、按可见性或审核状态筛 */
export function adminListBooks(params: {
  q?: string
  visibility?: '' | 'private' | 'unlisted' | 'public' | 'hidden'
  review?: '' | 'none' | 'pending' | 'approved' | 'rejected'
  limit?: number
} = {}) {
  const sp = new URLSearchParams()
  if (params.q) sp.set('q', params.q)
  if (params.visibility) sp.set('visibility', params.visibility)
  if (params.review) sp.set('review', params.review)
  if (params.limit) sp.set('limit', String(params.limit))
  const suffix = sp.toString()
  return request<{ items: AdminBook[] }>(`/admin/wordbooks${suffix ? `?${suffix}` : ''}`)
}

/** 全部语法册（含内置库和未公开的）—— 后台「语法册」板块用，只读 */
export function adminListGrammarBooks(params: {
  q?: string
  visibility?: '' | 'private' | 'unlisted' | 'public' | 'hidden'
  review?: '' | 'none' | 'pending' | 'approved' | 'rejected'
  limit?: number
} = {}) {
  const sp = new URLSearchParams()
  if (params.q) sp.set('q', params.q)
  if (params.visibility) sp.set('visibility', params.visibility)
  if (params.review) sp.set('review', params.review)
  if (params.limit) sp.set('limit', String(params.limit))
  const suffix = sp.toString()
  return request<{ items: AdminGrammarBook[] }>(`/admin/grammar/books${suffix ? `?${suffix}` : ''}`)
}

/** 全部课程（含官方课和未公开的）—— 后台「课程」板块用，只读；审核动作走 /admin/reviews */
export function adminListCourses(params: {
  q?: string
  visibility?: '' | 'private' | 'unlisted' | 'public' | 'hidden'
  review?: '' | 'none' | 'pending' | 'approved' | 'rejected'
  limit?: number
} = {}) {
  const sp = new URLSearchParams()
  if (params.q) sp.set('q', params.q)
  if (params.visibility) sp.set('visibility', params.visibility)
  if (params.review) sp.set('review', params.review)
  if (params.limit) sp.set('limit', String(params.limit))
  const suffix = sp.toString()
  return request<{ items: { book: CourseBook; author: { id: number; username: string; displayName: string; avatar: string | null } }[] }>(
    `/admin/courses${suffix ? `?${suffix}` : ''}`
  )
}

/** 全部鸣谢（含隐藏的）—— 公开的 /support 只给 visible = 1 的 */
export function adminSponsors() {
  return request<{ items: Sponsor[]; hiddenCount: number }>('/admin/sponsors')
}

/* ── 界面文案（P4.13）──────────────────────────────────────────── */

/** 一条文案：中文原文 + 英文 / 蒙文译文 */
export interface AdminI18nItem {
  src: string
  en: string
  mn: string
  area: string
  /** 站主在后台改过（播种不会再覆盖） */
  edited: boolean
  updatedAt: string
}

/** 后台文案表：分页 + 搜索 + 按区域/完成度筛，附带全表覆盖率统计 */
export function adminI18n(params: {
  q?: string
  area?: string
  state?: 'all' | 'missing' | 'untranslated' | 'done'
  limit?: number
  offset?: number
} = {}) {
  const sp = new URLSearchParams()
  if (params.q) sp.set('q', params.q)
  if (params.area && params.area !== 'all') sp.set('area', params.area)
  if (params.state && params.state !== 'all') sp.set('state', params.state)
  sp.set('limit', String(params.limit ?? 60))
  sp.set('offset', String(params.offset ?? 0))
  return request<{
    version: string
    items: AdminI18nItem[]
    total: number
    limit: number
    offset: number
    stats: { total: number; en: number; mn: number; both: number }
    areas: { area: string; total: number; missing: number }[]
  }>(`/admin/i18n?${sp.toString()}`)
}

/** 改一条（undefined = 这次不动这一栏，空串 = 清空退回中文） */
export function adminI18nUpdate(payload: { src: string; en?: string; mn?: string }) {
  return request<{ src: string; en: string; mn: string; edited: boolean; version: string }>(
    '/admin/i18n',
    { method: 'PATCH', body: JSON.stringify(payload) }
  )
}

/** 退回内置种子 */
export function adminI18nReset(src: string) {
  return request<AdminI18nItem & { version: string }>('/admin/i18n/reset', {
    method: 'POST',
    body: JSON.stringify({ src }),
  })
}

/* ── 笔记本管理（P4.26）───────────────────────────────────────
   加密本的正文这里**拿不到**（服务端没存密码/密钥），
   详情只给页标题、块数、附件元信息 —— 这是设计，不是缺功能。 */

export interface AdminNotebookAuthor {
  id: number
  username: string
  displayName: string
  avatar: string
}

export interface AdminNotebookRow {
  /** 完整笔记本对象（含 pageCount / assetCount / locked / shareCode …） */
  notebook: Notebook
  author: AdminNotebookAuthor
  /** 附件占用的字节数 */
  bytes: number
}

export interface AdminNotebookStats {
  total: number
  locked: number
  shared: number
  audio: number
  pages: number
  assets: number
  bytes: number
}

export interface AdminNotebookPageMeta {
  id: number
  /** 加密时是空串（标题也在密文里） */
  title: string
  encrypted: boolean
  /** 加密时是 null */
  blockCount: number | null
  updatedAt: string
}

export function adminNotebooks(
  params: { q?: string; kind?: '' | 'note' | 'audio'; locked?: '' | '1' | '0'; visibility?: '' | 'private' | 'unlisted' | 'public'; limit?: number } = {}
) {
  const sp = new URLSearchParams()
  if (params.q) sp.set('q', params.q)
  if (params.kind) sp.set('kind', params.kind)
  if (params.locked) sp.set('locked', params.locked)
  if (params.visibility) sp.set('visibility', params.visibility)
  if (params.limit) sp.set('limit', String(params.limit))
  const suffix = sp.toString()
  return request<{ items: AdminNotebookRow[]; stats: AdminNotebookStats }>(
    `/admin/notebooks${suffix ? `?${suffix}` : ''}`
  )
}

export function adminNotebookDetail(id: number) {
  return request<{
    notebook: Notebook
    author: AdminNotebookAuthor
    pages: AdminNotebookPageMeta[]
    assets: NotebookAsset[]
  }>(`/admin/notebooks/${id}`)
}

/** 撤下公开：改回 private，原分享码立刻失效 */
export function adminNotebookUnpublish(id: number) {
  return request<{ notebook: Notebook }>(`/admin/notebooks/${id}/unpublish`, { method: 'POST' })
}

/** 强制删除（物理删除，没有回收站） */
export function adminNotebookDelete(id: number) {
  return request<{ ok: boolean; id: number }>(`/admin/notebooks/${id}`, { method: 'DELETE' })
}

/** 收编为官方课程（P3）／撤销收编 */
export function adminPromoteCourse(id: number, demote = false) {
  return request<{ book: CourseBook }>(`/admin/courses/${id}/promote`, {
    method: 'POST',
    body: JSON.stringify({ demote }),
  })
}
