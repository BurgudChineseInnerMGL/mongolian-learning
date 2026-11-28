/**
 * 日志与存档（P4.28）—— 对应后端 routes/audit.mjs。
 *
 * 只有站主能看：这些记录里有别人的 IP、客户端和操作轨迹。
 */
import { request } from './client'

export interface AuditLogItem {
  id: number
  ts: string
  user_id: number | null
  username: string | null
  action: string
  method: string
  path: string
  query: string | null
  status: number
  ip: string
  port: number | null
  host: string | null
  client: string | null
  detail: string | null
  ms: number | null
}

export interface AuditStats {
  total: number
  last24h: number
  activeUsers24h: number
  oldest: string | null
  newest: string | null
  topActions: { action: string; n: number }[]
  submissions: number
  reviews: number
  lastPurge: {
    id: number
    ts: string
    target: string
    deleted: number
    cutoff: string
    prev_tail: string | null
    new_tail: string | null
    operator: string | null
    note: string | null
  } | null
  retentionMonths: number
}

export interface AuditVerify {
  ok: boolean
  checked: number
  total: number
  broken: {
    id: number
    ts: string
    expected: string
    stored: string
    prevExpected: string
  } | null
  headBoundary: boolean
  tailHash: string | null
  retentionMonths: number
}

export interface SubmissionItem {
  id: number
  kind: 'wordbook' | 'grammar'
  ref_id: number | null
  user_id: number | null
  username: string | null
  title: string | null
  ip: string | null
  port: number | null
  host: string | null
  client: string | null
  submitted_at: string
  payload_hash: string
  payload_size: number
  decision: string | null
  review_note: string | null
  reviewer: string | null
  decided_at: string | null
}

export interface SubmissionArchive {
  id: number
  kind: 'wordbook' | 'grammar'
  refId: number | null
  userId: number | null
  username: string | null
  title: string | null
  ip: string | null
  port: number | null
  host: string | null
  client: string | null
  submittedAt: string
  payloadHash: string
  intact: boolean
}

export interface SubmissionDetail {
  archive: SubmissionArchive
  payload: {
    name?: string | null
    publicTitle?: string | null
    publicDescription?: string | null
    visibility?: string | null
    includeNotes?: boolean
    entryCount?: number
    entries?: Record<string, unknown>[]
  } | null
  reviews: {
    id: number
    decision: string
    note: string | null
    reviewer: string | null
    reviewerId: number | null
    ip: string | null
    port: number | null
    client: string | null
    decidedAt: string
  }[]
}

export interface LogFilters {
  user?: string
  action?: string
  ip?: string
  from?: string
  to?: string
  status?: string
  limit?: number
  offset?: number
}

function qs(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export function fetchAuditStats() {
  return request<AuditStats>('/admin/audit/stats')
}

export function fetchAuditLogs(filters: LogFilters = {}) {
  return request<{ total: number; items: AuditLogItem[]; limit: number; offset: number }>(
    `/admin/audit/logs${qs({ ...filters })}`
  )
}

export function verifyAuditChain(fromId?: number) {
  return request<AuditVerify>(`/admin/audit/verify${qs({ fromId })}`)
}

export function fetchSubmissions(params: { kind?: string; q?: string; limit?: number; offset?: number } = {}) {
  return request<{ total: number; items: SubmissionItem[]; limit: number; offset: number }>(
    `/admin/audit/submissions${qs({ ...params })}`
  )
}

export function fetchSubmission(id: number) {
  return request<SubmissionDetail>(`/admin/audit/submissions/${id}`)
}

export function purgeAuditLogs(months: number, note = '') {
  return request<{ deleted: number; cutoff: string; months: number }>('/admin/audit/purge', {
    method: 'POST',
    body: JSON.stringify({ months, note }),
  })
}

/** 导出走浏览器下载：接口要带 Authorization，所以先 fetch 成 blob 再点链接 */
export async function downloadAuditLogs(filters: LogFilters = {}) {
  const { getToken } = await import('./client')
  const token = getToken()
  const res = await fetch(`/api/admin/audit/export${qs({ ...filters, limit: undefined, offset: undefined })}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok) throw new Error(`导出失败（HTTP ${res.status}）`)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `audit-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.jsonl`
  a.click()
  URL.revokeObjectURL(url)
}
