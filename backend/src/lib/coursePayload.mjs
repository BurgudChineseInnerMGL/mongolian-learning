/**
 * 课程包体检 / 归一化（P4.31）—— 后端唯一出处。
 *
 * 课程在库里是**整份 JSON**（册 → 单元 → 课 → 讲解 / 字母 / 词表），
 * 不是拆表的条目集合，所以这里做的是"把外面送来的任意 JSON 收成一册合法的课"：
 *   · 越界截断（不抛错）—— 导入别人的文件时，超长段落比整册被拒更有用；
 *   · 缺 id 自动补，**已有 id 一律保留**（课 id 是学习进度的键，不能漂）；
 *   · 所有字符串过 normalizeMnSpaces，词界统一 U+202F；
 *   · 结构不对（不是对象、units 不是数组）才报错。
 *
 * ⚠️ 前端 `front/index/src/utils/textbookLocal.ts` 的 normalizeBook() 是同一套规则，
 *    两边结构必须对齐（课程包导出后原样导入，不该出现"本机能存、云端不认"）。
 */
import { normalizeMnDeep, normalizeMnSpaces } from './mnText.mjs'
import { normalizeVideo } from './embed.mjs'

/* ── 配额与上限（接口层也读这些数，别在两处各写一遍）───────────── */

/** 每人最多 25 册（词本/语法册是 50，课程整份更大，减半） */
export const MAX_COURSE_BOOKS = 25
/** 单册 payload 的字节上限（JSON.stringify 之后算） */
export const MAX_PAYLOAD_BYTES = 512 * 1024

const MAX_TITLE = 80
const MAX_TITLE_MN = 200
const MAX_DESC = 400
const MAX_UNIT_TITLE = 80
const MAX_LESSON_TITLE = 120
const MAX_TEXT_MN = 4000
const MAX_UNITS = 40
const MAX_LESSONS = 200
const MAX_NOTES = 30
const MAX_NOTE_PARAS = 40
const MAX_NOTE_LEN = 2000
const MAX_NOTE_CHARS = 20
const MAX_LETTERS = 60
const MAX_LETTER_EX = 10
const MAX_WORDS = 300
const MAX_WORD_TEXT = 60
const MAX_ID = 40

/* 课内的视频与代码（P5）：视频只存"播放器地址"，代码是纯文本。
   上限按"一课里够用"定：8 段视频、12 段代码，单段 8000 字 —— 再多就不是课，是仓库。 */
const MAX_VIDEOS = 8
const MAX_CODES = 12
const MAX_CODE_LEN = 8000
const MAX_CODE_TITLE = 120
const MAX_CODE_LANG = 20

/** 学段枚举：公共资源左栏按它筛。'' = 未标 */
export const COURSE_STAGES = ['小学', '初中', '高中', '成人', '其他']
const STAGE_SET = new Set(COURSE_STAGES)

const MAX_CHAR = 8
const LETTER_GROUPS = new Set(['后元音', '前元音', '中性元音', '辅音'])

/** 深度归一化时要跳过的键（见 mnText.normalizeMnDeep） */
const CODE_SKIP_KEYS = new Set(['code'])

/* ── 小工具 ────────────────────────────────────────────────────── */

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

/** 普通文本：去首尾空白 + 截断。蒙文串顺手归一化词界 */
function txt(value, max) {
  if (value === null || value === undefined) return ''
  const s = normalizeMnSpaces(String(value)).trim()
  return s.length > max ? s.slice(0, max) : s
}

