/**
 * 背单词的一轮复习（会话状态）+ 题型系统骨架。
 *
 * 三种主动回忆题型，答对答错都走**同一套调度**（POST /api/study/review）：
 *   词义选择 choice —— 看蒙文选释义（干扰项由后端从其它词条抽好）
 *   拼写     spell  —— 看释义拼出蒙文
 *   例句填空 cloze  —— 笔记里挖空，填出这个词
 * 外加一个「复习卡」自评模式（显示答案后自己点 忘了/认识/很简单）。
 *
 * 自动判分的题目：判对 → good，判错 → again；判完先停在反馈上，
 * 点「下一张」才真正提交，这样用户能看到正确答案。
 *
 * ── P4.19 判分 ──────────────────────────────────────────────────
 * 拼写 / 填空不再用字符串相等判分，走 utils/answerCheck：
 *   空格（NNBSP vs 普通空格）、连写符（FVS/MVS/ZWJ/ZWNJ）、结尾标点、
 *   大小写都不算错；差 1–2 个字符提示"差一点"但仍判错；
 *   笔记里的「西里尔：…」可以作为备选答案。
 * 空答案不再静默返回，会给一句提示；卡住可以「提示」或「不会，看答案」。
 *
 * ── P4.18 三件事 ────────────────────────────────────────────────
 * 1. 计时：每张卡从"出现"到"点下一张"的时长随 review 一起上报。
 *    单张上限 5 分钟（走神/接电话不该算学习），后端再按 30 分钟兜底。
 *    中途关掉弹窗时把当前这张的时长用 /study/time 补报，不丢。
 * 2. 本轮循环：答错的词自动排回队尾再考一遍（study.recycleWrong 可关），
 *    每个词最多重排 2 次 —— 防止"一直错、一直考"卡死在一张卡上。
 * 3. 专项：scope='weak' 只出错词（错词本），不受每日额度限制。
 */
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { request } from '@/api/client'
import { reportStudyTime } from '@/api/study'
import { useStudyStore } from './study'
import { useI18nStore } from './i18n'
import {
  answerHint,
  checkAnswer,
  cyrillicFromNote,
  hasCyrillic,
  type CheckResult,
} from '@/utils/answerCheck'
import { hasMn } from '@/utils/mongolian'
import type { WordbookEntry } from '@/types'

export type Grade = 'again' | 'good' | 'easy'
export type Mode = 'card' | 'choice' | 'spell' | 'cloze'
export type Scope = 'all' | 'weak'

const MODES: Mode[] = ['card', 'choice', 'spell', 'cloze']
/** 单张卡最多算多少秒（5 分钟） */
const MAX_CARD_SECONDS = 300
/** 一张卡至少停留 2 秒才计时，避免手滑连点把时长刷上去 */
const MIN_CARD_SECONDS = 2
/** 每个词在一轮里最多重排几次 */
const MAX_REQUEUE = 2
/** 队列长度上限（重排会加长队列） */
const MAX_QUEUE = 120

/** 带题型附加数据的卡片 */
export interface StudyCard extends WordbookEntry {
  options: string[]
  cloze: string
  /** 被挖掉的那个词形（填空的正确答案）—— 老接口没有，退回 text */
  clozeAnswer?: string
}

