/**
 * 语法册（P4.10）—— 和「单词本」同一套模型，字段换成语法条目需要的。
 *
 *   GET    /api/grammar/categories                     分类元数据（前端左栏用）
 *   GET    /api/grammar/books                          我能看到的语法册：内置库 + 我的
 *   POST   /api/grammar/books                          新建语法册
 *   GET    /api/grammar/books/:id?q=&limit=            册详情 + 条目（q 只在本册里查）
 *   PATCH  /api/grammar/books/:id                      改名 / 描述 / 公开设置
 *   DELETE /api/grammar/books/:id                      删除（内置库不可删）
 *   POST   /api/grammar/books/:id/entries              加条目
 *   PATCH  /api/grammar/books/:id/entries/:entryId     改条目
 *   DELETE /api/grammar/books/:id/entries/:entryId     删条目
 *   POST   /api/grammar/books/:id/entries/import       批量导入（一次 ≤ 500 条）
 *   POST   /api/grammar/books/:id/publish              提交公开审核 / 链接可见 / 撤回
 *   POST   /api/grammar/books/:id/share                拿分享码（幂等）
 *   POST   /api/grammar/books/:id/share/reset          换码，旧码立刻失效
 *
 * 权限模型（与单词本唯一的差别）：
 *   `is_system = 1` 的内置语法库 user_id 是 NULL —— 所有人可读，只有站主可写。
 *   普通语法册照旧：只有作者能读写，越权一律 404（不泄露"存在但不属于你"）。
 */
import { randomInt } from 'node:crypto'
import { db, isAdmin, nowIso, toGrammarBook, toGrammarEntry } from '../db.mjs'
import { badRequest, HttpError } from '../http.mjs'
import { GRAMMAR_CATEGORIES } from '../data/grammarSeed.mjs'
import { archiveSubmission } from '../audit.mjs'

/** 配额：语法册比单词本少得多（每册都是长文，50 本足够） */
export const MAX_GRAMMAR_BOOKS = 50
export const MAX_GRAMMAR_ENTRIES = 500

const MAX_BOOK_NAME = 40
const MAX_BOOK_DESC = 200
const MAX_TITLE = 80
const MAX_EN = 60
const MAX_SUMMARY = 300
const MAX_PARAGRAPHS = 30
const MAX_PARAGRAPH_LEN = 2000
const MAX_TABLE_ROWS = 100
const MAX_TABLE_COLS = 10
const MAX_CELL = 200
const MAX_EXAMPLES = 50
const MAX_TIPS = 20
const MAX_TIP_LEN = 500
const MAX_IMPORT = 500

/** 分类固定枚举：内置内容用这 6 类，用户自建条目多一个「其他」 */
export const GRAMMAR_CATEGORY_LIST = [
  ...GRAMMAR_CATEGORIES.map((c) => ({ id: c.id, label: c.label, en: c.en, note: c.note })),
  { id: 'other', label: '其他', en: 'OTHER', note: '不属于以上分类的条目' },
]
const CATEGORY_IDS = new Set(GRAMMAR_CATEGORY_LIST.map((c) => c.id))

const asText = (v) => (typeof v === 'string' ? v : '')

/** LIKE 里 % 和 _ 是通配符，用户输入要转义 */
const likePattern = (q) => `%${q.replace(/[\\%_]/g, '\\$&')}%`

/**
 * 取语法册并做权限判断。
 *   write=false 读：内置库人人可读；普通册只给作者
 *   write=true  写：内置库只给站主；普通册只给作者
 */
function ownBook(user, rawId, { write = false } = {}) {
  const id = Number(rawId)
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'NOT_FOUND', '语法册不存在')
  const row = db.prepare('SELECT * FROM grammar_books WHERE id = ?').get(id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '语法册不存在')

  if (row.is_system === 1) {
    if (write && !isAdmin(user)) {
      throw new HttpError(403, 'FORBIDDEN', '内置语法库只有站主能改；想改就收藏一份自己的副本')
    }
    return row
  }
  if (row.user_id !== user.id) throw new HttpError(404, 'NOT_FOUND', '语法册不存在')
  return row
}

