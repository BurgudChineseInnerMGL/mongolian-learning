/**
 * 语法册 ↔ 文件（JSON / Markdown / CSV），全在浏览器里做，不经过后端。
 *
 * 三种格式各自有明确分工，不是"同一份数据换三种壳"：
 *   · **JSON** —— 完整备份。含表格、方向、分类，导出后能原样导回来（无损）。
 *   · **Markdown** —— 给人读和改的。段就是段，`### 例句` 就是例句块，
 *     拿去 Typora / Obsidian 里改完再导回来，改的是同一份内容。
 *   · **CSV** —— 给 Excel 用的。一行一条语法，方便批量编辑、排序、翻译协作。
 *     代价是表格被压成两列（表头 / 表行），回导时能认回来。
 *
 * 分隔符沿用单词本那套：
 *   ‖ 分隔一条记录里的各段（例句的 蒙文‖中文‖来源）
 *   ∶ 分隔键值对（变形的 标签∶形式）
 *   表格里的单元格用 ∷（因为一格可能就是一句带 ‖ 的话）
 */
import type { GrammarEntryInput } from '@/api/grammar'
import type { GrammarBook, GrammarEntry } from '@/types'

export type GrammarFileKind = 'json' | 'markdown' | 'csv'

/** 例句中各段的分隔符 */
const PART_SEP = '‖'
/** 表格单元格分隔符 */
const CELL_SEP = '∷'

const MIME: Record<GrammarFileKind, string> = {
  json: 'application/json;charset=utf-8',
  markdown: 'text/markdown;charset=utf-8',
  csv: 'text/csv;charset=utf-8',
}

const EXT: Record<GrammarFileKind, string> = { json: 'json', markdown: 'md', csv: 'csv' }

/** 传给后端前先瘦身：空数组/空串一律不传，省流量也免得后端存一堆 null */
type EntryOut = {
  category: string
  title: string
  en: string
  summary: string
  body: string[]
  table: { head: string[]; rows: string[][] } | null
  examples: { mn: string; zh: string; note?: string }[]
  tips: string[]
  dir: 'h' | 'v'
}

function slim(e: GrammarEntry): EntryOut {
  return {
    category: e.category || 'other',
    title: e.title,
    en: e.en ?? '',
    summary: e.summary ?? '',
    body: e.body ?? [],
    table: e.table && e.table.head?.length ? e.table : null,
    examples: (e.examples ?? []).map((x) => ({ mn: x.mn, zh: x.zh, note: x.note ?? '' })),
    tips: e.tips ?? [],
    dir: e.dir ?? 'h',
  }
}

/* ══════════════════════════════════════════════════════════
   导出
   ══════════════════════════════════════════════════════════ */

export function buildGrammarJson(book: { name: string; description?: string }, entries: GrammarEntry[]) {
  const payload = {
    format: 'mongolian-grammar/v1',
    name: book.name,
    description: book.description ?? '',
    exportedAt: new Date().toISOString(),
    entries: entries.map(slim),
  }
  return JSON.stringify(payload, null, 2)
}

