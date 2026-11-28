/**
 * 个人记录 / 汇总。
 * 进「学习」面板时拉一次；写今日记录后重新拉，保证数字是后端的真实值。
 */
import { ref } from 'vue'
import { defineStore } from 'pinia'
import { fetchStats, saveRecord } from '@/api/profile'
import { ApiError } from '@/api/client'
import type { StudyRecord, UserStats } from '@/types'

export const useProfileStore = defineStore('profile', () => {
  const stats = ref<UserStats | null>(null)
  const recent = ref<StudyRecord[]>([])
  const loading = ref(false)
  const error = ref('')

  const fail = (err: unknown) => {
    error.value = err instanceof ApiError ? err.message : '拿不到记录，稍后再试'
  }

  async function load() {
    loading.value = true
    error.value = ''
    try {
      const res = await fetchStats()
      stats.value = res.stats
      recent.value = res.recent
    } catch (err) {
      fail(err)
    } finally {
      loading.value = false
    }
  }

  /** 写某天（默认今天）的记录，写完重新拉汇总 */
  async function log(day: string, patch: { newCount?: number; reviewCount?: number; minutes?: number; note?: string }) {
    error.value = ''
    try {
      await saveRecord(day, patch)
      await load()
      return true
    } catch (err) {
      fail(err)
      return false
    }
  }

  return { stats, recent, loading, error, load, log }
})