function ownEntry(bookId, rawId) {
  const id = Number(rawId)
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'NOT_FOUND', '语法条目不存在')
  const row = db.prepare('SELECT * FROM grammar_entries WHERE id = ? AND book_id = ?').get(id, bookId)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '语法条目不存在')
  return row
}

/**
 * 条目内容变了 → 已过审的公开册要重新审核（与单词本同一条规则）。
 * 改名/改描述不会走到这里：改标题不代表正文变了。
 */
const markBookChanged = (bookId) =>
  db
    .prepare(
      `UPDATE grammar_books
          SET review_status = CASE WHEN review_status = 'approved' THEN 'pending' ELSE review_status END,
              published_at  = CASE WHEN review_status = 'approved' THEN NULL ELSE published_at END,
              reviewed_at   = CASE WHEN review_status = 'approved' THEN NULL ELSE reviewed_at END
        WHERE id = ? AND is_system = 0`
    )
    .run(bookId)

const touchBook = (bookId) => {
  db.prepare('UPDATE grammar_books SET updated_at = ? WHERE id = ?').run(nowIso(), bookId)
  markBookChanged(bookId)
}

function bookWithCounts(bookId) {
  const row = db
    .prepare(
      `SELECT b.*,
              (SELECT COUNT(*) FROM grammar_entries e WHERE e.book_id = b.id) AS entry_count
         FROM grammar_books b
        WHERE b.id = ?`
    )
    .get(bookId)
  return toGrammarBook(row)
}

/** 公开设置 → 补丁（规则与单词本一致） */
function publishPatch({ visibility }) {
  const patch = {}
  if (visibility !== undefined) {
    const value = String(visibility)
    if (value !== 'private' && value !== 'unlisted' && value !== 'public') {
      throw badRequest('可见性只能是 private / unlisted / public', 'BAD_VISIBILITY')
    }
    patch.visibility = value
    patch.review_status = value === 'public' ? 'pending' : 'none'
    patch.review_note = null
    patch.reviewed_at = null
    patch.reviewed_by = null
    patch.published_at = null
  }
  return patch
}

/** 公开/分享前至少得有一条条目，不然公共列表全是空壳 */
function assertPublishable(bookId) {
  const n = db.prepare('SELECT COUNT(*) AS n FROM grammar_entries WHERE book_id = ?').get(bookId)?.n ?? 0
  if (n === 0) throw badRequest('这本语法册还是空的，先加几条再公开', 'EMPTY_BOOK')
}

const text = (v, max) => asText(v).trim().slice(0, max)

/** 正文段落：数组；也接受一段字符串按空行切开（方便导入和手写） */
function normalizeBody(value, partial, current) {
  if (partial && value === undefined) return current
  if (value === undefined || value === null) return []
  const list = Array.isArray(value) ? value : String(value).split(/\n\s*\n/)
  return list
    .map((p) => text(p, MAX_PARAGRAPH_LEN))
    .filter(Boolean)
    .slice(0, MAX_PARAGRAPHS)
}

/** 表格：{ head: string[], rows: string[][] }；行列都截断，别让一格超长撑爆页面 */
function normalizeTable(value, partial, current) {
  if (partial && value === undefined) return current
  if (!value || typeof value !== 'object') return null
  const head = (Array.isArray(value.head) ? value.head : []).map((h) => text(h, MAX_CELL)).slice(0, MAX_TABLE_COLS)
  if (head.length === 0) return null
  const rows = (Array.isArray(value.rows) ? value.rows : [])
    .slice(0, MAX_TABLE_ROWS)
    .map((row) => (Array.isArray(row) ? row : []).map((cell) => text(cell, MAX_CELL)).slice(0, head.length))
    .filter((row) => row.some((cell) => cell !== ''))
  return { head, rows }
}

function normalizeExamples(value, partial, current) {
  if (partial && value === undefined) return current
  if (!Array.isArray(value)) return []
  return value
    .map((e) => {
      const mn = text(e?.mn, 500)
      const zh = text(e?.zh, 500)
      if (!mn && !zh) return null
      return { mn, zh, note: text(e?.note, 200) }
    })
    .filter(Boolean)
    .slice(0, MAX_EXAMPLES)
}

