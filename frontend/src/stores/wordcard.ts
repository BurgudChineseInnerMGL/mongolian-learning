/**
 * 今日单词卡：从今天的学习队列里取词，做成可以翻面的速览卡。
 *
 * 只「看」不「记」—— 翻面、前后翻都不提交复习结果，和「开始背诵」那套答题流程互不干扰。
 *
 * 为什么不复用 session store：session.load() 会重置队列和已答计数，
 * 在这里调一次就把用户正在背的那一轮打断了。所以这里单独存一份卡，
 * 只借用同一个后端接口 `/study/queue`。
 */
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { request } from '@/api/client'
import type { WordbookEntry } from '@/types'

export const useWordCardStore = defineStore('wordcard', () => {
  const cards = ref<WordbookEntry[]>([])
  const index = ref(0)
  /** 是否已翻到背面 */
  const flipped = ref(false)
  const loading = ref(false)
  const error = ref('')
  /** 区分「还没取过」和「取过但是空的」—— 空态文案不一样 */
  const loaded = ref(false)

  const current = computed<WordbookEntry | null>(() => cards.value[index.value] ?? null)
  const total = computed(() => cards.value.length)
  const canPrev = computed(() => index.value > 0)
  const canNext = computed(() => index.value < cards.value.length - 1)

  async function load(limit = 20) {
    loading.value = true
    error.value = ''
    try {
      const res = await request<{ items: WordbookEntry[]; remaining: number }>(
        `/study/queue?limit=${limit}`
      )
      cards.value = res.items ?? []
      index.value = 0
      flipped.value = false
      loaded.value = true
    } catch (err) {
      error.value = err instanceof Error ? err.message : '取不到今天的词'
      loaded.value = true
    } finally {
      loading.value = false
    }
  }

  function flip() {
    flipped.value = !flipped.value
  }

  function prev() {
    if (!canPrev.value) return
    index.value -= 1
    flipped.value = false
  }

  function next() {
    if (!canNext.value) return
    index.value += 1
    flipped.value = false
  }

  return {
    cards,
    index,
    flipped,
    loading,
    error,
    loaded,
    current,
    total,
    canPrev,
    canNext,
    load,
    flip,
    prev,
    next,
  }
})
