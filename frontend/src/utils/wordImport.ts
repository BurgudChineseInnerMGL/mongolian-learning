/**
 * 本地词库文件（CSV / TSV / 纯文本）→ 词条草稿。
 *
 * 为什么在浏览器里解析：① 用户能先看预览、知道"第几行有问题"；
 * ② 原始文件不用上传（后端只收结构化数据，见 POST /api/wordbooks/:id/entries/import）。
 *
 * 认得的形状：
 *   · 有表头   → 按列名认（词形/单词/蒙文/word…；转写/音标/phonetic…；释义/meaning…；
 *                笔记/note…；标签/标签/tag…）；词形列认不出来就退回第 1 列
 *   · 没有表头 → 按位置认：第 1 列词形、第 2 列转写、第 3 列释义、第 4 列笔记、第 5 列标签
 *   · 只有一列 → 每行一个词，其余字段留空
 *
 * 编码：UTF-8（有没有 BOM 都行）；严格按 UTF-8 读不出来就退回 GBK ——
 * 中文版 Excel「另存为 CSV」默认写的就是 GBK，硬按 UTF-8 读会变成一堆问号。
 */

import type { EntryExample, EntryForm, EntryPhrase } from '@/types'

export interface ColumnMap {
  /** 列下标；-1 = 不用这一列 */
  text: number
  phonetic: number
  meaning: number
  note: number
  tags: number
  /** 下面三个是可选的（导出的文件里就有） */
  forms: number
  examples: number
  phrases: number
}

export interface EntryDraft {
  text: string
  phonetic: string
  meaning: string
  note: string
  tags: string[]
  forms?: EntryForm[]
  examples?: EntryExample[]
  phrases?: EntryPhrase[]
}

export interface ParsedFile {
  delimiter: string
  delimiterLabel: string
  hasHeader: boolean
  /** 自动识别出来的判断（没被用户手动覆盖时 hasHeader === autoHasHeader） */
  autoHasHeader: boolean
  /** 列名（没有表头时是「第 1 列」这种占位名），用来填「列对应」下拉 */
  header: string[]
  mapping: ColumnMap
  /** 数据行（有表头时已去掉表头那一行） */
  rows: string[][]
  warnings: string[]
}

export const FIELD_KEYS = [
  'text',
  'phonetic',
  'meaning',
  'note',
  'tags',
  'forms',
  'examples',
  'phrases',
] as const
export type FieldKey = (typeof FIELD_KEYS)[number]

/** 主要字段（必须有词形）—— 没有表头时按位置认的就这几列 */
export const PRIMARY_FIELDS = ['text', 'phonetic', 'meaning', 'note', 'tags'] as const
/** 可选字段：导出的文件里也会带，导回来不丢 */
export const EXTRA_FIELDS = ['forms', 'examples', 'phrases'] as const

export const FIELD_LABELS: Record<FieldKey, string> = {
  text: '词形',
  phonetic: '转写',
  meaning: '释义',
  note: '笔记',
  tags: '标签',
  forms: '变形',
  examples: '例句',
  phrases: '词组',
}

/** 列名关键词：中文 + 常见英文表头都收 */
const ALIASES: Record<FieldKey, string[]> = {
  text: ['词形', '单词', '蒙文', '蒙古文', '蒙古语', '词条', 'word', 'headword', 'text', 'mongolian', 'mn'],
  phonetic: ['转写', '音标', '拉丁', '读音', '罗马', 'phonetic', 'translit', 'transcription', 'latin', 'roman'],
  meaning: ['释义', '意思', '含义', '翻译', '中文', '汉译', 'meaning', 'definition', 'translation', 'zh', 'cn'],
  note: ['笔记', '备注', '说明', 'note', 'remark', 'memo', 'comment'],
  tags: ['标签', '分类', '标记', 'tag', 'tags', 'label', 'category'],
  forms: ['变形', '词形变化', '变格', 'forms', 'form', 'inflection'],
  examples: ['例句', '句子', 'examples', 'example', 'sentence'],
  phrases: ['词组', '短语', 'phrases', 'phrase'],
}

const DELIMITER_LABELS: Record<string, string> = {
  ',': '逗号',
  '\t': '制表符',
  ';': '分号',
  '|': '竖线',
}

const emptyMap = (): ColumnMap => ({
  text: -1,
  phonetic: -1,
  meaning: -1,
  note: -1,
  tags: -1,
  forms: -1,
  examples: -1,
  phrases: -1,
})

