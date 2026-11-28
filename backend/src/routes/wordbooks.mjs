/**
 * 单词本：新建 / 编辑 / 笔记 / 查询。
 *
 *   GET    /api/wordbooks                     我的单词本列表（带词条数、笔记数）
 *   POST   /api/wordbooks                     新建单词本
 *   GET    /api/wordbooks/:id?q=&limit=       单词本详情 + 词条（q 可只在本书里查）
 *   PATCH  /api/wordbooks/:id                 改名字/描述
 *   DELETE /api/wordbooks/:id                 删除（级联删掉词条）
 *   POST   /api/wordbooks/:id/entries         加词条
 *   PATCH  /api/wordbooks/:id/entries/:entryId  改词条（释义/音标/笔记/标签）
 *   DELETE /api/wordbooks/:id/entries/:entryId  删词条
 *   GET    /api/search/entries?q=&limit=      跨所有单词本查（词形/释义/笔记/标签都能搜到）
 *
 * 所有操作都会先确认这个单词本属于当前用户，避免越权读写别人的数据。
 */
import { randomInt } from 'node:crypto'
import { db, nowIso, parseExtras, toWordbook, toEntry } from '../db.mjs'
import { badRequest, HttpError } from '../http.mjs'
import { archiveSubmission } from '../audit.mjs'

/** 配额：公开词本"收藏"复制时也要守这两条，所以导出给 routes/public.mjs 用 */
export const MAX_BOOKS = 50
export const MAX_ENTRIES = 2000

const MAX_BOOK_NAME = 40
const MAX_BOOK_DESC = 200
const MAX_TEXT = 80
const MAX_PHONETIC = 60
const MAX_MEANING = 300
const MAX_NOTE = 2000
/** 公开页用的标题/说明上限 */
const MAX_PUBLIC_TITLE = 60
const MAX_PUBLIC_DESC = 200

/**
 * 单词本分类（P4）：公共资源左栏的分类筛选就是这几个。
 * 固定枚举而不是自由文本 —— 让筛选栏有限、可排序，也顺带挡掉脏值。
 */
export const BOOK_CATEGORIES = [
  { key: 'basic', label: '基础词汇' },
  { key: 'theme', label: '主题词汇' },
  { key: 'grammar', label: '语法' },
  { key: 'spoken', label: '口语会话' },
  { key: 'reading', label: '阅读文学' },
  { key: 'exam', label: '考试备考' },
  { key: 'other', label: '其他' },
]
const CATEGORY_KEYS = new Set(BOOK_CATEGORIES.map((c) => c.key))

/** '' / undefined → null（未分类）；非法值直接 400，别让它悄悄变成"未分类" */
function normCategory(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return null
  if (!CATEGORY_KEYS.has(raw)) {
    throw badRequest(`分类只能是 ${BOOK_CATEGORIES.map((c) => c.key).join(' / ')}`)
  }
  return raw
}

const asText = (v) => (typeof v === 'string' ? v : '')

/** LIKE 里 % 和 _ 是通配符，用户输入要转义 */
const likePattern = (q) => `%${q.replace(/[\\%_]/g, '\\$&')}%`

/** 取单词本并确认归属；不是自己的就当不存在（404，不泄露"存在但不属于你"） */
function ownBook(userId, rawId) {
  const id = Number(rawId)
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'NOT_FOUND', '单词本不存在')
  const row = db.prepare('SELECT * FROM wordbooks WHERE id = ? AND user_id = ?').get(id, userId)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '单词本不存在')
  return row
}

function ownEntry(bookId, rawId) {
  const id = Number(rawId)
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'NOT_FOUND', '词条不存在')
  const row = db.prepare('SELECT * FROM wordbook_entries WHERE id = ? AND wordbook_id = ?').get(id, bookId)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '词条不存在')
  return row
}

/**
 * 词条内容变了 → 已经过审的公开本子要重新审核（见 公开词库设计.md §5.2）。
 * 故意挂在 touchBook 上：加/改/删词条、批量导入都会走到它，而改名/改描述不会。
 */
const markBookChanged = (bookId) =>
  db
    .prepare(
      `UPDATE wordbooks
          SET review_status = CASE WHEN review_status = 'approved' THEN 'pending' ELSE review_status END,
              published_at  = CASE WHEN review_status = 'approved' THEN NULL ELSE published_at END,
              reviewed_at   = CASE WHEN review_status = 'approved' THEN NULL ELSE reviewed_at END
        WHERE id = ?`
    )
    .run(bookId)

