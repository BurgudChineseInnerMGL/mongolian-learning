/**
 * 分享码的状态、取码、换码 —— 分享弹窗和「公开设置」弹窗共用。
 *
 * 为什么是码不是链接：`/s/{id}` 里的 id 是自增的，别人顺着编号一个个试就能
 * 翻到不该看的本子。码是随机的 8 位，猜不出来，也方便口头念、纸上抄。
 *
 * 但"码存在"不等于"别人能用"：私有 / 待审 / 被拒 / 被下架的本子，别人输进来
 * 一律是「分享码无效」。所以这里除了 code，还有一个更重要的 `state` ——
 * 用大白话告诉作者"这个码现在发出去有没有用"，不然他会以为已经分享出去了。
 */
import { computed, ref, type Ref } from 'vue'
import { ApiError } from '@/api/client'
import { ensureShareCode, resetShareCode } from '@/api/wordbooks'
import { ensureShareCode as ensureGrammarShare, resetShareCode as resetGrammarShare } from '@/api/grammar'
import type { BookVisibility, ReviewStatus } from '@/types'

export interface ShareableBook {
  id: number
  name: string
  /** 哪一个接口取码：词本 / 语法册（P4.10 起两种内容共用一套码） */
  kind?: 'wordbook' | 'grammar'
  visibility: BookVisibility
  reviewStatus: ReviewStatus
  /** 已经有了就直接用，省一次请求；空就现生成 */
  shareCode?: string
}

export type ShareTone = 'ok' | 'warn'

/** 生成时用的字符集（和后端一致）：去掉了 0/O/1/I/L 这几个最容易认错的 */
const CODE_ALPHABET = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/

/** 手输/粘贴的清洗：只留字母数字，转大写，最多 8 位 */
export function normalizeCode(input: string): string {
  return String(input ?? '')
    .replace(/[^0-9A-Za-z]/g, '')
    .toUpperCase()
    .slice(0, 8)
}

export function isValidCode(code: string): boolean {
  return CODE_ALPHABET.test(code)
}

/** 展示用：XXXX-XXXX。分组不是装饰 —— 8 位连写很容易看漏/抄错 */
export function groupCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code
}

export function useShareCode(book: Ref<ShareableBook | null>) {
  const code = ref('')
  const loading = ref(false)
  const rotating = ref(false)
  const error = ref('')
  const copied = ref(false)

  const grouped = computed(() => groupCode(code.value))
  /** 只看不展示：预览按钮用，界面上不出现完整链接 */
  const url = computed(() => (code.value ? `${window.location.origin}/s/${code.value}` : ''))

  const message = (err: unknown, fallback: string) =>
    err instanceof ApiError ? err.message : fallback

  /** 取码（幂等）：book 上已有就直接用，否则让后端创建 */
  async function load() {
    const b = book.value
    if (!b) return
    if (b.shareCode && b.shareCode.length === 8) {
      code.value = b.shareCode
      error.value = ''
      return
    }
    if (loading.value) return
    loading.value = true
    error.value = ''
    try {
      const ensure = b.kind === 'grammar' ? ensureGrammarShare : ensureShareCode
      code.value = (await ensure(b.id)).shareCode
    } catch (err) {
      error.value = message(err, '分享码加载失败，请稍后重试')
    } finally {
      loading.value = false
    }
  }

  /** 换码：旧码立刻失效（组件里先问一句再调用） */
  async function rotate(): Promise<boolean> {
    const b = book.value
    if (!b || rotating.value) return false
    rotating.value = true
    error.value = ''
    try {
      const reset = b.kind === 'grammar' ? resetGrammarShare : resetShareCode
      code.value = (await reset(b.id)).shareCode
      copied.value = false
      return true
    } catch (err) {
      error.value = message(err, '换码失败，请稍后重试')
      return false
    } finally {
      rotating.value = false
    }
  }

  /** 对外是否真的能用 —— 提示的语气和文案都由它决定 */
  const state = computed<{ tone: ShareTone; title: string; note: string }>(() => {
    const b = book.value
    if (!b) return { tone: 'warn', title: '', note: '' }
    if (b.visibility === 'hidden') {
      return { tone: 'warn', title: '已被站主下架', note: '这个码现在不能用，别人输进来只会看到「分享码无效」。' }
    }
    if (b.visibility === 'private') {
      return {
        tone: 'warn',
        title: '现在是私有本子',
        note: '码已经有了，但别人输进来会看到「分享码无效」。想分享请先把可见性改成「链接可见」或「公开」。',
      }
    }
    if (b.visibility === 'unlisted') {
      return {
        tone: 'ok',
        title: '链接可见 · 码现在能用',
        note: '拿到码的人不用登录就能看，但这份本子不会出现在「公共资源」里，也搜不到。',
      }
    }
    if (b.reviewStatus === 'approved') {
      return {
        tone: 'ok',
        title: '已公开 · 码现在能用',
        note: '这个码打开的就是公共资源里那一份；别人也能在「公共资源」里搜到并收藏。',
      }
    }
    if (b.reviewStatus === 'rejected') {
      return {
        tone: 'warn',
        title: '审核未通过',
        note: '改完内容重新提交、过审之后，这个码对别人才生效（你自己输是能看的）。',
      }
    }
    return {
      tone: 'warn',
      title: '还在等站主审核',
      note: '过审之前别人输这个码会看到「分享码无效」；你自己能看。',
    }
  })

  /** 复制的是带连字符的版本 —— 粘到聊天里对方一眼能看出是 4+4 */
  async function copy(): Promise<'ok' | 'manual' | 'fail'> {
    if (!code.value) return 'fail'
    try {
      await navigator.clipboard.writeText(grouped.value)
      copied.value = true
      window.setTimeout(() => (copied.value = false), 2000)
      return 'ok'
    } catch {
      return 'manual'
    }
  }

  return { code, grouped, url, state, copied, loading, rotating, error, load, rotate, copy }
}