/** 文件字节 → 文本（BOM 去掉；UTF-8 失败退 GBK） */
export function decodeBytes(bytes: Uint8Array): string {
  let view = bytes
  if (view.length >= 3 && view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf) view = view.subarray(3)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(view)
  } catch {
    try {
      return new TextDecoder('gbk').decode(view)
    } catch {
      return new TextDecoder('utf-8').decode(view)
    }
  }
}

export async function readWordFile(file: File): Promise<string> {
  return decodeBytes(new Uint8Array(await file.arrayBuffer()))
}

/** 用文件名当新单词本名字（去掉扩展名，截到 40 字以内） */
export function bookNameFromFile(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '').trim()
  return (base || '导入的单词本').slice(0, 40)
}

/** 猜分隔符：看前几行里哪个符号把行切得最碎（取各行最小值，避免被某一行带偏） */
function detectDelimiter(text: string): string {
  const sample = text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .slice(0, 5)
  let best = ','
  let bestScore = 0
  for (const d of [',', '\t', ';', '|']) {
    const counts = sample.map((line) => line.split(d).length - 1)
    const score = counts.length > 0 ? Math.min(...counts) : 0
    if (score > bestScore) {
      bestScore = score
      best = d
    }
  }
  return best
}

/**
 * 按分隔符切表：支持引号包裹（字段里可以有分隔符和换行）、`""` 转义、CRLF。
 * 引号只在字段开头才算"引用开始" —— 词形里出现的引号不会被当成语法。
 */
function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false

  const pushField = () => {
    row.push(field)
    field = ''
  }
  const pushRow = () => {
    pushField()
    rows.push(row)
    row = []
  }

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? ''
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          quoted = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"' && field === '') {
      quoted = true
      continue
    }
    if (ch === delimiter) {
      pushField()
      continue
    }
    if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1
      pushRow()
      continue
    }
    if (ch === '\n') {
      pushRow()
      continue
    }
    field += ch
  }
  if (field !== '' || row.length > 0) pushRow()

  // 全空白的行不算数据（Excel 导出的 CSV 经常拖一堆空行）
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''))
}

/** 某个单元格是否像表头 */
function matchField(cell: string): FieldKey | null {
  const h = cell.trim().toLowerCase()
  if (!h) return null
  for (const key of FIELD_KEYS) {
    for (const alias of ALIASES[key]) {
      if (h === alias || h.includes(alias) || (h.length >= 2 && alias.includes(h))) return key
    }
  }
  return null
}

/** 第一行是不是表头：只要有一个单元格能对上是哪个字段，就当成表头 */
function guessHeader(cells: string[]): boolean {
  return cells.some((cell) => matchField(cell) !== null)
}

function guessMapping(header: string[], hasHeader: boolean): ColumnMap {
  const map = emptyMap()
  if (hasHeader) {
    const used = new Set<number>()
    for (const key of FIELD_KEYS) {
      const idx = header.findIndex((cell, i) => !used.has(i) && matchField(cell) === key)
      if (idx >= 0) {
        map[key] = idx
        used.add(idx)
      }
    }
    // 表头认不出来也得有"词形"列，否则一条都导不进去
    if (map.text < 0 && header.length > 0) map.text = 0
    return map
  }
  // 没表头就按位置：词形 / 转写 / 释义 / 笔记 / 标签（变形/例句/词组得靠表头认）
  PRIMARY_FIELDS.forEach((key, i) => {
    if (i < header.length) map[key] = i
  })
  return map
}

/** 解析整份文件。forceHeader 用来覆盖"首行是不是表头"的自动判断（界面上那个勾选框）。 */
export function parseWordFile(text: string, forceHeader?: boolean): ParsedFile {
  const clean = text.replace(/^\uFEFF/, '')
  const delimiter = detectDelimiter(clean)
  const table = parseDelimited(clean, delimiter)
  const base = {
    delimiter,
    delimiterLabel: DELIMITER_LABELS[delimiter] ?? delimiter,
  }

  if (table.length === 0) {
    return {
      ...base,
      hasHeader: false,
      autoHasHeader: false,
      header: [],
      mapping: emptyMap(),
      rows: [],
      warnings: ['文件里没有读到任何内容'],
    }
  }

  const first = table[0] ?? []
  const autoHasHeader = guessHeader(first)
  const hasHeader = typeof forceHeader === 'boolean' ? forceHeader : autoHasHeader
  const columnCount = Math.max(...table.map((r) => r.length), 1)
  const rows = hasHeader ? table.slice(1) : table
  const header = hasHeader ? first : Array.from({ length: columnCount }, (_, i) => `第 ${i + 1} 列`)

  const warnings: string[] = []
  if (columnCount === 1) warnings.push('只读到一列 —— 会按"每行一个词"导入，其他字段留空')
  if (rows.length === 0) warnings.push(hasHeader ? '除了表头没有别的行了' : '没有数据行')

  return { ...base, hasHeader, autoHasHeader, header, mapping: guessMapping(header, hasHeader), rows, warnings }
}