export function buildGrammarMarkdown(book: { name: string; description?: string }, entries: GrammarEntry[]) {
  const lines: string[] = [`# ${book.name}`]
  if (book.description) lines.push('', `> ${book.description}`)

  for (const raw of entries) {
    const e = slim(raw)
    lines.push('', '---', '', `## ${e.title}`)
    // 元数据写成列表，回导时按 "- 键: 值" 认
    lines.push(`- 分类: ${e.category}`)
    if (e.en) lines.push(`- 英文: ${e.en}`)
    lines.push(`- 方向: ${e.dir === 'v' ? '竖排' : '横排'}`)
    if (e.summary) lines.push(`- 摘要: ${e.summary}`)
    lines.push('')

    for (const p of e.body) lines.push(p, '')

    if (e.table) {
      lines.push('### 表格', '')
      lines.push(`| ${e.table.head.join(' | ')} |`)
      lines.push(`| ${e.table.head.map(() => '---').join(' | ')} |`)
      for (const row of e.table.rows) lines.push(`| ${row.join(' | ')} |`)
      lines.push('')
    }

    if (e.examples.length) {
      lines.push('### 例句', '')
      for (const ex of e.examples) {
        lines.push(`- ${[ex.mn, ex.zh, ex.note].filter((s) => s !== undefined).join(PART_SEP)}`)
      }
      lines.push('')
    }

    if (e.tips.length) {
      lines.push('### 注意', '')
      for (const t of e.tips) lines.push(`- ${t}`)
      lines.push('')
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}

/** CSV 单元格转义：含引号/逗号/换行、或首尾有空白就加引号 */
function cell(value: string): string {
  const s = value ?? ''
  const needQuote = /[",\r\n]/.test(s) || s !== s.trim()
  return needQuote ? `"${s.replace(/"/g, '""')}"` : s
}

export function buildGrammarCsv(entries: GrammarEntry[]) {
  const head = ['分类', '标题', '英文', '摘要', '方向', '正文', '例句', '注意', '表头', '表行']
  const table = [head.join(',')]
  for (const raw of entries) {
    const e = slim(raw)
    const examples = e.examples
      .map((ex) => [ex.mn, ex.zh, ex.note].filter((s) => s !== undefined).join(PART_SEP))
      .join('\n')
    const tableHead = e.table ? e.table.head.join(CELL_SEP) : ''
    const tableRows = e.table ? e.table.rows.map((r) => r.join(CELL_SEP)).join('\n') : ''
    table.push(
      [
        cell(e.category),
        cell(e.title),
        cell(e.en),
        cell(e.summary),
        cell(e.dir === 'v' ? '竖排' : '横排'),
        cell(e.body.join('\n')),
        cell(examples),
        cell(e.tips.join('\n')),
        cell(tableHead),
        cell(tableRows),
      ].join(',')
    )
  }
  // BOM：没有它 Excel 打开 UTF-8 CSV 会把中文显示成乱码
  return `\uFEFF${table.join('\r\n')}\r\n`
}

export function buildGrammarFile(
  kind: GrammarFileKind,
  book: { name: string; description?: string },
  entries: GrammarEntry[]
) {
  if (kind === 'csv') return buildGrammarCsv(entries)
  if (kind === 'markdown') return buildGrammarMarkdown(book, entries)
  return buildGrammarJson(book, entries)
}

/** 文件名：把 Windows/macOS 不允许的字符换掉，别让下载失败 */
export function grammarFileName(bookName: string, kind: GrammarFileKind): string {
  const safe = (bookName || '语法册')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
  return `${safe || '语法册'}.${EXT[kind]}`
}

/** 触发一次浏览器下载 */
export function downloadGrammarFile(fileName: string, kind: GrammarFileKind, text: string): void {
  const blob = new Blob([text], { type: MIME[kind] })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  // 立刻 revoke 有些浏览器会打断下载，压后再释放
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/* ══════════════════════════════════════════════════════════
   导入
   ══════════════════════════════════════════════════════════ */

export interface GrammarFileParse {
  kind: GrammarFileKind
  /** 册名（Markdown 的 # 标题 / JSON 的 name），没有就是空串 */
  name: string
  description: string
  entries: GrammarEntryInput[]
}

/** 猜格式：先看扩展名，猜不出再按内容 —— 用户从别处拿来的文件经常没有后缀 */
export function guessGrammarKind(fileName: string, text: string): GrammarFileKind {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.json')) return 'json'
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown'
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) return 'csv'

  const head = text.trimStart()[0]
  if (head === '{' || head === '[') return 'json'
  if (text.trimStart().startsWith('# ') || /^---\s*$/m.test(text) || /^## /m.test(text)) return 'markdown'
  return 'csv'
}

/** 把任意一种格式读成条目列表；认不出来返回 null */
export function parseGrammarFile(kind: GrammarFileKind, text: string): GrammarFileParse | null {
  if (kind === 'json') return parseJson(text)
  if (kind === 'markdown') return parseMarkdown(text)
  return parseCsv(text)
}

/** 每条都要有标题，空标题的条目后端会直接拒 —— 这里给个兜底名字，
 *  而不是丢掉：用户从 Excel 里复制时经常空着标题列。 */
const fallbackTitle = (i: number) => `未命名条目 ${i + 1}`

function parseJson(text: string): GrammarFileParse | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  const list = Array.isArray(raw) ? raw : (raw as { entries?: unknown[] })?.entries
  if (!Array.isArray(list)) return null

  const book = raw as { name?: string; description?: string }
  return {
    kind: 'json',
    name: typeof book?.name === 'string' ? book.name : '',
    description: typeof book?.description === 'string' ? book.description : '',
    entries: list.map(fromObject).filter((e): e is GrammarEntryInput => e !== null),
  }
}

type ExampleOut = { mn: string; zh: string; note: string }

function parseExample(raw: unknown): ExampleOut | null {
  if (typeof raw === 'string') {
    const parts = raw.split(PART_SEP)
    const mn = (parts[0] ?? '').trim()
    const zh = (parts[1] ?? '').trim()
    if (!mn && !zh) return null
    return { mn, zh, note: (parts[2] ?? '').trim() }
  }
  const o = (raw ?? {}) as Record<string, unknown>
  const mn = String(o.mn ?? '').trim()
  const zh = String(o.zh ?? '').trim()
  if (!mn && !zh) return null
  return { mn, zh, note: String(o.note ?? '').trim() }
}

/** filter(Boolean) 在 TS 里不会收窄类型，得给它一个类型谓词 */
function isExample(x: ExampleOut | null): x is ExampleOut {
  return x !== null
}

/** 单元格里可能是一整段（按换行切开），也可能已经是数组 */
function asLines(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x ?? '').trim()).filter(Boolean)
  if (typeof v === 'string') return v.split(/\n+/).map((s) => s.trim()).filter(Boolean)
  return []
}

function asExamples(v: unknown): ExampleOut[] {
  if (Array.isArray(v)) return v.map(parseExample).filter(isExample)
  return asLines(v).map(parseExample).filter(isExample)
}

/** 从一个"任意来源的对象"里抠出条目：键名中英文都认（JSON 对象 / CSV 行共用） */
function fromObject(raw: unknown): GrammarEntryInput | null {
  const o = (raw ?? {}) as Record<string, unknown>
  const title = String(o.title ?? o['标题'] ?? '').trim()
  if (!title) return null

  const dirRaw = String(o.dir ?? o['方向'] ?? '').trim()
  const rawTable = o.table
  const table =
    rawTable && typeof rawTable === 'object'
      ? {
          head: asLines((rawTable as { head?: unknown }).head),
          rows: ((rawTable as { rows?: unknown[] }).rows ?? []).map(asLines),
        }
      : null

  return {
    category: String(o.category ?? o['分类'] ?? '').trim() || 'other',
    title,
    en: String(o.en ?? o['英文'] ?? '').trim(),
    summary: String(o.summary ?? o['摘要'] ?? '').trim(),
    body: asLines(o.body ?? o['正文']),
    table: table && table.head.length > 0 ? { head: table.head, rows: table.rows } : null,
    examples: asExamples(o.examples ?? o['例句']),
    tips: asLines(o.tips ?? o['注意']),
    dir: dirRaw === 'v' || dirRaw === '竖排' || dirRaw === '竖' ? 'v' : 'h',
  }
}

/* ── Markdown ───────────────────────────────────────────────
   结构：`# 册名` → 若干 `## 标题`，块内 `- 键: 值` 是元数据，
   `### 例句 / ### 注意 / ### 表格` 是子块，其余都是正文段落。 */
function parseMarkdown(text: string): GrammarFileParse | null {
  const lines = text.split(/\r?\n/)
  let name = ''
  const chunks: { title: string; lines: string[] }[] = []

  let current: { title: string; lines: string[] } | null = null
  for (const line of lines) {
    if (/^# (?!#)/.test(line)) {
      name = line.replace(/^# /, '').trim()
      continue
    }
    if (/^## (?!#)/.test(line)) {
      current = { title: line.replace(/^## /, '').trim(), lines: [] }
      chunks.push(current)
      continue
    }
    if (current) current.lines.push(line)
  }

  // 没有 `## ` 分段时（比如只贴了一段正文），整篇当一条，标题用册名顶上
  if (chunks.length === 0) {
    const body = lines.filter((l) => !/^# /.test(l) && l.trim()).join('\n\n')
    if (!body.trim()) return null
    return {
      kind: 'markdown',
      name,
      description: '',
      entries: [{ category: 'other', title: name || fallbackTitle(0), body, dir: 'h' }],
    }
  }

  const entries = chunks.map((c, i) => {
    const meta: Record<string, string> = {}
    const body: string[] = []
    let section = ''
    const examples: { mn: string; zh: string; note: string }[] = []
    const tips: string[] = []
    const tableLines: string[] = []

    for (const raw of c.lines) {
      const line = raw.trimEnd()
      // 分隔线（`---`）：条目之间用它隔开，不能当成"以 - 开头的列表项"，
      // 否则会被收进「注意」里变成一条叫 "--" 的条目。
      if (/^\s*([-*_]\s*){3,}$/.test(line)) continue
      if (/^### /.test(line)) {
        section = line.replace(/^### /, '').trim()
        continue
      }
      // 元数据：只认 "- 键: 值"，且必须出现在正文之前（section 为空时）
      const metaMatch = line.match(/^-\s*([^:：]{1,6})\s*[:：]\s*(.*)$/)
      if (!section && metaMatch) {
        meta[metaMatch[1]?.trim() ?? ''] = metaMatch[2]?.trim() ?? ''
        continue
      }
      if (section.includes('例句')) {
        const ex = line.replace(/^\s*[-*]\s*/, '').trim()
        if (ex) {
          const parsed = parseExample(ex)
          if (parsed) examples.push(parsed)
        }
        continue
      }
      if (section.includes('注意') || section.includes('提示')) {
        const t = line.replace(/^\s*[-*]\s*/, '').trim()
        if (t) tips.push(t)
        continue
      }
      if (section.includes('表格')) {
        if (line.includes('|')) tableLines.push(line)
        continue
      }
      if (line.trim()) body.push(line.trim())
    }

    const dirRaw = meta['方向'] ?? ''
    const csv = { kind: 'markdown' as const, name, description: '', entries: [] as GrammarEntryInput[] }
    void csv

    return {
      category: meta['分类'] || 'other',
      title: c.title || fallbackTitle(i),
      en: meta['英文'] ?? '',
      summary: meta['摘要'] ?? '',
      body,
      table: parseGfmTable(tableLines),
      examples,
      tips,
      dir: dirRaw === '竖排' || dirRaw === '竖' || dirRaw === 'v' ? ('v' as const) : ('h' as const),
    } satisfies GrammarEntryInput
  })

  return { kind: 'markdown', name, description: '', entries }
}

/** GFM 表格：`| a | b |` / `| --- | --- |` / 数据行 */
function parseGfmTable(lines: string[]): { head: string[]; rows: string[][] } | null {
  if (lines.length < 2) return null
  const split = (l: string) =>
    l
      .replace(/^\s*\|/, '')
      .replace(/\|\s*$/, '')
      .split('|')
      .map((c) => c.trim())
  const first = lines[0] ?? ''
  const head = split(first)
  // 第二行是 |---|---| 分隔行，跳过；没有它也不强求
  const rows = lines
    .slice(1)
    .filter((l) => !/^[\s|:-]+$/.test(l))
    .map(split)
  if (head.length === 0) return null
  return { head, rows }
}

/* ── CSV ───────────────────────────────────────────────────
   自己实现的极简解析：只处理引号包裹 + 双引号转义，
   不做类型推断（全部当字符串）。语法册的单元格里有换行，
   这是 split(',') 做不到的部分。 */
function parseCsv(text: string): GrammarFileParse | null {
  const rows = splitCsvRows(text)
  if (rows.length < 2) return null
  const head = (rows[0] ?? []).map((h) => h.trim())
  const idx = (key: string) => head.indexOf(key)

  const iCat = idx('分类')
  const iTitle = idx('标题')
  const iEn = idx('英文')
  const iSummary = idx('摘要')
  const iDir = idx('方向')
  const iBody = idx('正文')
  const iEx = idx('例句')
  const iTips = idx('注意')
  const iThead = idx('表头')
  const iTrows = idx('表行')

  // 没有表头（比如从别处导出的 CSV）：按固定列序认前 8 列
  const col = (i: number, fallback: number) => (i >= 0 ? i : fallback)
  const cCat = col(iCat, 0)
  const cTitle = col(iTitle, 1)
  const cEn = col(iEn, 2)
  const cSummary = col(iSummary, 3)
  const cDir = col(iDir, 4)
  const cBody = col(iBody, 5)
  const cEx = col(iEx, 6)
  const cTips = col(iTips, 7)
  const cThead = iThead
  const cTrows = iTrows

  const entries: GrammarEntryInput[] = []
  rows.slice(1).forEach((row, i) => {
    const title = (row[cTitle] ?? '').trim()
    if (!title) {
      // 标题是必须的，空行直接跳过（Excel 经常会导出尾部空行）
      return
    }
    const dirRaw = (row[cDir] ?? '').trim()
    const examples = (row[cEx] ?? '')
      .split(/\n+/)
      .map((s) => parseExample(s.trim()))
      .filter(isExample)

    const thead = cThead >= 0 ? (row[cThead] ?? '') : ''
    const trows = cTrows >= 0 ? (row[cTrows] ?? '') : ''
    const table =
      thead && thead.split(CELL_SEP).length
        ? {
            head: thead.split(CELL_SEP),
            rows: trows
              .split(/\n+/)
              .map((r) => r.split(CELL_SEP))
              .filter((r) => r.some((c) => c.trim())),
          }
        : null

    entries.push({
      category: (row[cCat] ?? '').trim() || 'other',
      title,
      en: (row[cEn] ?? '').trim(),
      summary: (row[cSummary] ?? '').trim(),
      body: (row[cBody] ?? '').split(/\n+/).map((s) => s.trim()).filter(Boolean),
      table,
      examples,
      tips: (row[cTips] ?? '').split(/\n+/).map((s) => s.trim()).filter(Boolean),
      dir: dirRaw === 'v' || dirRaw === '竖排' || dirRaw === '竖' ? 'v' : 'h',
    })
  })

  if (entries.length === 0) return null
  return { kind: 'csv', name: '', description: '', entries }
}

function splitCsvRows(text: string): string[][] {
  const body = text.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false

  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (quoted) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += ch
      continue
    }
    if (ch === '"') {
      quoted = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else if (ch !== '\r') {
      cell += ch
    }
  }
  row.push(cell)
  rows.push(row)
  // 尾部全空的短行（Excel 导出常见）丢掉
  return rows.filter((r) => !(r.length === 1 && (r[0] ?? '').trim() === ''))
}

/** 把册名/描述单独抽出来：导入 Markdown 时顺便把册名一起带过去 */
export function grammarFileMeta(parsed: GrammarFileParse): Pick<GrammarBook, 'name' | 'description'> | null {
  if (!parsed.name) return null
  return { name: parsed.name, description: parsed.description }
}
