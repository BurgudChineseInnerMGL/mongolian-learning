/**
 * 界面语言（P4.13）：中文 / 英文 / 传统蒙古文。
 *
 * 设计要点（和常见 i18n 库不一样，是有意的）：
 *   1. **中文原文就是 key**。界面上写「保存」，查表拿 en / mn。
 *      这样后台改翻译时看到的是「保存 → Save / ᠬᠠᠳᠠᠭᠠᠯᠠᠬᠤ」，
 *      而不是 t_0123；漏翻时原样显示中文，不会把 key 露在界面上。
 *   2. 文案表全量下发给前端（一条几百字节，整表几十 KB），本地缓存 + 版本指纹，
 *      点开就切、不闪、不逐条请求。
 *   3. 语言偏好存 localStorage（纯显示偏好，不跟账号走 —— 同一台机器上
 *      两个人换着看同一份数据时，语言不该被账号覆盖）。
 *
 * 蒙文竖排不在这里做：这里只给字符串，竖排交给 <T> / <MnText>（见 styles/mongolian.css）。
 */
import { ref } from 'vue'
import { defineStore } from 'pinia'
import { draft } from '@/utils/copyDraft'

export type Locale = 'zh' | 'en' | 'mn'

/** 语言清单。code 是给切换器用的短标签（蒙文缩写用拉丁 MN —— 竖排二字块在
 *  顶栏里会把整条栏撑高，短标签反而是更稳的选择；完整名称在 title 里）。 */
export const LOCALES: { id: Locale; code: string; label: string; title: string; htmlLang: string }[] = [
  { id: 'zh', code: '中', label: '中文', title: '简体中文', htmlLang: 'zh-CN' },
  { id: 'en', code: 'EN', label: 'English', title: 'English', htmlLang: 'en' },
  { id: 'mn', code: 'MN', label: 'ᠮᠣᠩᠭᠣᠯ', title: 'ᠮᠣᠩᠭᠣᠯ ᠬᠡᠯᠡ（传统蒙古文）', htmlLang: 'mn-Mong' },
]

const LOCALE_KEY = 'mw.locale'
const CACHE_KEY = 'mw.i18n.v1'

export interface I18nMessage {
  en: string
  mn: string
}

type Cache = { version: string; messages: Record<string, I18nMessage> }

function isLocale(v: unknown): v is Locale {
  return v === 'zh' || v === 'en' || v === 'mn'
}

function readLocale(): Locale {
  try {
    const raw = localStorage.getItem(LOCALE_KEY)
    if (isLocale(raw)) return raw
  } catch {
    /* 隐私模式读不了，用默认 */
  }
  return 'zh'
}

function readCache(): Cache {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return { version: '', messages: {} }
    const parsed = JSON.parse(raw) as Cache
    if (!parsed || typeof parsed !== 'object' || !parsed.messages) return { version: '', messages: {} }
    return { version: String(parsed.version ?? ''), messages: parsed.messages }
  } catch {
    return { version: '', messages: {} }
  }
}

/** 文案表在 store 外面另存一份：t() 在模板里被调用几千次，
 *  每次都走 ref.value 也还行，但留着这个引用可以少一层解包。 */
const messages = ref<Record<string, I18nMessage>>(readCache().messages)
const locale = ref<Locale>(readLocale())
const version = ref<string>(readCache().version)
const loading = ref(false)
const loadedAt = ref(0)

/** 把语言写进 <html>：CSS 靠 html[data-locale] 做语言相关的排版微调，
 *  屏幕阅读器靠 lang 选发音。 */
function applyDocument(next: Locale) {
  const meta = LOCALES.find((l) => l.id === next)
  document.documentElement.lang = meta?.htmlLang ?? 'zh-CN'
  document.documentElement.dataset.locale = next
}

applyDocument(locale.value)

export const useI18nStore = defineStore('i18n', () => {
  const isZh = () => locale.value === 'zh'
  const isMn = () => locale.value === 'mn'
  const isEn = () => locale.value === 'en'

  /**
   * 取译文。vars 支持 {name} 占位：
   *   t('共 {n} 本', { n: 3 })
   * 没翻 / 空串 → 返回中文原文（不是 key，因为 key 本来就是中文）。
   *
   * 蒙文多一层：**草稿优先**（P4.29）。校对台里改一条，全站立刻按新文案显示，
   * 不用等投稿审核、也不用刷新；草稿只在本机，清掉就回到线上值。
   */
  function t(src: string, vars?: Record<string, string | number>): string {
    const raw = String(src ?? '')
    if (locale.value === 'zh' || !raw) return interpolate(raw, vars)
    if (locale.value === 'mn') {
      const own = draft[`i18n:${raw}`]
      if (own && own.trim()) return interpolate(own, vars)
    }
    const hit = messages.value[raw]
    const value = locale.value === 'en' ? hit?.en : hit?.mn
    return interpolate(value && value.trim() ? value : raw, vars)
  }

  function interpolate(text: string, vars?: Record<string, string | number>): string {
    if (!vars) return text
    return text.replace(/\{(\w+)\}/g, (whole, key: string) =>
      vars[key] === undefined ? whole : String(vars[key])
    )
  }

  /** 这个原文有没有当前语言的译文（后台「未翻译」判断也用同一口径） */
  function has(src: string): boolean {
    if (locale.value === 'zh') return true
    if (locale.value === 'mn' && draft[`i18n:${src}`]?.trim()) return true
    const hit = messages.value[src]
    if (!hit) return false
    return Boolean((locale.value === 'en' ? hit.en : hit.mn)?.trim())
  }

  function setLocale(next: Locale) {
    if (!isLocale(next) || next === locale.value) return
    locale.value = next
    applyDocument(next)
    try {
      localStorage.setItem(LOCALE_KEY, next)
    } catch {
      /* 存不了就算了，本次会话仍然生效 */
    }
  }

  /** 换回中文/英文/蒙文，供 store 外（例如路由）读取 */
  function current(): Locale {
    return locale.value
  }

  /**
   * 拉全量文案。
   *   · force=false：已有缓存且版本没变就不请求（默认，首屏只管加载一次）
   *   · force=true ：后台改完翻译后立刻刷新用
   * 失败静默：拿不到就继续用缓存/中文，界面不该因为文案接口挂了就打不开。
   */
  async function load(force = false): Promise<void> {
    if (loading.value) return
    // 5 分钟内不重复检查版本
    if (!force && loadedAt.value && Date.now() - loadedAt.value < 5 * 60 * 1000) return
    loading.value = true
    try {
      const res = await fetch('/api/i18n', { headers: { Accept: 'application/json' } })
      if (!res.ok) return
      const data = (await res.json()) as { version?: string; messages?: Record<string, I18nMessage> }
      loadedAt.value = Date.now()
      const nextVersion = String(data.version ?? '')
      if (!force && nextVersion && nextVersion === version.value && Object.keys(messages.value).length) {
        return
      }
      messages.value = data.messages ?? {}
      version.value = nextVersion
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ version: version.value, messages: messages.value }))
      } catch {
        /* 缓存写不进去（超配额）也不影响本次会话 */
      }
    } catch {
      /* 网络失败：用缓存 */
    } finally {
      loading.value = false
    }
  }

  return {
    locale,
    version,
    loading,
    messages,
    isZh,
    isMn,
    isEn,
    t,
    has,
    setLocale,
    current,
    load,
  }
})

/** store 外部（不含组件 setup）也能用：语言相关的 DOM 属性在切换时同步 */
export function watchLocaleForDocument() {
  applyDocument(locale.value)
}
