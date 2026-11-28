/**
 * 拼写判分：什么样的"不一样"该算对 —— 全站唯一出处。
 *
 * 以前是 `input.trim().toLowerCase() === text.trim().toLowerCase()`。
 * 对蒙文来说这条线太硬，实测库里 22 个词条有 11 个带空格（词组），
 * 而数据里的词界是 U+202F（窄不换行空格）、后缀前还常带 ZWJ ——
 * 用户用普通空格打出来，**字形一模一样，却一律判错**。
 *
 * 所以判分分三层，从外往里收：
 *
 *   ① tightKey  只抹零宽字符 / 首尾空白 / 大小写       —— 用来区分"完全一致"
 *   ② answerKey 再把各种空格归一、去掉 FVS/MVS/ZWJ/ZWNJ、
 *               去掉结尾标点                             —— 判分就用它
 *   ③ distance  还没过就看差几个字符，差 1–2 个提示"差一点"，
 *               但仍判错（蒙文差一个字母往往是另一个词，不能替他认对）
 *
 * 为什么连写符要当"看不见的差异"：
 *   U+180B–U+180E、U+200C、U+200D 只影响**字形选择**，不改变字母本身。
 *   用户用不同输入法打同一个词，这些字符的有无、位置都可能不同，
 *   但读出来是一模一样的词 —— 拿它判错是机器在为难人。
 *
 * 反面：不去动 U+1820/1821（ᠠ/ᠡ）、U+1823/1824（ᠣ/ᠤ）这类真正的元音差异，
 *   它们换一个就是另一个词，必须算错。
 */

/** 零宽字符：复制粘贴最常见的"看不见的脏东西" */
const ZERO_WIDTH = /[\u200B\uFEFF\u2060]/g
/** 各种"看起来像空格"的字符：NNBSP（本库的词界）、NBSP、en/em/thin、全角空格 */
const GAP = /[\u202F\u00A0\u2000-\u200A\u3000]/g
/** 词内连接符：FVS1–3、MVS、ZWNJ、ZWJ —— 只影响字形，不影响字母 */
const JOINER = /[\u180B-\u180E\u200C\u200D]/g
/** 结尾标点：蒙文标点（᠀–᠊）与中英标点，打完顺手带上的不该算错 */
const TAIL_PUNCT = /[\u1800-\u180A.,!?;:'"，。！？；：、·]+$/u
/** 西里尔字母（蒙古国现行文字） */
const CYRILLIC = /[\u0400-\u04FF]/

/** NFC + 去零宽 + 去首尾空白：后面所有比较都从这一步开始 */
function tidy(raw: unknown): string {
  return String(raw ?? '')
    .normalize('NFC')
    .replace(ZERO_WIDTH, '')
    .replace(/^[\s\u202F]+/, '')
    .replace(/[\s\u202F]+$/, '')
}

/** 最严格：只忽略零宽字符、首尾空白、大小写 */
export function tightKey(raw: unknown): string {
  return tidy(raw).toLowerCase()
}

/** 判分键：再归一空格、去掉连写符、去掉结尾标点 */
export function answerKey(raw: unknown): string {
  return tidy(raw)
    .replace(GAP, ' ')
    .replace(/\s+/g, ' ')
    .replace(JOINER, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(TAIL_PUNCT, '')
    .trim()
}

/** 编辑距离（按码位算，不按 UTF-16 单元，避免把代理对拆开） */
function editDistance(a: string, b: string): number {
  const s = Array.from(a)
  const t = Array.from(b)
  if (s.length === 0) return t.length
  if (t.length === 0) return s.length
  let prev = new Array<number>(t.length + 1)
  let cur = new Array<number>(t.length + 1)
  for (let j = 0; j <= t.length; j++) prev[j] = j
  for (let i = 1; i <= s.length; i++) {
    cur[0] = i
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost)
    }
    const swap = prev
    prev = cur
    cur = swap
  }
  return prev[t.length]!
}

/** 差几个字符才算"差一点"：长词容 2 个，短词只容 1 个 */
function nearLimit(want: string): number {
  return Array.from(want).length >= 8 ? 2 : 1
}

export type CheckKind =
  /** 一字不差 */
  | 'exact'
  /** 只差空格 / 连写符这类看不见的字符 */
  | 'soft'
  /** 命中了备选写法（目前是笔记里的「西里尔：…」） */
  | 'alternate'
  /** 错 */
  | 'wrong'

export interface CheckResult {
  ok: boolean
  kind: CheckKind
  /** 还差几个字符（kind==='wrong' 才有意义） */
  distance: number
  /** "差一点"：值得提示用户核对，但**判分口径不变**（仍是错） */
  near: boolean
  /** 归一化后的用户答案 */
  got: string
  /** 归一化后的期望答案 */
  want: string
  /** kind==='alternate' 时命中的那个写法 */
  matched: string
}

/**
 * 判一道拼写/填空题。
 *
 * @param input      用户打的字
 * @param expected   这道题要的词（spell = 词形；cloze = 被挖掉的那个词形）
 * @param alternates 也接受的写法（西里尔对照等）。命中时 kind='alternate'
 */
export function checkAnswer(
  input: unknown,
  expected: unknown,
  alternates: string[] = []
): CheckResult {
  const want = answerKey(expected)
  const got = answerKey(input)
  const base: CheckResult = { ok: false, kind: 'wrong', distance: 0, near: false, got, want, matched: '' }
  if (!want) return base
  if (!got) return { ...base, distance: Array.from(want).length }

  if (got === want) {
    return { ...base, ok: true, kind: tightKey(input) === tightKey(expected) ? 'exact' : 'soft' }
  }

  for (const alt of alternates) {
    const key = answerKey(alt)
    if (key && key === got) {
      return { ...base, ok: true, kind: 'alternate', want: key, matched: String(alt).trim() }
    }
  }

  const distance = editDistance(got, want)
  return { ...base, distance, near: distance <= nearLimit(want) }
}

export interface AnswerHint {
  /** 首字（按码位取，不会取到半个代理对） */
  first: string
  /** 字符数（不算空格） */
  chars: number
  /** 几个词 */
  words: number
}

/** 「提示」按钮要显示的内容：首字 + 长度，不暴露整词 */
export function answerHint(raw: unknown): AnswerHint {
  const key = answerKey(raw)
  const chars = Array.from(key.replace(/\s+/g, ''))
  return {
    first: chars[0] ?? '',
    chars: chars.length,
    words: key.split(' ').filter(Boolean).length,
  }
}

/** 这段文字里有没有西里尔字母（用来判断"你写的是另一套文字"） */
export function hasCyrillic(text: unknown): boolean {
  return CYRILLIC.test(String(text ?? ''))
}

/** 从笔记里取「西里尔：xxx」那一段。
 *
 * 词典导入时会把西里尔写法写进笔记（`西里尔：сайн\n来源：…`），
 * 这是现成的第二套写法 —— 学习者常常只会西里尔，允许它当备选答案，
 * 界面上会说明"这次是按西里尔对照算对的"。
 */
export function cyrillicFromNote(note: unknown): string {
  const m = /(?:西里尔|Cyrillic|Кирилл)\s*[:：]\s*([^\n\r]+)/i.exec(String(note ?? ''))
  return m?.[1]?.trim() ?? ''
}