function normalizeTips(value, partial, current) {
  if (partial && value === undefined) return current
  if (!Array.isArray(value)) return []
  return value.map((t) => text(t, MAX_TIP_LEN)).filter(Boolean).slice(0, MAX_TIPS)
}

/**
 * 归一化条目输入；partial=true 时只处理传进来的字段。
 * 返回的是**数据库列**（body/tbl/examples/tips 已经 JSON.stringify）。
 */
function normalizeEntry(body, partial, current = null) {
  const out = {}
  const cur = current
    ? {
        body: current.body ? JSON.parse(current.body) : [],
        table: current.tbl ? JSON.parse(current.tbl) : null,
        examples: current.examples ? JSON.parse(current.examples) : [],
        tips: current.tips ? JSON.parse(current.tips) : [],
      }
    : { body: [], table: null, examples: [], tips: [] }

  if (!partial || body.category !== undefined) {
    const category = text(body.category, 24) || 'other'
    if (!CATEGORY_IDS.has(category)) {
      throw badRequest(`分类只能是 ${[...CATEGORY_IDS].join(' / ')}`, 'BAD_CATEGORY')
    }
    out.category = category
  }
  if (!partial || body.title !== undefined) {
    const title = text(body.title, MAX_TITLE)
    if (!title) throw badRequest('标题不能为空', 'EMPTY_TITLE')
    out.title = title
  }
  if (!partial || body.en !== undefined) out.en = text(body.en, MAX_EN) || null
  if (!partial || body.summary !== undefined) out.summary = text(body.summary, MAX_SUMMARY) || null
  /* 展示方向（P4.12）：h 横排 / v 竖排。非法值一律按横排，不抛错 ——
     导入外部文件时一个 dir 字段写错不该让整条被丢掉。 */
  if (!partial || body.dir !== undefined) out.dir = body.dir === 'v' ? 'v' : 'h'

  const bodyParagraphs = normalizeBody(body.body, partial, cur.body)
  const table = normalizeTable(body.table, partial, cur.table)
  const examples = normalizeExamples(body.examples, partial, cur.examples)
  const tips = normalizeTips(body.tips, partial, cur.tips)

  if (!partial || body.body !== undefined) out.body = JSON.stringify(bodyParagraphs)
  if (!partial || body.table !== undefined) out.tbl = table ? JSON.stringify(table) : null
  if (!partial || body.examples !== undefined) out.examples = JSON.stringify(examples)
  if (!partial || body.tips !== undefined) out.tips = JSON.stringify(tips)

  return out
}

/* ── 分类元数据 ─────────────────────────────────────────────── */

/** GET /api/grammar/categories */
export function listCategories() {
  return { status: 200, body: { items: GRAMMAR_CATEGORY_LIST } }
}

/* ── 语法册 ─────────────────────────────────────────────────── */

const BOOK_SELECT = `
  SELECT b.*,
         (SELECT COUNT(*) FROM grammar_entries e WHERE e.book_id = b.id) AS entry_count
    FROM grammar_books b`

/** GET /api/grammar/books —— 内置库永远排第一，然后是最近改过的自己的册 */
export function listBooks({ user }) {
  const rows = db
    .prepare(
      `${BOOK_SELECT}
        WHERE b.is_system = 1 OR b.user_id = ?
        ORDER BY b.is_system DESC, b.updated_at DESC`
    )
    .all(user.id)
  return { status: 200, body: { items: rows.map(toGrammarBook) } }
}

/** POST /api/grammar/books */
export function createBook({ user, body }) {
  const name = text(body.name, MAX_BOOK_NAME)
  if (!name) throw badRequest('语法册名字不能为空', 'EMPTY_NAME')

  const count =
    db.prepare('SELECT COUNT(*) AS n FROM grammar_books WHERE user_id = ? AND is_system = 0').get(user.id)?.n ?? 0
  if (count >= MAX_GRAMMAR_BOOKS) {
    throw badRequest(`最多建 ${MAX_GRAMMAR_BOOKS} 个语法册`, 'TOO_MANY_BOOKS')
  }

  const ts = nowIso()
  const info = db
    .prepare(
      `INSERT INTO grammar_books (user_id, name, description, is_system, visibility, review_status, created_at, updated_at)
       VALUES (?, ?, ?, 0, 'private', 'none', ?, ?)`
    )
    .run(user.id, name, text(body.description, MAX_BOOK_DESC) || null, ts, ts)

  const row = db.prepare('SELECT * FROM grammar_books WHERE id = ?').get(Number(info.lastInsertRowid))
  return { status: 201, body: { book: toGrammarBook({ ...row, entry_count: 0 }) } }
}

