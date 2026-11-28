/**
 * 背单词计划（用户自定义）。
 * 已登录时和后端同步：进页面用用户资料里的值初始化，改动后节流写回
 * （PATCH /api/users/me）—— 这样换设备登录也是同一套设置。
 *
 * 计划包含：
 *   dailyNew     每日新词上限
 *   dailyReview  每日复习上限（参考值，显示用）
 *   reviewLimit  复习硬上限，0 = 不封顶（旧账优先还完）
 *   orderMode    出题顺序 smart（到期优先）/ random（随机出现）
 *   modes        启用的题型
 *   mixMastered  是否把已掌握的词按比例混进来（重复背诵）
 *   recycleWrong 本轮答错的词是否自动排回队尾再考一遍（默认开）
 */
import { ref } from 'vue'
import { defineStore } from 'pinia'
import type { AuthUser, StudyModeId } from '@/types'

const MIN = 0
const MAX = 200
const SAVE_DELAY = 600
const ALL_MODES: StudyModeId[] = ['card', 'choice', 'spell', 'cloze']

export const useStudyStore = defineStore('study', () => {
  const dailyNew = ref(10)
  const dailyReview = ref(20)
  const reviewLimit = ref(0)
  const orderMode = ref<'smart' | 'random'>('smart')
  const modes = ref<StudyModeId[]>([...ALL_MODES])
  const mixMastered = ref(false)
  const recycleWrong = ref(true)
  const saving = ref(false)
  /** 本地有改动还没写回后端 */
  const dirty = ref(false)

  let timer: ReturnType<typeof setTimeout> | undefined

  const clamp = (n: number) => Math.max(MIN, Math.min(MAX, Math.round(n)))

  /** 登录后（或拉回用户资料后）用后端的值初始化 */
  function loadFrom(user: Partial<AuthUser> | null) {
    if (!user) return
    dailyNew.value = clamp(user.dailyNew ?? 10)
    dailyReview.value = clamp(user.dailyReview ?? 20)
    reviewLimit.value = clamp(user.reviewLimit ?? 0)
    orderMode.value = user.orderMode === 'random' ? 'random' : 'smart'
    // 后端可能没返回 modes（老版本）或返回未知名；没返回就保留当前值，
    // 返回了但一个都不合法才退回复习卡，避免把计划清空
    if (user.modes) {
      const list = user.modes.filter((m): m is StudyModeId => ALL_MODES.includes(m))
      modes.value = list.length ? list : ['card']
    }
    if (user.mixMastered !== undefined) mixMastered.value = Boolean(user.mixMastered)
    if (user.recycleWrong !== undefined) recycleWrong.value = Boolean(user.recycleWrong)
    dirty.value = false
  }

  function scheduleSave() {
    clearTimeout(timer)
    timer = setTimeout(() => void persist(), SAVE_DELAY)
  }

  /** 改一个数字项（±5 之类），并安排写回后端 */
  function setDaily(key: 'dailyNew' | 'dailyReview' | 'reviewLimit', value: number) {
    const next = clamp(value)
    if (key === 'dailyNew') dailyNew.value = next
    else if (key === 'dailyReview') dailyReview.value = next
    else reviewLimit.value = next
    dirty.value = true
    scheduleSave()
  }

  function step(key: 'dailyNew' | 'dailyReview' | 'reviewLimit', delta: number) {
    setDaily(key, (key === 'dailyNew' ? dailyNew.value : key === 'dailyReview' ? dailyReview.value : reviewLimit.value) + delta)
  }

  /** 切换题型开关（至少留一个） */
  function toggleMode(mode: StudyModeId) {
    const has = modes.value.includes(mode)
    const next = has ? modes.value.filter((m) => m !== mode) : [...modes.value, mode]
    if (next.length === 0) return
    modes.value = next
    dirty.value = true
    scheduleSave()
  }

  function setOrder(value: 'smart' | 'random') {
    orderMode.value = value
    dirty.value = true
    scheduleSave()
  }

  function setMixMastered(value: boolean) {
    mixMastered.value = value
    dirty.value = true
    scheduleSave()
  }

  /** 本轮答错的词要不要自动排回队尾再考一遍 */
  function setRecycleWrong(value: boolean) {
    recycleWrong.value = value
    dirty.value = true
    scheduleSave()
  }

  /** 立刻写回后端（没用上也没关系，改完 600ms 会自动调） */
  async function persist() {
    if (!dirty.value) return
    // 动态 import：避免 store 之间静态循环引用
    const { useUserStore } = await import('./user')
    const user = useUserStore()
    if (!user.isLoggedIn) return

    saving.value = true
    try {
      await user.patch({
        dailyNew: dailyNew.value,
        dailyReview: dailyReview.value,
        reviewLimit: reviewLimit.value,
        orderMode: orderMode.value,
        modes: modes.value,
        mixMastered: mixMastered.value,
        recycleWrong: recycleWrong.value,
      })
      dirty.value = false
    } catch (err) {
      console.warn('[study] 设置写回后端失败，本地值保留：', err)
    } finally {
      saving.value = false
    }
  }

  return {
    dailyNew,
    dailyReview,
    reviewLimit,
    orderMode,
    modes,
    mixMastered,
    recycleWrong,
    saving,
    dirty,
    loadFrom,
    setDaily,
    step,
    toggleMode,
    setOrder,
    setMixMastered,
    setRecycleWrong,
    persist,
  }
})
