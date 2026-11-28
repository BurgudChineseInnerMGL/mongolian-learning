/**
 * 页面文案（P4.29）：校对台读清单、交投稿。
 * 对应 backend/src/routes/copy.mjs。
 *
 * 一份"可改的文案"统一成 CopyItem：kind 决定它落在哪张表
 *   i18n → 界面小字（i18n_messages，key 是中文原文）
 *   slot → 页面整段大字（copy_slots，key 是位置名）
 * 前端不需要知道后面是哪张表，投稿也只传 {kind,key,mn}。
 */
import { request } from './client'

export type CopyKind = 'i18n' | 'slot'
export type CopyStatus = 'pending' | 'approved' | 'rejected'

export interface CopyItem {
  kind: CopyKind
  key: string
  area: string
  /** 怎么称呼这一条：小字是中文原文，大字是位置说明 */
  zh: string
  mn: string
  en: string
  slot?: string
}

export interface CopySlot {
  slot: string
  area: string
  label: string
  mn: string
  edited: boolean
  updatedAt: string
}

export interface CopyCatalog {
  version: string
  items: CopyItem[]
  areas: { area: string; total: number }[]
  limits: { maxItems: number; maxText: number; daily: number }
}

export interface SubmissionItem {
  kind: CopyKind
  key: string
  area: string
  zh: string
  from: string
  to: string
}

export interface CopySubmission {
  id: number
  note: string
  items: SubmissionItem[]
  count: number
  status: CopyStatus
  reviewNote: string
  createdAt: string
  reviewedAt: string | null
  author: { id: number; username: string } | null
}

/** 首屏只要三条大字，不用为它拉整张表 */
export function copySlots() {
  return request<{ version: string; slots: CopySlot[] }>('/copy/slots')
}

/** 校对台数据源：全部可编辑文案（900 多条，一次拉完） */
export function copyCatalog() {
  return request<CopyCatalog>('/copy/catalog')
}

export function submitCopy(payload: {
  note: string
  items: { kind: CopyKind; key: string; mn: string }[]
}) {
  return request<{ item: CopySubmission }>('/copy/submissions', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function myCopySubmissions() {
  return request<{ items: CopySubmission[]; dailyLimit: number }>('/copy/submissions/mine')
}

/* ── 站主 ────────────────────────────────────────────────────── */

export function adminCopySubmissions(status: CopyStatus | 'all' = 'pending') {
  const suffix = status === 'all' ? '' : `?status=${status}`
  return request<{ items: CopySubmission[]; counts: Record<CopyStatus, number> }>(
    `/admin/copy/submissions${suffix}`
  )
}

export function adminDecideCopy(id: number, action: 'approve' | 'reject', note = '') {
  return request<{ item: CopySubmission; applied?: number; missing?: number; version?: string }>(
    `/admin/copy/submissions/${id}/decide`,
    { method: 'POST', body: JSON.stringify({ action, note }) }
  )
}