const touchBook = (bookId) => {
  db.prepare('UPDATE wordbooks SET updated_at = ? WHERE id = ?').run(nowIso(), bookId)
  markBookChanged(bookId)
}

/** 取单词本（带词条数/笔记数）：改完返回给前端时用 —— 别让界面上的计数被刷成 0 */
function bookWithCounts(bookId) {
  const row = db
    .prepare(
      `SELECT b.*,
              (SELECT COUNT(*) FROM wordbook_entries e WHERE e.wordbook_id = b.id) AS entry_count,
              (SELECT COUNT(*) FROM wordbook_entries e
                WHERE e.wordbook_id = b.id AND TRIM(COALESCE(e.note, '')) <> '') AS note_count
         FROM wordbooks b
        WHERE b.id = ?`
    )
    .get(bookId)
  return toWordbook(row)
}

/**
 * 公开设置 → 要写进 wordbooks 的补丁。
 *   public   提交审核（pending，等站主裁决）
 *   unlisted 链接可见，立即生效（不进公共列表，不审核）
 *   private  撤回
 * 只传 includeNotes 时不动审核状态（已过审的本子改勾选不必重审）。
 */
function publishPatch({ visibility, includeNotes }) {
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
    // 过审时间等这次通过再写；撤回/改链接可见都不再代表"当前版本已过审"
    patch.published_at = null
  }
  if (includeNotes !== undefined) patch.include_notes = includeNotes ? 1 : 0
  return patch
}

/** 公开/分享前的最低要求：本子里至少有一条带词形的词条（不然公共列表全是空壳） */
function assertPublishable(bookId) {
  const n =
    db
      .prepare("SELECT COUNT(*) AS n FROM wordbook_entries WHERE wordbook_id = ? AND TRIM(COALESCE(text, '')) <> ''")
      .get(bookId)?.n ?? 0
  if (n === 0) throw badRequest('这个单词本还是空的，先加几条词条再公开', 'EMPTY_BOOK')
}

/** 归一化词条输入；partial=true 时只处理传进来的字段。
    currentExtras：改词条时传原值，没传的变形/例句/词组保持不动。 */
function normalizeEntry(body, partial, currentExtras = null) {
  const out = {}

  if (!partial || body.text !== undefined) {
    const text = asText(body.text).trim()
    if (!text) throw badRequest('单词不能为空', 'EMPTY_TEXT')
    if (text.length > MAX_TEXT) throw badRequest(`单词最长 ${MAX_TEXT} 个字符`, 'TEXT_TOO_LONG')
    out.text = text
  }
  const optional = (key, max, code) => {
    if (partial && body[key] === undefined) return
    const value = asText(body[key]).slice(0, max)
    out[key] = value || null
    void code
  }
  optional('phonetic', MAX_PHONETIC)
  optional('meaning', MAX_MEANING)
  optional('note', MAX_NOTE)

  if (!partial || body.tags !== undefined) {
    const raw = Array.isArray(body.tags) ? body.tags : asText(body.tags).split(',')
    const tags = raw
      .map((t) => String(t).trim())
      .filter(Boolean)
      .slice(0, 10)
      .map((t) => t.slice(0, 20))
    out.tags = tags.length ? tags.join(',') : null
  }

  /* 变形 / 例句 / 词组：都是数组，收进来后统一塞进 extras 的 JSON 里 */
  const listOf = (value, build, max) => {
    if (!Array.isArray(value)) return []
    return value
      .map(build)
      .filter((item) => item !== null)
      .slice(0, max)
  }
  const text = (v, max) => asText(v).trim().slice(0, max)

  const extrasChanged = ['forms', 'examples', 'phrases'].some((k) => body[k] !== undefined)
  if (extrasChanged) {
    // 只改传进来的那部分，没传的保留原值
    const current = parseExtras(currentExtras)
    const forms = body.forms !== undefined
      ? listOf(
          body.forms,
          (f) => {
            const form = text(f?.form, 80)
            if (!form) return null
            return { label: text(f?.label, 24) || '变形', form, note: text(f?.note, 200) }
          },
          50
        )
      : current.forms
    const examples = body.examples !== undefined
      ? listOf(
          body.examples,
          (e) => {
            const mn = text(e?.mn, 300)
            const zh = text(e?.zh, 300)
            if (!mn && !zh) return null
            return { mn, zh, source: text(e?.source, 120) }
          },
          50
        )
      : current.examples
    const phrases = body.phrases !== undefined
      ? listOf(
          body.phrases,
          (p) => {
            const phraseText = text(p?.text, 120)
            if (!phraseText) return null
            return { text: phraseText, zh: text(p?.zh, 200) }
          },
          50
        )
      : current.phrases

    out.extras = JSON.stringify({ forms, examples, phrases })
  }
  return out
}

