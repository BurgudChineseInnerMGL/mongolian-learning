/**
 * 页面蒙文草稿（P4.29）—— 校对台的"本地未提交稿"。
 *
 * 为什么单独一个模块而不是塞进某个 store：
 *   ① i18n 的 `t()`（模板里被调用几千次）要读它 —— 草稿一改，全站蒙文立刻跟着变，
 *      不用刷新页面；`t()` 在 store 外面，不能去依赖 Pinia store（会循环依赖）。
 *   ② 校对台、首屏粒子字、导出/投稿都要读同一份数据，只能有一个出处。
 * 所以这里用最简单的 reactive 对象 + localStorage，谁都能 import。
 *
 * key 的两种形态：
 *   i18n:<中文原文>   界面小字（保存 → ᠬᠠᠳᠠᠭᠠᠯᠠᠬᠤ）
 *   slot:<位置名>     页面整段大字（home.greeting / home.blessing / home.enter）
 */
import { computed, reactive, ref } from 'vue'

export type CopyKind = 'i18n' | 'slot'

const STORAGE_KEY = 'mw.copy.draft.v1'
/** 单独记一个保存时间：草稿格式保持原样（老版本只读得懂 {key: text}） */
const SAVED_AT_KEY = 'mw.copy.draft.savedAt.v1'
/** 草稿只在本机：换设备就没了 —— 这是"草稿"，不是账号数据，不上传 */
function read(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed ?? {})) {
      if (typeof v === 'string') out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

export const draft = reactive<Record<string, string>>(read())

export const draftCount = computed(() => Object.keys(draft).length)

/** 最近一次真正写进 localStorage 的时间戳；0 = 本机还没有保存过草稿 */
function readSavedAt(): number {
  try {
    const n = Number(localStorage.getItem(SAVED_AT_KEY))
    return Number.isFinite(n) && n > 0 ? n : 0
  } catch {
    return 0
  }
}
export const lastSavedAt = ref<number>(readSavedAt())

/**  debounce 窗口内为 true：让 UI 能显示「保存中…」 */
export const saving = ref(false)

let timer: ReturnType<typeof setTimeout> | undefined
function persist() {
  saving.value = true
  clearTimeout(timer)
  timer = setTimeout(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(draft))
      const now = Date.now()
      localStorage.setItem(SAVED_AT_KEY, String(now))
      lastSavedAt.value = now
    } catch {
      /* 隐私模式/超配额：本次会话仍然生效，只是关掉页面就没了 */
    } finally {
      saving.value = false
    }
  }, 250)
}

export function draftKey(kind: CopyKind, key: string): string {
  return `${kind}:${key}`
}

export function getDraft(kind: CopyKind, key: string): string | undefined {
  return draft[draftKey(kind, key)]
}

/**
 * 写草稿。
 *   text === null → 撤销这一条（回到线上值）
 *   写空串也等于撤销：空蒙文没有意义，前台会退回中文，不如直接算"没改"
 */
export function setDraft(kind: CopyKind, key: string, text: string | null) {
  const k = draftKey(kind, key)
  if (text === null || !text.trim()) delete draft[k]
  else draft[k] = text
  persist()
}

export function clearDraft() {
  for (const k of Object.keys(draft)) delete draft[k]
  persist()
}

/** 单独删掉某个前缀下的草稿（例如"清空本区域"） */
export function clearDraftByKeys(keys: string[]) {
  for (const k of keys) delete draft[k]
  persist()
}

/**
 * 整份替换草稿（导入本地保存的内容时用）。
 * 返回写入条数。空值行会被忽略，和 setDraft 的口径一致。
 */
export function replaceDraft(rows: { kind: CopyKind; key: string; text: string }[]): number {
  const next: Record<string, string> = {}
  for (const r of rows) {
    if (!r || !r.key || typeof r.text !== 'string' || !r.text.trim()) continue
    if (r.kind !== 'i18n' && r.kind !== 'slot') continue
    next[draftKey(r.kind, r.key)] = r.text
  }
  for (const k of Object.keys(draft)) delete draft[k]
  Object.assign(draft, next)
  persist()
  return Object.keys(next).length
}