/** GET /api/grammar/books/:id?q=&limit= */
export function getBook({ user, params, url }) {
  const book = ownBook(user, params.id)
  const q = asText(url.searchParams.get('q')).trim()
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || MAX_GRAMMAR_ENTRIES, 1), MAX_GRAMMAR_ENTRIES)

  let entries
  if (q) {
    const like = likePattern(q)
    entries = db
      .prepare(
        `SELECT * FROM grammar_entries
          WHERE book_id = ?
            AND (title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\'
                 OR body LIKE ? ESCAPE '\\' OR examples LIKE ? ESCAPE '\\')
          ORDER BY sort_order, id LIMIT ?`
      )
      .all(book.id, like, like, like, like, limit)
  } else {
    entries = db
      .prepare('SELECT * FROM grammar_entries WHERE book_id = ? ORDER BY sort_order, id LIMIT ?')
      .all(book.id, limit)
  }

  return {
    status: 200,
    body: { book: bookWithCounts(book.id), entries: entries.map(toGrammarEntry), query: q },
  }
}

/** PATCH /api/grammar/books/:id */
export function updateBook({ user, params, body }) {
  const book = ownBook(user, params.id, { write: true })
  const sets = []
  const args = []

  if (body.name !== undefined) {
    const name = text(body.name, MAX_BOOK_NAME)
    if (!name) throw badRequest('语法册名字不能为空', 'EMPTY_NAME')
    sets.push('name = ?')
    args.push(name)
  }
  if (body.description !== undefined) {
    sets.push('description = ?')
    args.push(text(body.description, MAX_BOOK_DESC) || null)
  }
  if (body.visibility !== undefined) {
    const patch = publishPatch({ visibility: body.visibility })
    if (patch.visibility === 'public' || patch.visibility === 'unlisted') assertPublishable(book.id)
    for (const [key, value] of Object.entries(patch)) {
      sets.push(`${key} = ?`)
      args.push(value)
    }
  }
  if (body.publicTitle !== undefined) {
    sets.push('public_title = ?')
    args.push(text(body.publicTitle, 60) || null)
  }
  if (body.publicDescription !== undefined) {
    sets.push('public_description = ?')
    args.push(text(body.publicDescription, MAX_BOOK_DESC) || null)
  }

  if (sets.length > 0) {
    sets.push('updated_at = ?')
    args.push(nowIso(), book.id)
    db.prepare(`UPDATE grammar_books SET ${sets.join(', ')} WHERE id = ?`).run(...args)
  }
  return { status: 200, body: { book: bookWithCounts(book.id) } }
}

