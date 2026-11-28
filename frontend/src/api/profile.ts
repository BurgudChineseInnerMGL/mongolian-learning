/** 个人记录 / 详细资料 —— 对应 backend/src/routes/profile.mjs */
import { request } from './client'
import type { StudyRecord, UserStats } from '@/types'

export interface StatsResponse {
  stats: UserStats
  recent: StudyRecord[]
}

/** 汇总：单词本数、词条数、打卡天数、连续天数、今日记录… */
export function fetchStats() {
  return request<StatsResponse>('/users/me/stats')
}

export function fetchRecords(limit = 30) {
  return request<{ items: StudyRecord[] }>(`/users/me/records?limit=${limit}`)
}

/** 写某一天的记录（同一天再写就是覆盖） */
export function saveRecord(
  day: string,
  record: { newCount?: number; reviewCount?: number; minutes?: number; note?: string }
) {
  return request<{ record: StudyRecord }>(`/users/me/records/${day}`, {
    method: 'PUT',
    body: JSON.stringify(record),
  })
}
