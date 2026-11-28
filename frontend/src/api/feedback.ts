/** 问题反馈 —— 对应 backend/src/routes/feedback.mjs（P4.12） */
import { request } from './client'
import type { FeedbackItem, FeedbackKind, FeedbackStatus } from '@/types'

export interface FeedbackInput {
  kind: FeedbackKind
  title: string
  body: string
  contact?: string
  page?: string
}

export function createFeedback(input: FeedbackInput) {
  return request<{ item: FeedbackItem }>('/feedback', { method: 'POST', body: JSON.stringify(input) })
}

export function myFeedback() {
  return request<{ items: FeedbackItem[]; dailyLimit: number }>('/feedback/mine')
}

/** 站主：全部反馈。status / kind 为空表示不筛 */
export function adminFeedback(params: { status?: string; kind?: string; q?: string } = {}) {
  const qs = new URLSearchParams()
  if (params.status) qs.set('status', params.status)
  if (params.kind) qs.set('kind', params.kind)
  if (params.q?.trim()) qs.set('q', params.q.trim())
  const query = qs.toString()
  return request<{ items: FeedbackItem[]; counts: Record<FeedbackStatus, number> }>(
    `/admin/feedback${query ? `?${query}` : ''}`
  )
}

export function replyFeedback(id: number, reply: string) {
  return request<{ item: FeedbackItem }>(`/admin/feedback/${id}/reply`, {
    method: 'POST',
    body: JSON.stringify({ reply }),
  })
}

export function setFeedbackStatus(id: number, status: FeedbackStatus) {
  return request<{ item: FeedbackItem }>(`/admin/feedback/${id}/status`, {
    method: 'POST',
    body: JSON.stringify({ status }),
  })
}