/** 纯数字：非法就退回默认值，再夹到区间里 */
function num(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function strArray(value, maxItems, maxLen) {
  if (!Array.isArray(value)) return []
  return value
    .map((v) => txt(v, maxLen))
    .filter(Boolean)
    .slice(0, maxItems)
}

/** 课 / 单元的 id：保留原样，没有就按位置补；重复的加后缀 */
function makeId(raw, fallback, taken) {
  let id = txt(raw, MAX_ID).replace(/\s+/g, '-')
  if (!id) id = fallback
  if (taken.has(id)) {
    let i = 2
    while (taken.has(`${id}-${i}`)) i += 1
    id = `${id}-${i}`
  }
  taken.add(id)
  return id
}

/* ── 各层级归一化 ──────────────────────────────────────────────── */

function normalizeWord(raw) {
  if (!isObj(raw)) return null
  const text = txt(raw.text, MAX_WORD_TEXT)
  if (!text) return null
  return {
    text,
    phonetic: txt(raw.phonetic, 80),
    meaning: txt(raw.meaning, 120),
    pos: txt(raw.pos, 20),
    examples: txt(raw.examples, 200),
  }
}

function normalizeLetterExample(raw) {
  if (!isObj(raw)) return null
  const text = txt(raw.text, 60)
  if (!text) return null
  return {
    text,
    meaning: txt(raw.meaning, 80),
    phonetic: txt(raw.phonetic, 60),
    pos: txt(raw.pos, 20),
  }
}

function normalizeLetter(raw) {
  if (!isObj(raw)) return null
  const char = txt(raw.char, MAX_CHAR).trim()
  if (!char) return null
  const group = LETTER_GROUPS.has(raw.group) ? raw.group : undefined
  const out = {
    char,
    name: txt(raw.name, 20),
    reading: txt(raw.reading, 40),
  }
  if (group) out.group = group
  const examples = Array.isArray(raw.examples)
    ? raw.examples.map(normalizeLetterExample).filter(Boolean).slice(0, MAX_LETTER_EX)
    : []
  if (examples.length) out.examples = examples
  const note = txt(raw.note, 200)
  if (note) out.note = note
  return out
}

function normalizeNote(raw) {
  if (!isObj(raw)) return null
  const title = txt(raw.title, MAX_LESSON_TITLE)
  // body 也接受一整段字符串（按空行切开），导入手写文本时省事
  const paragraphs = Array.isArray(raw.body)
    ? raw.body
    : typeof raw.body === 'string'
      ? String(raw.body).split(/\n\s*\n/)
      : []
  const body = strArray(paragraphs, MAX_NOTE_PARAS, MAX_NOTE_LEN)
  const chars = Array.isArray(raw.chars) ? raw.chars.map((c) => txt(c, 8)).filter(Boolean).slice(0, MAX_NOTE_CHARS) : []
  if (!title && body.length === 0 && chars.length === 0) return null
  const out = { title, body }
  if (chars.length) out.chars = chars
  return out
}

/**
 * 代码块：**原样保留**。
 *
 * 不 trim 内部、不做蒙文空格归一化 —— 代码里的空格/制表符是语法的一部分，
 * 把 U+0020 换成 U+202F 之后肉眼看不出差别，复制出去却跑不起来。
 * 只做三件安全的事：统一换行符、去掉首尾空行、限长。
 */
function normalizeCode(raw) {
  if (!isObj(raw)) return null
  const code = String(raw.code ?? raw.text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/^\n+/, '')
    .replace(/\s+$/, '')
  if (!code) return null
  const out = {
    code: code.length > MAX_CODE_LEN ? code.slice(0, MAX_CODE_LEN) : code,
    lang: txt(raw.lang, MAX_CODE_LANG).replace(/[^A-Za-z0-9+#._-]/g, ''),
  }
  const title = txt(raw.title, MAX_CODE_TITLE)
  if (title) out.title = title
  return out
}

function normalizeLesson(raw, index, taken) {
  const src = isObj(raw) ? raw : {}
  const words = Array.isArray(src.words) ? src.words.map(normalizeWord).filter(Boolean).slice(0, MAX_WORDS) : []
  const notes = Array.isArray(src.notes) ? src.notes.map(normalizeNote).filter(Boolean).slice(0, MAX_NOTES) : []
  const letters = Array.isArray(src.letters)
    ? src.letters.map(normalizeLetter).filter(Boolean).slice(0, MAX_LETTERS)
    : []
  /* 视频：地址过不了白名单就整条丢掉（不是留着等前端过滤）。
     丢掉不算错误 —— 导入别人的课程包时，多一条 B 站之外的链接不该让整册被拒。 */
  const videos = Array.isArray(src.videos)
    ? src.videos.map((v) => normalizeVideo(v)).filter(Boolean).slice(0, MAX_VIDEOS)
    : []
  const codes = Array.isArray(src.codes) ? src.codes.map(normalizeCode).filter(Boolean).slice(0, MAX_CODES) : []

  const out = {
    id: makeId(src.id, `l${index + 1}`, taken),
    no: num(src.no, 0, 9999, index + 1),
    title: txt(src.title, MAX_LESSON_TITLE) || `第 ${index + 1} 课`,
    titleMn: txt(src.titleMn, MAX_TITLE_MN),
    textMn: txt(src.textMn, MAX_TEXT_MN),
  }
  if (notes.length) out.notes = notes
  if (letters.length) out.letters = letters
  if (videos.length) out.videos = videos
  if (codes.length) out.codes = codes
  out.words = words
  return out
}

function normalizeUnit(raw, index, takenUnits, counters) {
  const src = isObj(raw) ? raw : {}
  const lessons = []
  if (Array.isArray(src.lessons)) {
    for (const l of src.lessons) {
      if (counters.lessons >= MAX_LESSONS) break
      const lesson = normalizeLesson(l, lessons.length, counters.lessonIds)
      lessons.push(lesson)
      counters.lessons += 1
      counters.words += lesson.words.length
      counters.letters += lesson.letters?.length ?? 0
    }
  }
  return {
    id: makeId(src.id, `u${index + 1}`, takenUnits),
    title: txt(src.title, MAX_UNIT_TITLE) || `第 ${index + 1} 单元`,
    titleMn: txt(src.titleMn, MAX_TITLE_MN),
    lessons,
  }
}

/**
 * 整册归一化。
 * 返回 { book, stats, dropped } —— dropped 记被丢掉的非法词/字母数量，方便前端提示。
 */
export function normalizeCourse(input) {
  if (!isObj(input)) {
    const err = new Error('课程包必须是一个 JSON 对象')
    err.status = 400
    err.code = 'BAD_PAYLOAD'
    throw err
  }

  const title = txt(input.title, MAX_TITLE)
  if (!title) {
    const err = new Error('课程标题不能为空')
    err.status = 400
    err.code = 'EMPTY_TITLE'
    throw err
  }

  const stageRaw = txt(input.stage, 10)
  const stage = STAGE_SET.has(stageRaw) ? stageRaw : ''

  const units = []
  const takenUnits = new Set()
  const counters = { lessons: 0, words: 0, letters: 0, lessonIds: new Set() }
  if (Array.isArray(input.units)) {
    for (const u of input.units) {
      if (units.length >= MAX_UNITS) break
      units.push(normalizeUnit(u, units.length, takenUnits, counters))
    }
  }

  const book = {
    title,
    titleMn: txt(input.titleMn, MAX_TITLE_MN),
    description: txt(input.description, MAX_DESC),
    stage,
    volumeNo: input.volumeNo === null || input.volumeNo === undefined ? null : num(input.volumeNo, 1, 99, null),
    units,
  }

  /* 兜底再过一遍深度归一化：上面每个字段都单独处理过，这一步只为了让
     "以后新增字段忘了归一化"也不会漏 —— 幂等，代价只是一次遍历。
     `code` 键整段跳过：代码里的空格不是词界，换成 NNBSP 就复制不出能跑的代码了。 */
  const clean = normalizeMnDeep(book, CODE_SKIP_KEYS)

  return {
    book: clean,
    stats: {
      units: units.length,
      lessons: counters.lessons,
      words: counters.words,
      letters: counters.letters,
    },
  }
}

/** 单册 payload 的序列化 + 体积检查（路由里叫） */
export function stringifyCourse(book) {
  const json = JSON.stringify(book)
  const bytes = Buffer.byteLength(json, 'utf8')
  if (bytes > MAX_PAYLOAD_BYTES) {
    const err = new Error(`课程包太大（${Math.round(bytes / 1024)} KB，上限 ${MAX_PAYLOAD_BYTES / 1024} KB）`)
    err.status = 400
    err.code = 'PAYLOAD_TOO_LARGE'
    throw err
  }
  return json
}

/** 从库里读出来的 payload → 对象（坏数据退回空壳，不让一条脏记录打挂接口） */
export function parseCourse(raw) {
  if (!raw) return null
  try {
    const value = JSON.parse(String(raw))
    return isObj(value) ? value : null
  } catch {
    return null
  }
}

/** 目录摘要（公共列表卡片、审核预览共用）：前 N 课 + 第一课前 M 个词 */
export function courseOutline(payload, { units = 6, words = 5 } = {}) {
  if (!isObj(payload) || !Array.isArray(payload.units)) return { outline: [], previewWords: [] }
  const outline = []
  let firstLesson = null
  for (const u of payload.units) {
    if (!isObj(u) || !Array.isArray(u.lessons)) continue
    for (const l of u.lessons) {
      if (!isObj(l)) continue
      if (!firstLesson) firstLesson = l
      if (outline.length < units) {
        outline.push({
          unit: txt(u.title, MAX_UNIT_TITLE),
          lesson: txt(l.title, MAX_LESSON_TITLE),
          words: Array.isArray(l.words) ? l.words.length : 0,
        })
      }
    }
    if (outline.length >= units) break
  }
  const previewWords = Array.isArray(firstLesson?.words)
    ? firstLesson.words
        .filter(isObj)
        .slice(0, words)
        .map((w) => ({ text: txt(w.text, MAX_WORD_TEXT), meaning: txt(w.meaning, 120), phonetic: txt(w.phonetic, 80) }))
    : []
  return { outline, previewWords }
}