/** POST /api/grammar/books/:id/publish */
export function publishBook({ user, params, body }) {
  const book = ownBook(user, params.id, { write: true })
  if (book.is_system === 1) throw badRequest('内置语法库本来就是公开的', 'SYSTEM_BOOK')

  const visibility = body?.visibility === undefined ? 'public' : body.visibility
  const patch = publishPatch({ visibility })
  if (patch.visibility === 'public' || patch.visibility === 'unlisted') assertPublishable(book.id)

  const keys = Object.keys(patch)
  const args = keys.map((key) => patch[key])
  args.push(nowIso(), book.id)
  db.prepare(`UPDATE grammar_books SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(
    ...args
  )

  /* 投稿存档（P4.28）：与单词本同一套，原文单独留一份 */
  if (patch.visibility === 'public') {
    const fresh = db.prepare('SELECT * FROM grammar_books WHERE id = ?').get(book.id)
    const entries = db
      .prepare(
        `SELECT category, title, en, summary, body, tbl, examples, tips, sort_order
           FROM grammar_entries WHERE book_id = ? ORDER BY sort_order, id`
      )
      .all(book.id)
    archiveSubmission({
      kind: 'grammar',
      refId: book.id,
      user,
      title: fresh?.public_title || fresh?.name || null,
      payload: {
        name: fresh?.name ?? null,
        publicTitle: fresh?.public_title ?? null,
        publicDescription: fresh?.public_description ?? null,
        visibility: fresh?.visibility ?? null,
        entryCount: entries.length,
        entries: entries.map((e) => ({
          category: e.category,
          title: e.title,
          en: e.en ?? '',
          summary: e.summary ?? '',
          body: e.body ?? null,
          tbl: e.tbl ?? null,
          examples: e.examples ?? null,
          tips: e.tips ?? null,
        })),
      },
    })
  }

  return { status: 200, body: { book: bookWithCounts(book.id) } }
}

/** DELETE /api/grammar/books/:id */
export function deleteBook({ user, params }) {
  const book = ownBook(user, params.id, { write: true })
  if (book.is_system === 1) throw badRequest('内置语法库不能删除', 'SYSTEM_BOOK')
  db.prepare('DELETE FROM grammar_books WHERE id = ?').run(book.id)
  return { status: 204 }
}

/* ── 分享码（与单词本同一字符集，生成时避开两张表的已用码）────── */

const SHARE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
const SHARE_CODE_LEN = 8

function uniqueShareCode() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let code = ''
    for (let i = 0; i < SHARE_CODE_LEN; i += 1) code += SHARE_ALPHABET[randomInt(SHARE_ALPHABET.length)]
    const taken =
      db.prepare('SELECT 1 FROM grammar_books WHERE share_code = ?').get(code) ||
      db.prepare('SELECT 1 FROM wordbooks WHERE share_code = ?').get(code)
    if (!taken) return code
  }
  throw new HttpError(500, 'SHARE_CODE_FAILED', '分享码生成失败，请重试')
}

/** POST /api/grammar/books/:id/share */
export function ensureShareCode({ user, params }) {
  const book = ownBook(user, params.id, { write: true })
  if (book.share_code) return { status: 200, body: { shareCode: book.share_code } }
  const code = uniqueShareCode()
  db.prepare('UPDATE grammar_books SET share_code = ? WHERE id = ?').run(code, book.id)
  return { status: 200, body: { shareCode: code } }
}

/** POST /api/grammar/books/:id/share/reset */
export function resetShareCode({ user, params }) {
  const book = ownBook(user, params.id, { write: true })
  const code = uniqueShareCode()
  db.prepare('UPDATE grammar_books SET share_code = ?, updated_at = ? WHERE id = ?').run(code, nowIso(), book.id)
  return { status: 200, body: { shareCode: code } }
}

/* ── 条目 ───────────────────────────────────────────────────── */

/** POST /api/grammar/books/:id/entries */
export function createEntry({ user, params, body }) {
  const book = ownBook(user, params.id, { write: true })
  const count = db.prepare('SELECT COUNT(*) AS n FROM grammar_entries WHERE book_id = ?').get(book.id)?.n ?? 0
  if (count >= MAX_GRAMMAR_ENTRIES) {
    throw badRequest(`一个语法册最多 ${MAX_GRAMMAR_ENTRIES} 条`, 'TOO_MANY_ENTRIES')
  }

  const data = normalizeEntry(body, false)
  const next = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM grammar_entries WHERE book_id = ?').get(book.id)?.n ?? 0
  const ts = nowIso()
  const info = db
    .prepare(
      `INSERT INTO grammar_entries
         (book_id, category, title, en, summary, body, tbl, examples, tips, dir, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      book.id,
      data.category,
      data.title,
      data.en,
      data.summary,
      data.body,
      data.tbl,
      data.examples,
      data.tips,
      data.dir,
      next,
      ts,
      ts
    )

  touchBook(book.id)
  const row = db.prepare('SELECT * FROM grammar_entries WHERE id = ?').get(Number(info.lastInsertRowid))
  return { status: 201, body: { entry: toGrammarEntry(row) } }
}

/** PATCH /api/grammar/books/:id/entries/:entryId */
export function updateEntry({ user, params, body }) {
  const book = ownBook(user, params.id, { write: true })
  const entry = ownEntry(book.id, params.entryId)
  const data = normalizeEntry(body, true, entry)

  const sets = []
  const args = []
  for (const key of ['category', 'title', 'en', 'summary', 'body', 'tbl', 'examples', 'tips', 'dir']) {
    if (data[key] !== undefined) {
      sets.push(`${key} = ?`)
      args.push(data[key])
    }
  }
  if (sets.length > 0) {
    sets.push('updated_at = ?')
    args.push(nowIso(), entry.id)
    db.prepare(`UPDATE grammar_entries SET ${sets.join(', ')} WHERE id = ?`).run(...args)
    touchBook(book.id)
  }

  const row = db.prepare('SELECT * FROM grammar_entries WHERE id = ?').get(entry.id)
  return { status: 200, body: { entry: toGrammarEntry(row) } }
}

/** DELETE /api/grammar/books/:id/entries/:entryId */
export function deleteEntry({ user, params }) {
  const book = ownBook(user, params.id, { write: true })
  const entry = ownEntry(book.id, params.entryId)
  db.prepare('DELETE FROM grammar_entries WHERE id = ?').run(entry.id)
  touchBook(book.id)
  return { status: 204 }
}

/**
 * POST /api/grammar/books/:id/entries/import
 *
 * 前端把 JSON / Markdown 解析成结构化条目再送上来（原始文件不上传）。
 * 按标题去重（同一本里同名条目跳过），返回收了几条、为什么跳。
 */
export function importEntries({ user, params, body }) {
  const book = ownBook(user, params.id, { write: true })
  const list = Array.isArray(body?.entries) ? body.entries : null
  if (!list) throw badRequest('导入内容格式不对：entries 必须是数组', 'INVALID_IMPORT')
  if (list.length === 0) throw badRequest('文件里没有可导入的语法条目', 'EMPTY_IMPORT')
  if (list.length > MAX_IMPORT) throw badRequest(`一次最多导入 ${MAX_IMPORT} 条，请拆成几个文件`, 'IMPORT_TOO_LARGE')

  const skipDuplicates = body?.skipDuplicates !== false
  const current = db.prepare('SELECT COUNT(*) AS n FROM grammar_entries WHERE book_id = ?').get(book.id)?.n ?? 0
  const room = Math.max(0, MAX_GRAMMAR_ENTRIES - current)
  const existing = new Set(
    db.prepare('SELECT title FROM grammar_entries WHERE book_id = ?').all(book.id).map((r) => String(r.title).trim())
  )
  let next = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM grammar_entries WHERE book_id = ?').get(book.id)?.n ?? 0

  const rows = []
  const errors = []
  let duplicates = 0
  let invalid = 0
  let overflow = 0

  list.forEach((raw, index) => {
    const rowNo = index + 1
    let data
    try {
      data = normalizeEntry(raw ?? {}, false)
    } catch (err) {
      invalid += 1
      if (errors.length < 20) errors.push({ row: rowNo, message: err?.message ?? '这一行不合法' })
      return
    }
    if (skipDuplicates && existing.has(data.title)) {
      duplicates += 1
      return
    }
    if (rows.length >= room) {
      overflow += 1
      return
    }
    existing.add(data.title)
    rows.push(data)
  })

  const ts = nowIso()
  const insert = db.prepare(
    `INSERT INTO grammar_entries
       (book_id, category, title, en, summary, body, tbl, examples, tips, dir, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  db.exec('BEGIN')
  try {
    for (const data of rows) {
      insert.run(
        book.id,
        data.category,
        data.title,
        data.en,
        data.summary,
        data.body,
        data.tbl,
        data.examples,
        data.tips,
        data.dir,
        next,
        ts,
        ts
      )
      next += 1
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  if (rows.length > 0) touchBook(book.id)

  return {
    status: 200,
    body: {
      added: rows.length,
      duplicates,
      invalid,
      overflow,
      total: list.length,
      entryCount: current + rows.length,
      errors,
    },
  }
}