const ENTRY_LIST_SQL = `
  SELECT e.* FROM wordbook_entries e
   WHERE e.wordbook_id = ?
   ORDER BY e.updated_at DESC
   LIMIT ?`

/** GET /api/wordbooks */
export function listBooks({ user }) {
  const rows = db
    .prepare(
      `SELECT b.*,
              (SELECT COUNT(*) FROM wordbook_entries e WHERE e.wordbook_id = b.id) AS entry_count,
              (SELECT COUNT(*) FROM wordbook_entries e
                WHERE e.wordbook_id = b.id AND TRIM(COALESCE(e.note, '')) <> '') AS note_count
         FROM wordbooks b
        WHERE b.user_id = ?
        ORDER BY b.updated_at DESC`
    )
    .all(user.id)
  return { status: 200, body: { items: rows.map(toWordbook) } }
}

/** POST /api/wordbooks */
export function createBook({ user, body }) {
  const name = asText(body.name).trim()
  if (!name) throw badRequest('单词本名字不能为空', 'EMPTY_NAME')
  if (name.length > MAX_BOOK_NAME) throw badRequest(`名字最长 ${MAX_BOOK_NAME} 个字符`, 'NAME_TOO_LONG')

  const count = db.prepare('SELECT COUNT(*) AS n FROM wordbooks WHERE user_id = ?').get(user.id)?.n ?? 0
  if (count >= MAX_BOOKS) throw badRequest(`最多建 ${MAX_BOOKS} 个单词本`, 'TOO_MANY_BOOKS')

  const ts = nowIso()
  const info = db
    .prepare(
      'INSERT INTO wordbooks (user_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    )
    .run(user.id, name, asText(body.description).slice(0, MAX_BOOK_DESC) || null, ts, ts)

  const row = db.prepare('SELECT * FROM wordbooks WHERE id = ?').get(Number(info.lastInsertRowid))
  return { status: 201, body: { book: toWordbook({ ...row, entry_count: 0, note_count: 0 }) } }
}

/** GET /api/wordbooks/:id?q= */
export function getBook({ user, params, url }) {
  const book = ownBook(user.id, params.id)
  const q = asText(url.searchParams.get('q')).trim()
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 500, 1), MAX_ENTRIES)

  let entries
  if (q) {
    const like = likePattern(q)
    entries = db
      .prepare(
        `SELECT e.* FROM wordbook_entries e
          WHERE e.wordbook_id = ?
            AND (e.text LIKE ? ESCAPE '\\' OR e.meaning LIKE ? ESCAPE '\\'
                 OR e.note LIKE ? ESCAPE '\\' OR e.tags LIKE ? ESCAPE '\\')
          ORDER BY e.updated_at DESC LIMIT ?`
      )
      .all(book.id, like, like, like, like, limit)
  } else {
    entries = db.prepare(ENTRY_LIST_SQL).all(book.id, limit)
  }

  const counts = db
    .prepare(
      `SELECT COUNT(*) AS entry_count,
              SUM(CASE WHEN TRIM(COALESCE(note, '')) <> '' THEN 1 ELSE 0 END) AS note_count
         FROM wordbook_entries WHERE wordbook_id = ?`
    )
    .get(book.id)

  return {
    status: 200,
    body: {
      book: toWordbook({ ...book, entry_count: counts?.entry_count ?? 0, note_count: counts?.note_count ?? 0 }),
      entries: entries.map(toEntry),
      query: q,
    },
  }
}

