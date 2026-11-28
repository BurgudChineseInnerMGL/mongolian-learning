/**
 * 背单词相关的接口（P4.18）：
 *   · 错词清单 / 生成错词本 / 移出错词本
 *   · 只报时长（提交卡片时时长随 review 一起上去，不用单独调）
 *
 * 队列和判分仍在 stores/session.ts 里直接调 request —— 它们和会话状态绑得比较紧，
 * 这里只放"可独立调用"的几条。
 */
import { request } from './client'
import type { StudyRecord, WordbookEntry } from '@/types'

export interface WeakWord extends WordbookEntry {
  wordbookName: string
  lapses: number
  wrongAt: string | null
}

export interface WeakListResult {
  items: WeakWord[]
  total: number
  byBook: { id: number; name: string; n: number }[]
}

export function fetchWeakWords(params: { limit?: number; minLapses?: number; book?: number } = {}) {
  const q = new URLSearchParams()
  if (params.limit) q.set('limit', String(params.limit))
  if (params.minLapses) q.set('minLapses', String(params.minLapses))
  if (params.book) q.set('book', String(params.book))
  const qs = q.toString()
  return request<WeakListResult>(`/study/weak${qs ? `?${qs}` : ''}`)
}

export interface BuildWeakBookResult {
  bookId: number
  bookName: string
  created: boolean
  added: number
  total: number
  weakTotal: number
  full: boolean
}

export function buildWeakBook() {
  return request<BuildWeakBookResult>('/study/weak/book', { method: 'POST', body: '{}' })
}

export function clearWeakWord(entryId: number) {
  return request<{ cleared: boolean; weakTotal: number }>(`/study/weak/${entryId}/clear`, {
    method: 'POST',
    body: '{}',
  })
}

/** 只报时长（秒）。一张卡都没提交就关掉弹窗时用。 */
export function reportStudyTime(seconds: number) {
  return request<{ added: number; today: StudyRecord | null }>('/study/time', {
    method: 'POST',
    body: JSON.stringify({ seconds: Math.round(seconds) }),
  })
}