export const useSessionStore = defineStore('session', () => {
  const study = useStudyStore()
  const i18n = useI18nStore()
  const queue = ref<StudyCard[]>([])
  const remaining = ref(0)
  const index = ref(0)
  const revealed = ref(false)
  const loading = ref(false)
  const error = ref('')
  const finished = ref(false)
  const answered = ref(0)
  /** 'all' 计划 | 'weak' 错词专项 */
  const scope = ref<Scope>('all')

  const mode = ref<Mode>('choice')
  const input = ref('')
  const feedback = ref<'none' | 'right' | 'wrong'>('none')
  const picked = ref('')
  let pending: Grade | null = null

  /* ── 判分细节（P4.19）───────────────────────────────────────── */
  /** 这道题怎么判的：完全一致 / 只差看不见的字符 / 命中西里尔 / 错 */
  const lastCheck = ref<CheckResult | null>(null)
  /** 「提示」显示的那行字（首字 + 长度），没点过就是空 */
  const hintText = ref('')
  const hintUsed = ref(false)
  /** 空答案 / 太长之类的即时提示（不是判分结果） */
  const inputMsg = ref('')
  /** 这道题是「不会，看答案」过的 */
  const gaveUp = ref(false)
  /** 本轮：自己判对的数量 / 只差看不见字符就答对的数量 */
  const overridden = ref(0)
  const softCount = ref(0)
  /** 正在提交（防连点重复提交） */
  let submitting = false
  
  /** 本轮答错的词（「只练错词」用；按 id 去重） */
  const wrongCards = ref<StudyCard[]>([])
  const wrongCount = computed(() => wrongCards.value.length)

  /** 上一次提交后排出的间隔（天）—— 界面显示「下次约 x 天后」，只告知、不拦截 */
  const lastInterval = ref<number | null>(null)
  /** 刚才这张提交后是否进了错词本（界面给一句提示） */
  const justWeak = ref(false)
  /** 服务端当前错词总数（学习面板的角标用它） */
  const weakTotal = ref(0)
  /** weakTotal 是否已经从后端拿到过 —— 拿到过就以它为准，别用 stats 里的旧值 */
  const weakKnown = ref(false)

  /* ── 计时 ─────────────────────────────────────────────────── */
  /** 当前这张卡的开始时间（ms）；null = 没在答题（加载中 / 已结束） */
  let cardStartedAt: number | null = null
  /** 本轮累计秒数（含已上报 + 未上报） */
  const trackedSeconds = ref(0)
  /** 还没上报的秒数 */
  let pendingSeconds = 0
  /** 本轮提交次数 / 答对次数 —— 结束页算正确率 */
  const submissions = ref(0)
  const rightSubmissions = ref(0)
  /** 本轮重排过几次（提示"其中 N 张又考了一遍"） */
  const requeued = ref(0)

  const accuracy = computed(() =>
    submissions.value === 0 ? 0 : Math.round((rightSubmissions.value / submissions.value) * 100)
  )
  /** mm:ss */
  const durationText = computed(() => {
    const s = Math.max(0, Math.round(trackedSeconds.value))
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
  })

  const current = computed<StudyCard | null>(() => queue.value[index.value] ?? null)
  const total = computed(() => queue.value.length)
  /** 计划里启用的题型（用户可在设置里关掉某些题型）；至少留一个 */
  const allowedModes = computed<Mode[]>(() => {
    const list = study.modes.filter((m): m is Mode => MODES.includes(m))
    return list.length ? list : ['card']
  })
  const modeAllowed = (m: Mode) => allowedModes.value.includes(m)
  const answerText = computed(() => (current.value?.meaning ?? '').trim())
  const canCloze = computed(() => Boolean(current.value?.cloze))
  // 注意用 ?. —— 后端万一没返回 options（旧版本/接口变更），这里不能抛错
  const canChoice = computed(() => (current.value?.options?.length ?? 0) >= 2)
  /** 拼写要"看释义写词"：没词形、没释义就没法出题 */
  const canSpell = computed(() => Boolean(current.value?.text?.trim()) && Boolean(answerText.value))
  /** 当前题型是否既启用、又有数据支撑（选择需要 ≥2 个选项，填空需要例句，拼写需要释义） */
  const modeUsable = (m: Mode) => {
    if (!modeAllowed(m)) return false
    if (m === 'choice') return canChoice.value
    if (m === 'cloze') return canCloze.value
    if (m === 'spell') return canSpell.value
    return true
  }

  /**
   * 这道题该写什么 —— 全站只有这一处口径。
   *   spell：词形（看释义拼词）
   *   cloze：被挖掉的那个词形（**不是释义**，这里以前写错了，
   *          导致填空题的正确答案是释义，永远对不上）
   *   choice / card：释义
   */
  const expectedText = computed(() => {
    const card = current.value
    if (!card) return ''
    if (mode.value === 'spell') return String(card.text ?? '').trim()
    if (mode.value === 'cloze') return String(card.clozeAnswer || card.text || '').trim()
    return answerText.value
  })

  /** 也接受的写法：笔记里的「西里尔：…」（导入词典时自动写的） */
  const alternates = computed<string[]>(() => {
    const cy = cyrillicFromNote(current.value?.note)
    return cy ? [cy] : []
  })

  const inputFilled = computed(() => input.value.trim().length > 0)

  /** 用户打的是西里尔、但这道题要传统蒙文 —— 判错时给一句更具体的话 */
  const wrongScript = computed(
    () =>
      feedback.value === 'wrong' &&
      hasCyrillic(input.value) &&
      hasMn(expectedText.value) &&
      lastCheck.value?.kind === 'wrong'
  )

  const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')


  /** 开始给当前这张卡计时（换卡、开局都调） */
  function startCardClock() {
    cardStartedAt = Date.now()
  }

  /** 取走当前这张卡的时长（秒），并把计时重置到"现在" */
  function takeCardSeconds() {
    if (cardStartedAt === null) return 0
    const now = Date.now()
    const raw = Math.round((now - cardStartedAt) / 1000)
    cardStartedAt = now
    if (raw < MIN_CARD_SECONDS) return 0
    const capped = Math.min(raw, MAX_CARD_SECONDS)
    trackedSeconds.value += capped
    return capped
  }

  /**
   * 把还没上报的时长发上去。
   * 正常提交时随 review 一起走（见 next），这里只处理"一张都没交就关掉"的情况。
   */
  async function flushTime() {
    const now = takeCardSeconds()
    pendingSeconds += now
    const seconds = pendingSeconds
    if (seconds < 5) return
    pendingSeconds = 0
    try {
      await reportStudyTime(seconds)
    } catch {
      // 报不上去就算了：下次进会话会重新累计，不值得打断用户
    }
  }

  function resetQuestion() {
    input.value = ''
    feedback.value = 'none'
    picked.value = ''
    pending = null
    revealed.value = false
    // 判分细节跟着卡片走，换卡必须清干净 —— 否则下一张会带着上一张的"差一点"提示
    lastCheck.value = null
    hintText.value = ''
    hintUsed.value = false
    inputMsg.value = ''
    gaveUp.value = false
    // 注意：lastInterval 不在这里清 —— 它是「上一张排出的间隔」，
    // 提交后才算出来，清了就永远显示不出来（这是踩过的坑）。
  }

  function setMode(next: Mode) {
    // 计划里关掉的题型、或这个词没有对应数据（没有选项/笔记）都不让切
    if (!modeUsable(next)) return
    mode.value = next
    resetQuestion()
  }

  /**
   * 这张卡撑不住当前题型（没释义 / 没例句 / 计划里关掉了）就退到第一个能用的。
   * 换卡后必须调一次 —— 否则会停在一道答不了的题上（比如这个词没写释义）。
   */
  function ensureMode() {
    if (modeUsable(mode.value)) return
    mode.value = allowedModes.value.find((m) => modeUsable(m)) ?? 'card'
  }

  /** 拉一轮队列。scope='weak' 只出错词（错词本专项） */
  async function load(limit = 50, nextScope: Scope = 'all') {
    loading.value = true
    error.value = ''
    scope.value = nextScope
    try {
      const suffix = nextScope === 'weak' ? '&scope=weak' : ''
      const res = await request<{
        items: StudyCard[]
        remaining: number
        plan?: { weakTotal?: number }
      }>(`/study/queue?limit=${limit}${suffix}`)
      queue.value = res.items
      remaining.value = res.remaining
      weakTotal.value = res.plan?.weakTotal ?? weakTotal.value
      if (typeof res.plan?.weakTotal === 'number') weakKnown.value = true
      index.value = 0
      answered.value = 0
      submissions.value = 0
      rightSubmissions.value = 0
      requeued.value = 0
      wrongCards.value = []
      justWeak.value = false
      overridden.value = 0
      softCount.value = 0
      trackedSeconds.value = 0
      pendingSeconds = 0
      finished.value = res.items.length === 0
      resetQuestion()
      if (finished.value) cardStartedAt = null
      else startCardClock()
      // 当前题型不可用（计划里关掉了 / 这个词没有选项或例句）就退到第一个可用题型
      ensureMode()
    } catch (err) {
      error.value = err instanceof Error ? err.message : '取不到复习队列'
    } finally {
      loading.value = false
    }
  }

  /** 只练错词（本轮答错的那些），不影响记忆曲线的记录方式 */
  function retryWrong() {
    if (wrongCards.value.length === 0) return
    void flushTime()
    queue.value = [...wrongCards.value]
    remaining.value = wrongCards.value.length
    wrongCards.value = []
    index.value = 0
    answered.value = 0
    submissions.value = 0
    rightSubmissions.value = 0
    requeued.value = 0
    overridden.value = 0
    softCount.value = 0
    finished.value = false
    error.value = ''
    scope.value = 'weak'
    resetQuestion()
    ensureMode()
    startCardClock()
  }

  /** 重排：把答错的词复制一张放队尾，最多 MAX_REQUEUE 次 */
  function requeueForRetry(card: StudyCard) {
    if (study.recycleWrong === false) return false
    if (queue.value.length >= MAX_QUEUE) return false
    const times = queue.value.filter((c) => c.id === card.id).length
    if (times > MAX_REQUEUE) return false
    queue.value.push({ ...card })
    requeued.value += 1
    return true
  }

  function reveal() {
    revealed.value = true
  }

  /** 判分：记录结果并展示反馈，但不立刻翻页 */
  function evaluate(correct: boolean) {
    if (feedback.value !== 'none') return
    feedback.value = correct ? 'right' : 'wrong'
    pending = correct ? 'good' : 'again'
    revealed.value = true
  }

  function pickOption(option: string) {
    // 判完就不再改选 —— 否则点了别的选项会把"选错的那个"红标挪走
    if (feedback.value !== 'none') return
    picked.value = option
    evaluate(normalize(option) === normalize(answerText.value))
  }

  /**
   * 检查用户填的答案。
   *
   * 空答案以前是静默 return：点了「检查」什么都不发生，用户以为按钮坏了。
   * 现在给一句提示。判分本身交给 utils/answerCheck（空格/连写符/标点宽容，
   * 西里尔算备选，差一两个字符只提示不认对）。
   */
  function checkInput() {
    const card = current.value
    if (!card || feedback.value !== 'none') return
    if (!inputFilled.value) {
      inputMsg.value = i18n.t('先写出答案，再点检查')
      return
    }
    if (input.value.length > 400) {
      inputMsg.value = i18n.t('这也太长了，检查一下是不是贴错了')
      return
    }
    inputMsg.value = ''
    const res = checkAnswer(input.value, expectedText.value, alternates.value)
    lastCheck.value = res
    if (res.ok && res.kind === 'soft') softCount.value += 1
    evaluate(res.ok)
  }

  /** 「提示」：给首字和长度，不给整个词。不影响判分口径。 */
  function useHint() {
    if (!expectedText.value || feedback.value !== 'none') return
    hintUsed.value = true
    const h = answerHint(expectedText.value)
    hintText.value = i18n.t(
      h.words > 1 ? '以 {first} 开头 · {chars} 个字符 · {words} 个词' : '以 {first} 开头 · {chars} 个字符',
      { first: h.first, chars: h.chars, words: h.words }
    )
  }

  /** 「不会，看答案」：直接亮答案，按 again 记（和自己写错同一个口径） */
  function giveUp() {
    if (feedback.value !== 'none' || !current.value) return
    gaveUp.value = true
    lastCheck.value = null
    inputMsg.value = ''
    evaluate(false)
  }

  /**
   * 判错过、但用户认为自己的写法也对（蒙文有并行的规范写法，判分器不可能全知道）。
   * 按 good 提交，本轮统计里单列一项，不混进"正确率"里装漂亮。
   */
  function overrideCorrect() {
    if (feedback.value !== 'wrong') return
    overridden.value += 1
    void next('good')
  }

  /** 提交并前进；没判过分的（复习卡自评）用传进来的 grade */
  async function next(grade?: Grade) {
    const card = current.value
    if (!card || submitting) return
    const g = grade ?? pending ?? 'good'
    const seconds = takeCardSeconds()
    // 连按回车 / 连点「下一张」时只提交一次 —— 否则同一张会被记两遍，
    // 记忆曲线被推两次，「作答次数」也翻倍。
    submitting = true
    error.value = ''
    try {
      const res = await request<{
        intervalDays?: number
        weak?: boolean
        weakTotal?: number
      }>('/study/review', {
        method: 'POST',
        body: JSON.stringify({ entryId: card.id, grade: g, seconds }),
      })
      lastInterval.value = res.intervalDays ?? null
      justWeak.value = Boolean(res.weak)
      if (typeof res.weakTotal === 'number') {
        weakTotal.value = res.weakTotal
        weakKnown.value = true
      }

      submissions.value += 1
      if (g === 'again') {
        // 答错的记下来，一轮结束后可以「只练错词」
        if (!wrongCards.value.some((c) => c.id === card.id)) wrongCards.value.push(card)
        requeueForRetry(card)
      } else {
        rightSubmissions.value += 1
      }
      answered.value += 1
      remaining.value = Math.max(0, remaining.value - 1)
      resetQuestion()
      if (index.value + 1 >= queue.value.length) {
        index.value = queue.value.length
        finished.value = true
        cardStartedAt = null
      } else {
        index.value += 1
        ensureMode()
        startCardClock()
      }
    } catch (err) {
      error.value = err instanceof Error ? err.message : '提交失败'
      // 提交失败时把这张卡的时间留着，下次提交一起报
      pendingSeconds += seconds
    } finally {
      submitting = false
    }
  }

  /** 换新一批（结束后再来一轮） */
  async function reload(limit = 50) {
    await flushTime()
    await load(limit, scope.value)
  }

  function setWeakTotal(n: number) {
    weakTotal.value = n
    weakKnown.value = true
  }

  return {
    queue,
    remaining,
    index,
    revealed,
    loading,
    error,
    finished,
    answered,
    wrongCards,
    wrongCount,
    lastInterval,
    justWeak,
    weakTotal,
    weakKnown,
    scope,
    mode,
    input,
    feedback,
    picked,
    current,
    total,
    answerText,
    expectedText,
    alternates,
    canCloze,
    canChoice,
    canSpell,
    inputFilled,
    allowedModes,
    modeAllowed,
    modeUsable,
    /* 判分细节（P4.19） */
    lastCheck,
    hintText,
    hintUsed,
    inputMsg,
    gaveUp,
    overridden,
    softCount,
    wrongScript,
    /* 计时 / 本轮统计 */
    trackedSeconds,
    durationText,
    submissions,
    rightSubmissions,
    accuracy,
    requeued,
    load,
    reload,
    reveal,
    setMode,
    pickOption,
    checkInput,
    useHint,
    giveUp,
    overrideCorrect,
    next,
    retryWrong,
    flushTime,
    setWeakTotal,
  }
})