/** PATCH /api/wordbooks/:id */
export function updateBook({ user, params, body }) {
  const book = ownBook(user.id, params.id)
  const sets = []
  const args = []

  if (body.name !== undefined) {
    const name = asText(body.name).trim()
    if (!name) throw badRequest('单词本名字不能为空', 'EMPTY_NAME')
    if (name.length > MAX_BOOK_NAME) throw badRequest(`名字最长 ${MAX_BOOK_NAME} 个字符`, 'NAME_TOO_LONG')
    sets.push('name = ?')
    args.push(name)
  }
  if (body.description !== undefined) {
    sets.push('description = ?')
    args.push(asText(body.description).slice(0, MAX_BOOK_DESC) || null)
  }

  /* ── 公开 / 审核（P1+P2）：可见性与"是否带笔记"也可以从这里改 ── */
  if (body.visibility !== undefined || body.includeNotes !== undefined) {
    const patch = publishPatch({ visibility: body.visibility, includeNotes: body.includeNotes })
    if (patch.visibility === 'public' || patch.visibility === 'unlisted') assertPublishable(book.id)
    for (const [key, value] of Object.entries(patch)) {
      sets.push(`${key} = ?`)
      args.push(value)
    }
  }
  if (body.publicTitle !== undefined) {
    sets.push('public_title = ?')
    args.push(asText(body.publicTitle).trim().slice(0, MAX_PUBLIC_TITLE) || null)
  }
  if (body.publicDescription !== undefined) {
    sets.push('public_description = ?')
    args.push(asText(body.publicDescription).trim().slice(0, MAX_PUBLIC_DESC) || null)
  }
  /* 分类（P4）：不触发重新审核 —— 换个分类不代表内容变了 */
  if (body.category !== undefined) {
    sets.push('category = ?')
    args.push(normCategory(body.category))
  }

  if (sets.length > 0) {
    sets.push('updated_at = ?')
    args.push(nowIso(), book.id)
    db.prepare(`UPDATE wordbooks SET ${sets.join(', ')} WHERE id = ?`).run(...args)
  }

  return { status: 200, body: { book: bookWithCounts(book.id) } }
}

