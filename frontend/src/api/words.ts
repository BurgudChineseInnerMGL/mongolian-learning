import { request } from './client'
import type { Word, WordDetail, Paginated } from '@/types'

export function searchWords(q: string, cursor?: string) {
  const params = new URLSearchParams({ q })
  if (cursor) params.set('cursor', cursor)
  return request<Paginated<Word>>(`/words/search?${params}`)
}

export function getWordDetail(id: number) {
  return request<WordDetail>(`/words/${id}`)
}