const pick = (row: string[], index: number): string =>
  index >= 0 && index < row.length ? (row[index] ?? '').trim() : ''

/** 标签：逗号/顿号/分号/竖线分隔，最多 10 个、每个 20 字（和后端上限一致） */
export function parseTags(cell: string): string[] {
  return cell
    .split(/[,，、;；|]/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 10)
    .map((t) => t.slice(0, 20))
}

/** 单元格里一行一条（导出就是按换行写的；引号里的换行 CSV 解析器已经还原） */
const cellLines = (cell: string): string[] =>
  String(cell ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

/**
 * 变形：一行一条，`标签∶形式`（也认 = / ＝），有第三段就当说明。
 * 分隔符和词条编辑框里那套一致 —— 导出/导入/手填三种来源都能互相读懂。
 */
export function parseFormsCell(cell: string): EntryForm[] {
  return cellLines(cell)
    .map((line): EntryForm | null => {
      const parts = line.replace(/[∶＝]/g, '=').split('=')
      const label = (parts[0] ?? '').trim() || '变形'
      const form = (parts[1] ?? '').trim()
      const note = parts.slice(2).join('=').trim()
      return form ? { label, form, note } : null
    })
    .filter((x): x is EntryForm => x !== null)
    .slice(0, 50)
}

/** 例句：一行一条，`蒙文‖中文‖来源`（来源可省；也认 ｜ 和 |） */
export function parseExamplesCell(cell: string): EntryExample[] {
  return cellLines(cell)
    .map((line): EntryExample | null => {
      const parts = line.replace(/[‖｜]/g, '|').split('|').map((s) => s.trim())
      const mn = parts[0] ?? ''
      const zh = parts[1] ?? ''
      const source = parts.slice(2).join(' ').trim()
      return mn || zh ? { mn, zh, source } : null
    })
    .filter((x): x is EntryExample => x !== null)
    .slice(0, 50)
}

/** 词组：一行一条，`词组∶释义` */
export function parsePhrasesCell(cell: string): EntryPhrase[] {
  return cellLines(cell)
    .map((line): EntryPhrase | null => {
      const parts = line.replace(/[∶＝]/g, '=').split('=')
      const text = (parts[0] ?? '').trim()
      const zh = parts.slice(1).join('=').trim()
      return text ? { text, zh } : null
    })
    .filter((x): x is EntryPhrase => x !== null)
    .slice(0, 50)
}

/** 按列对应关系把行变成词条草稿；没有词形的行直接丢掉并计数 */
export function buildEntries(
  parsed: ParsedFile,
  mapping: ColumnMap
): { entries: EntryDraft[]; emptyRows: number } {
  const entries: EntryDraft[] = []
  let emptyRows = 0
  for (const row of parsed.rows) {
    const text = pick(row, mapping.text)
    if (!text) {
      emptyRows += 1
      continue
    }
    // 变形/例句/词组：有才带上（空数组会把 extras 写成空壳，没必要）
    const forms = parseFormsCell(pick(row, mapping.forms))
    const examples = parseExamplesCell(pick(row, mapping.examples))
    const phrases = parsePhrasesCell(pick(row, mapping.phrases))
    const draft: EntryDraft = {
      text,
      phonetic: pick(row, mapping.phonetic),
      meaning: pick(row, mapping.meaning),
      note: pick(row, mapping.note),
      tags: parseTags(pick(row, mapping.tags)),
    }
    if (forms.length > 0) draft.forms = forms
    if (examples.length > 0) draft.examples = examples
    if (phrases.length > 0) draft.phrases = phrases
    entries.push(draft)
  }
  return { entries, emptyRows }
}