/** POST /api/wordbooks/:id/publish —— 提交公开审核 / 改成链接可见 / 撤回公开 */
export function publishBook({ user, params, body }) {
  const book = ownBook(user.id, params.id)
  const visibility = body?.visibility === undefined ? 'public' : body.visibility
  const patch = publishPatch({ visibility, includeNotes: body?.includeNotes })
  if (patch.visibility === 'public' || patch.visibility === 'unlisted') assertPublishable(book.id)

  const keys = Object.keys(patch)
  const args = keys.map((key) => patch[key])
  args.push(nowIso(), book.id)
  db.prepare(`UPDATE wordbooks SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...args)

  /* 投稿存档（P4.28）：申请公开就走审核，交上去这一刻的原文单独存一份 ——
     作者之后怎么改都不影响存档，核查时看到的才是"当时交的是什么"。 */
  if (patch.visibility === 'public') {
    const fresh = db.prepare('SELECT * FROM wordbooks WHERE id = ?').get(book.id)
    const entries = db
      .prepare('SELECT text, phonetic, meaning, note, tags FROM wordbook_entries WHERE wordbook_id = ? ORDER BY id')
      .all(book.id)
    archiveSubmission({
      kind: 'wordbook',
      refId: book.id,
      user,
      title: fresh?.public_title || fresh?.name || null,
      payload: {
        name: fresh?.name ?? null,
        publicTitle: fresh?.public_title ?? null,
        publicDescription: fresh?.public_description ?? null,
        visibility: fresh?.visibility ?? null,
        includeNotes: fresh?.include_notes === 1,
        entryCount: entries.length,
        entries: entries.map((e) => ({
          text: e.text,
          phonetic: e.phonetic ?? '',
          meaning: e.meaning ?? '',
          note: e.note ?? '',
          tags: e.tags ?? '',
        })),
      },
    })
  }

  return { status: 200, body: { book: bookWithCounts(book.id) } }
}

/** DELETE /api/wordbooks/:id */
export function deleteBook({ user, params }) {
  const book = ownBook(user.id, params.id)
  db.prepare('DELETE FROM wordbooks WHERE id = ?').run(book.id) // 词条靠 ON DELETE CASCADE 一起走
  return { status: 204 }
}

/* ────────── 分享码（P4.5）─────────────────────────────────────────
   对外只给码，不给 /s/{id} 这种自增编号 —— 编号能顺着往上试，码不能。
   8 位 × 31 个字符 ≈ 8.5×10^11 种，配合唯一索引，碰撞概率可以忽略。

   字符集去掉了 0/O/1/I/L：这几个是最常被抄错、听错的，而分享码注定要
   被人念出来、写在纸上、或者手输一遍。 */
const SHARE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
const SHARE_CODE_LEN = 8

/** 生成一个库里没被占用的码（唯一索引兜底，这里只是把碰撞概率压到接近 0） */
function uniqueShareCode() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let code = ''
    for (let i = 0; i < SHARE_CODE_LEN; i += 1) code += SHARE_ALPHABET[randomInt(SHARE_ALPHABET.length)]
    if (!db.prepare('SELECT 1 FROM wordbooks WHERE share_code = ?').get(code)) return code
  }
  throw new HttpError(500, 'SHARE_CODE_FAILED', '分享码生成失败，请重试')
}

/** POST /api/wordbooks/:id/share —— 有码就返回，没有就建一个（幂等） */
export function ensureShareCode({ user, params }) {
  const book = ownBook(user.id, params.id)
  if (book.share_code) return { status: 200, body: { shareCode: book.share_code } }
  const code = uniqueShareCode()
  db.prepare('UPDATE wordbooks SET share_code = ? WHERE id = ?').run(code, book.id)
  return { status: 200, body: { shareCode: code } }
}

/** POST /api/wordbooks/:id/share/reset —— 换新码，旧码立刻失效（泄漏时收回用） */
export function resetShareCode({ user, params }) {
  const book = ownBook(user.id, params.id)
  const code = uniqueShareCode()
  db.prepare('UPDATE wordbooks SET share_code = ?, updated_at = ? WHERE id = ?').run(code, nowIso(), book.id)
  return { status: 200, body: { shareCode: code } }
}

/** POST /api/wordbooks/:id/entries */
export function createEntry({ user, params, body }) {
  const book = ownBook(user.id, params.id)

  const count = db.prepare('SELECT COUNT(*) AS n FROM wordbook_entries WHERE wordbook_id = ?').get(book.id)?.n ?? 0
  if (count >= MAX_ENTRIES) throw badRequest(`一个单词本最多 ${MAX_ENTRIES} 个词条`, 'TOO_MANY_ENTRIES')

  const data = normalizeEntry(body, false)
  const ts = nowIso()
  const info = db
    .prepare(
      `INSERT INTO wordbook_entries (wordbook_id, text, phonetic, meaning, note, tags, extras, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(book.id, data.text, data.phonetic, data.meaning, data.note, data.tags, data.extras ?? null, ts, ts)

  touchBook(book.id)
  const row = db.prepare('SELECT * FROM wordbook_entries WHERE id = ?').get(Number(info.lastInsertRowid))
  return { status: 201, body: { entry: toEntry(row) } }
}

/** 一次最多导入多少条 —— 和单词本上限一致，再多请分文件 */
const MAX_IMPORT = 2000

/** 词形去重用的归一化：忽略首尾/重复空白与大小写（蒙文 U+202F 与普通空格也算同形） */
const normText = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

/**
 * POST /api/wordbooks/:id/entries/import —— 批量导入词条
 *
 * 前端负责把 CSV / TSV / 纯文本解析成结构化数据（文件不上传原始内容）：
 *   body: { entries: [{ text, phonetic?, meaning?, note?, tags?, forms?, examples?, phrases? }],
 *           skipDuplicates?: boolean }
 * 返回每一类各收/跳了多少条，外加前若干条"为什么不收"（带行号，够定位到文件里的哪一行）。
 */
export function importEntries({ user, params, body }) {
  const book = ownBook(user.id, params.id)
  const list = Array.isArray(body?.entries) ? body.entries : null
  if (!list) throw badRequest('导入内容格式不对：entries 必须是数组', 'INVALID_IMPORT')
  if (list.length === 0) throw badRequest('这个文件里没有可导入的词条', 'EMPTY_IMPORT')
  if (list.length > MAX_IMPORT) {
    throw badRequest(`一次最多导入 ${MAX_IMPORT} 条，请拆成几个文件分开导`, 'IMPORT_TOO_LARGE')
  }

  const skipDuplicates = body?.skipDuplicates !== false
  const current =
    db.prepare('SELECT COUNT(*) AS n FROM wordbook_entries WHERE wordbook_id = ?').get(book.id)?.n ?? 0
  const room = Math.max(0, MAX_ENTRIES - current)
  const existing = new Set(
    db
      .prepare('SELECT text FROM wordbook_entries WHERE wordbook_id = ?')
      .all(book.id)
      .map((r) => normText(r.text))
  )

  const rows = []
  const errors = []
  let duplicates = 0
  let invalid = 0
  let overflow = 0

  list.forEach((raw, index) => {
    const row = index + 1
    let data
    try {
      data = normalizeEntry(raw ?? {}, false)
    } catch (err) {
      invalid += 1
      if (errors.length < 20) errors.push({ row, message: err?.message ?? '这一行不合法' })
      return
    }
    const key = normText(data.text)
    if (skipDuplicates && existing.has(key)) {
      duplicates += 1
      return
    }
    if (rows.length >= room) {
      overflow += 1
      return
    }
    // 同一个文件里重复的词形也只收一次（否则一次导入就给自己造出一堆重复）
    existing.add(key)
    rows.push(data)
  })

  const ts = nowIso()
  const insert = db.prepare(
    `INSERT INTO wordbook_entries (wordbook_id, text, phonetic, meaning, note, tags, extras, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  // 2000 条逐条提交太慢（每条一个事务），整批一个事务
  db.exec('BEGIN')
  try {
    for (const data of rows) {
      insert.run(book.id, data.text, data.phonetic, data.meaning, data.note, data.tags, data.extras ?? null, ts, ts)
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

/** PATCH /api/wordbooks/:id/entries/:entryId */
export function updateEntry({ user, params, body }) {
  const book = ownBook(user.id, params.id)
  const entry = ownEntry(book.id, params.entryId)
  const data = normalizeEntry(body, true, entry.extras)

  const sets = []
  const args = []
  for (const key of ['text', 'phonetic', 'meaning', 'note', 'tags', 'extras']) {
    if (data[key] !== undefined) {
      sets.push(`${key} = ?`)
      args.push(data[key])
    }
  }

  if (sets.length > 0) {
    sets.push('updated_at = ?')
    args.push(nowIso(), entry.id)
    db.prepare(`UPDATE wordbook_entries SET ${sets.join(', ')} WHERE id = ?`).run(...args)
    touchBook(book.id)
  }

  const row = db.prepare('SELECT * FROM wordbook_entries WHERE id = ?').get(entry.id)
  return { status: 200, body: { entry: toEntry(row) } }
}

/** DELETE /api/wordbooks/:id/entries/:entryId */export function deleteEntry({ user, params }) {
  const book = ownBook(user.id, params.id)
  const entry = ownEntry(book.id, params.entryId)
  db.prepare('DELETE FROM wordbook_entries WHERE id = ?').run(entry.id)
  touchBook(book.id)
  return { status: 204 }
}

/**
 * 传统蒙文转写的归一化：把同一套转写里的附加符号差异抹平，
 * 这样 mongγol / monggol / mongol 都能互相查到。
 *   γ ġ → g   ö ө → o   ü ү → u   č ç → ch   š → sh   ǰ → j
 * 最后只留字母数字，忽略空格和连字符。
 */
export function normLatin(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[γġ]/g, 'g')
    .replace(/[öө]/g, 'o')
    .replace(/[üү]/g, 'u')
    .replace(/[čç]/g, 'ch')
    .replace(/š/g, 'sh')
    .replace(/ǰ/g, 'j')
    .replace(/[^a-z0-9]/g, '')
    // 折叠重复字母：蒙文转写里 γ 记作单个 g、ᠭ 记作 g 或 gg 都有，
    // 例如 mongγol → monggol，而用户多半打 mongol。两边都折叠就都能命中。
    .replace(/([a-z0-9])\1+/g, '$1')
}

/** GET /api/search/entries?q= —— 跨所有单词本查 */
/** LIKE 的转义 + 包装（模糊匹配用） */
function likeFuzzy(q) {
  return likePattern(q)
}

/** 整词匹配：把查询词当成一个完整的词，前后必须是词边界（蒙文字母/拉丁字母/数字之外）。
 *  CJK 例外：中文/日文没有词间空格，"书" 出现在 "书书籍" 里本就该算命中 ——
 *  对 CJK 查询退化成子串匹配，否则"完全匹配"在中文上等于查不到东西。 */
const WORD_BOUNDARY = '[^\\p{L}\\p{M}\\p{N}\\u1800-\\u18AF]'
const CJK = /[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/
function isWholeWord(hay, token) {
  if (!hay) return false
  const s = String(hay)
  if (CJK.test(token)) return s.toLowerCase().includes(token.toLowerCase())
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|${WORD_BOUNDARY})${escaped}($|${WORD_BOUNDARY})`, 'u').test(s)
}

/** 一段文本是否命中全部查询词（多单词 = 每个词都要出现） */
function textHits(hay, tokens, match) {
  const s = String(hay ?? '')
  if (!s) return false
  if (match === 'exact') return tokens.every((t) => isWholeWord(s, t))
  return tokens.every((t) => s.toLowerCase().includes(t.toLowerCase()))
}

export function searchEntries({ user, url }) {
  const q = asText(url.searchParams.get('q')).trim()
  if (!q) return { status: 200, body: { items: [], query: '' } }
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 200)

  /* 搜索有两个维度：
       范围 scope —— 搜哪儿：词形 / 释义 / 词组 / 例句 / 笔记 / 标签（默认全部）
       匹配 match —— 怎么匹配：fuzzy 子串（默认）/ exact 整词
     多单词（用空格分开）默认按 **同时包含** 处理（AND），不是当成一个整串去找。 */
  const scope = asText(url.searchParams.get('scope')) || 'all'
  const match = asText(url.searchParams.get('match')) === 'exact' ? 'exact' : 'fuzzy'
  const tokens = q.split(/\s+/).filter(Boolean)

  const SCOPE_FIELDS = {
    text: ['e.text', 'e.phonetic'],
    meaning: ['e.meaning'],
    note: ['e.note'],
    tags: ['e.tags'],
    phrase: ['e.extras'], // 词组存在 extras JSON 里，先粗筛再在 JS 里精确判
    example: ['e.extras'],
    all: ['e.text', 'e.meaning', 'e.note', 'e.tags', 'e.phonetic', 'e.extras'],
  }
  const cols = SCOPE_FIELDS[scope] ?? SCOPE_FIELDS.all

  // 每个查询词一组 OR 条件，组与组之间是 AND（多单词 = 都要命中）
  const groups = tokens.map((t) => ({
    cond: cols.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR '),
    params: cols.map(() => likeFuzzy(t)),
  }))

  const rows = db
    .prepare(
      `SELECT e.*, b.name AS book_name
         FROM wordbook_entries e
         JOIN wordbooks b ON b.id = e.wordbook_id
        WHERE b.user_id = ? AND ${groups.map((g) => `(${g.cond})`).join(' AND ')}
        ORDER BY e.updated_at DESC
        LIMIT ?`
    )
    .all(user.id, ...groups.flatMap((g) => g.params), limit)

  /* 词组 / 例句这两档：extras 是 JSON，LIKE 只保证"粗略提到过"，
     真正命中要看对应的数组元素。顺带把 exact（整词）也在这里收口。 */
  let filtered = rows
  if (scope === 'phrase' || scope === 'example') {
    filtered = rows.filter((row) => {
      const extras = parseExtras(row.extras)
      const list =
        scope === 'phrase'
          ? extras.phrases.map((p) => `${p.text ?? ''} ${p.zh ?? ''}`)
          : extras.examples.map((e) => `${e.mn ?? ''} ${e.zh ?? ''} ${e.source ?? ''}`)
      return list.some((text) => textHits(text, tokens, match))
    })
  } else if (match === 'exact') {
    filtered = rows.filter((row) =>
      cols
        .map((c) => c.split('.').pop())
        .some((field) => textHits(row[field], tokens, 'exact'))
    )
  }

  // 转写归一化补一轮：SQL 做不到 γ→g 这种替换，只在"词形/全部"范围下有意义
  const wanted = scope === 'all' || scope === 'text' ? normLatin(q) : ''
  const seen = new Set(filtered.map((r) => r.id))
  const extra = []
  if (wanted) {
    const all = db
      .prepare(
        `SELECT e.*, b.name AS book_name
           FROM wordbook_entries e
           JOIN wordbooks b ON b.id = e.wordbook_id
          WHERE b.user_id = ?`
      )
      .all(user.id)
    for (const row of all) {
      if (seen.has(row.id)) continue
      if (normLatin(row.phonetic).includes(wanted)) {
        extra.push(row)
        seen.add(row.id)
        if (filtered.length + extra.length >= limit) break
      }
    }
  }

  return {
    status: 200,
    body: { items: [...filtered, ...extra].map(toEntry), query: q, scope, match, words: tokens.length },
  }
}
