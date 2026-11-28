/**
 * 高级笔记本的接口封装（P4.20）。
 *
 * 两件特殊的事：
 *   ① 加密本的读写要带 `X-NB-Token`（解锁后 60 分钟有效），所以每个相关函数
 *      都有一个可选的 unlockToken 参数；
 *   ② 导出/附件是二进制，不能走 JSON 客户端（它会 res.text()），
 *      这里单独用 fetch 拿 Blob，鉴权照旧走 Authorization。
 */
import { getToken, request } from './client'
import type {
  Notebook,
  NotebookAsset,
  NotebookBlock,
  NotebookDetail,
  NotebookPage,
  NotebookExportFormat,
} from '@/types'

const API = '/api'

function authHeaders(extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { ...extra }
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

/* ── 列表 / 增删改 ───────────────────────────────────────────── */

export function listNotebooks() {
  return request<{ items: Notebook[]; vip: boolean; limits: { freeNotebooks: number; freePages: number } }>(
    '/notebooks'
  )
}

export function createNotebook(body: { title: string; kind?: 'note' | 'audio'; color?: string }) {
  return request<{ notebook: Notebook }>('/notebooks', { method: 'POST', body: JSON.stringify(body) })
}

export function getNotebook(id: number, unlockToken?: string | null) {
  return request<NotebookDetail>(`/notebooks/${id}`, {
    headers: unlockToken ? { 'X-NB-Token': unlockToken } : undefined,
  })
}

export function updateNotebook(id: number, body: Partial<{ title: string; description: string; color: string }>) {
  return request<{ notebook: Notebook }>(`/notebooks/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
}

export function deleteNotebook(id: number) {
  return request<{ ok: boolean }>(`/notebooks/${id}`, { method: 'DELETE' })
}

/* ── 页 ──────────────────────────────────────────────────────── */

export function addNotebookPage(id: number, title?: string) {
  return request<{ page: NotebookPage; notebook: Notebook }>(`/notebooks/${id}/pages`, {
    method: 'POST',
    body: JSON.stringify({ title }),
  })
}

export function saveNotebookPage(
  id: number,
  pageId: number,
  body: { title?: string; blocks?: NotebookBlock[] },
  unlockToken?: string | null
) {
  return request<{ page: NotebookPage; notebook: Notebook }>(`/notebooks/${id}/pages/${pageId}`, {
    method: 'PATCH',
    headers: unlockToken ? { 'X-NB-Token': unlockToken } : undefined,
    body: JSON.stringify(body),
  })
}

export function deleteNotebookPage(id: number, pageId: number) {
  return request<{ ok: boolean; notebook: Notebook }>(`/notebooks/${id}/pages/${pageId}`, { method: 'DELETE' })
}

/* ── 附件 ────────────────────────────────────────────────────── */

export function uploadNotebookAsset(
  id: number,
  body: { kind: 'image' | 'audio'; dataUrl: string; name?: string; duration?: number; width?: number; height?: number }
) {
  return request<{ asset: NotebookAsset }>(`/notebooks/${id}/assets`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function deleteNotebookAsset(id: number, assetId: number) {
  return request<{ ok: boolean }>(`/notebooks/${id}/assets/${assetId}`, { method: 'DELETE' })
}

/* ── 加密 ────────────────────────────────────────────────────── */

export function lockNotebook(id: number, password: string, hint = '') {
  return request<{ notebook: Notebook; token: string; expiresAt: string }>(`/notebooks/${id}/lock`, {
    method: 'POST',
    body: JSON.stringify({ password, hint }),
  })
}

export function unlockNotebook(id: number, password: string) {
  return request<{ ok: boolean; locked: boolean; token?: string; expiresAt?: string }>(
    `/notebooks/${id}/unlock`,
    { method: 'POST', body: JSON.stringify({ password }) }
  )
}

export function removeNotebookLock(id: number, password: string) {
  return request<{ ok: boolean }>(`/notebooks/${id}/lock/remove`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  })
}

/* ── 分享 / 公开 ─────────────────────────────────────────────── */

export function shareNotebook(id: number) {
  return request<{ shareCode: string }>(`/notebooks/${id}/share`, { method: 'POST' })
}

export function resetNotebookShare(id: number) {
  return request<{ shareCode: string }>(`/notebooks/${id}/share/reset`, { method: 'POST' })
}

export function publishNotebook(id: number, visibility: 'private' | 'unlisted' | 'public', title?: string) {
  return request<{ notebook: Notebook }>(`/notebooks/${id}/publish`, {
    method: 'POST',
    body: JSON.stringify({ visibility, title }),
  })
}

/* ── 公开读取（免登录） ─────────────────────────────────────── */

export function publicNotebooks() {
  return request<{
    items: Array<{
      id: number
      title: string
      description: string
      kind: 'note' | 'audio'
      color: string
      pageCount: number
      audioSeconds: number
      locked: boolean
      author: string
      shareCode: string
      updatedAt: string
    }>
  }>('/public/notebooks', { auth: false })
}

export function publicNotebook(code: string, unlockToken?: string | null) {
  return request<{
    notebook: Notebook
    pages: NotebookPage[]
    assets: NotebookAsset[]
    unlocked: boolean
    shareCode: string
  }>(`/public/notebooks/${encodeURIComponent(code)}`, {
    auth: false,
    headers: unlockToken ? { 'X-NB-Token': unlockToken } : undefined,
  })
}

export function publicUnlockNotebook(code: string, password: string) {
  return request<{ ok: boolean; token?: string; expiresAt?: string }>(
    `/public/notebooks/${encodeURIComponent(code)}/unlock`,
    { auth: false, method: 'POST', body: JSON.stringify({ password }) }
  )
}

/* ── 导出（二进制） ─────────────────────────────────────────── */

/** 后端 format=print 才是"可直接打印/存 PDF"的 HTML；pdf 是它的别名 */
function normalizeFormat(format: NotebookExportFormat) {
  return format === 'pdf' ? 'print' : format
}

export async function fetchNotebookExport(
  id: number,
  format: NotebookExportFormat,
  unlockToken?: string | null
): Promise<{ blob: Blob; filename: string }> {
  const res = await fetch(`${API}/notebooks/${id}/export?format=${normalizeFormat(format)}`, {
    headers: authHeaders(unlockToken ? { 'X-NB-Token': unlockToken } : {}),
  })
  if (!res.ok) {
    const detail = await res.json().catch(() => null)
    throw new Error(detail?.error?.message ?? `导出失败（HTTP ${res.status}）`)
  }
  const blob = await res.blob()
  const disposition = res.headers.get('Content-Disposition') ?? ''
  // match[1] 在严格索引检查下是 string | undefined，取出来先兜一层
  const captured = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1]
  const filename = captured ? decodeURIComponent(captured) : `notebook-${id}.${format}`
  return { blob, filename }
}

export async function fetchPublicNotebookExport(
  code: string,
  format: NotebookExportFormat,
  unlockToken?: string | null
): Promise<{ blob: Blob; filename: string }> {
  const res = await fetch(`${API}/public/notebooks/${encodeURIComponent(code)}/export?format=${normalizeFormat(format)}`, {
    headers: unlockToken ? { 'X-NB-Token': unlockToken } : {},
  })
  if (!res.ok) {
    const detail = await res.json().catch(() => null)
    throw new Error(detail?.error?.message ?? `导出失败（HTTP ${res.status}）`)
  }
  const blob = await res.blob()
  const disposition = res.headers.get('Content-Disposition') ?? ''
  const captured = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1]
  return { blob, filename: captured ? decodeURIComponent(captured) : `notebook.${format}` }
}

/* ── 附件字节 ───────────────────────────────────────────────── */

/** 登录状态下取附件（走 blob，不把 token 放在 URL 里）
 *  加密本要带上解锁令牌 —— 后端把附件也算在密文里，光有身份不够 */
export async function fetchAssetBlob(assetId: number, unlockToken?: string | null): Promise<Blob> {
  const res = await fetch(`${API}/notebook-assets/${assetId}`, {
    headers: authHeaders(unlockToken ? { 'X-NB-Token': unlockToken } : {}),
  })
  if (!res.ok) throw new Error(`附件读取失败（HTTP ${res.status}）`)
  return res.blob()
}

/** 公开分享页取附件：凭证是分享码（加密本还要再加解锁令牌） */
export async function fetchPublicAssetBlob(
  assetId: number,
  code: string,
  unlockToken?: string | null
): Promise<Blob> {
  const res = await fetch(`${API}/notebook-assets/${assetId}?code=${encodeURIComponent(code)}`, {
    headers: unlockToken ? { 'X-NB-Token': unlockToken } : {},
  })
  if (!res.ok) throw new Error(`附件读取失败（HTTP ${res.status}）`)
  return res.blob()
}

/* ── 导入 ───────────────────────────────────────────────────── */

export function importNotebook(data: unknown) {
  return request<{ notebook: Notebook; assets: number; droppedAssets: number }>('/notebooks/import', {
    method: 'POST',
    body: JSON.stringify({ data }),
  })
}
