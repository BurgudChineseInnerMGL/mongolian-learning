/**
 * 公共词本（P3）：列表 / 详情 / 收藏 —— 对应 公开词库设计.md §6.3、§6.4。
 *
 *   GET    /api/public/wordbooks?q=&sort=new|hot&limit=&offset=   公共列表（可匿名）
 *   GET    /api/public/wordbooks/:id?limit=                       详情 + 词条（可匿名；unlisted 凭链接也能看）
 *   POST   /api/public/wordbooks/:id/favorite                     收藏 = 复制成自己的单词本
 *   DELETE /api/public/wordbooks/:id/favorite?deleteOwn=1         取消收藏（默认保留副本）
 *
 *   GET    /api/public/grammar?q=&sort=&author=&mine=1&favorited=1  公共语法册（P4.10）
 *   GET    /api/public/grammar/:id                                  语法册详情 + 条目
 *   POST   /api/public/grammar/:id/favorite                         收藏 = 复制成自己的语法册
 *   DELETE /api/public/grammar/:id/favorite                         取消收藏
 *   GET    /api/public/grammar/facets                               语法册左栏计数
 *
 * 两条铁律：
 *   1. 只返回白名单字段 —— 不整行吐 wordbooks.*（作者私有设置、审核备注都不该出去）；
 *   2. 词条走 toPublicEntry()，**摘掉记忆状态**（reps/lapses/ease/interval_days/due_at/last_reviewed_at）——
 *      那是"作者学到哪了"，跟别人没关系；收藏复制时同样一律重置为默认值。
 */
import { db, isAdmin, nowIso, parseExtras, toGrammarEntry } from '../db.mjs'
import { HttpError, badRequest } from '../http.mjs'
import { BOOK_CATEGORIES, MAX_BOOKS, MAX_ENTRIES } from './wordbooks.mjs'
import { MAX_GRAMMAR_BOOKS, MAX_GRAMMAR_ENTRIES } from './grammar.mjs'
import { COURSE_STAGES, MAX_COURSE_BOOKS, courseOutline, parseCourse, stringifyCourse } from '../lib/coursePayload.mjs'

/** 分类 key → 中文名（列表卡片上直接显示，前端不用再存一份映射） */
const CATEGORY_LABEL = new Map(BOOK_CATEGORIES.map((c) => [c.key, c.label]))
const CATEGORY_KEYS = new Set(CATEGORY_LABEL.keys())

/** 别人能看到这个词本吗（作者本人/站主不受此限） */
function visibleToOthers(row) {
  if (row.visibility === 'hidden') return false
  if (row.visibility === 'unlisted') return true // 链接可见：不审核
  return row.visibility === 'public' && row.review_status === 'approved'
}

/** 单词本的白名单投影（公开页/列表共用） */
function toPublicBook(row, extra = {}) {
  return {
    id: row.id,
    name: row.public_title || row.name,
    description: row.public_description || row.description || '',
    entryCount: row.entry_count ?? 0,
    noteCount: row.include_notes === 0 ? 0 : row.note_count ?? 0,
    includeNotes: row.include_notes !== 0,
    publicTitle: row.public_title ?? '',
    category: row.category ?? '',
    categoryLabel: CATEGORY_LABEL.get(row.category) ?? '',
    publishedAt: row.published_at ?? null,
    favoriteCount: row.favorite_count ?? 0,
    /* 分享码：列表里的卡片要能就地"复制码"。
       能出现在这个投影里的本子本来就已经对人可见（公开过审 / 链接可见），
       码只是它的另一个入口，不构成额外泄露。作者没生成过就是空串。 */
    shareCode: row.share_code ?? '',
    author: {
      id: row.owner_id,
      displayName: row.owner_display_name || row.owner_username,
      avatar: row.owner_avatar ?? null,
    },
    ...extra,
  }
}

/** 词条投影：不带记忆状态；includeNotes=false 时笔记整列不返回内容 */
function toPublicEntry(row, includeNotes) {
  return {
    id: row.id,
    text: row.text,
    phonetic: row.phonetic ?? '',
    meaning: row.meaning ?? '',
    note: includeNotes ? row.note ?? '' : '',
    tags: row.tags ? String(row.tags).split(',').filter(Boolean) : [],
    ...parseExtras(row.extras),
  }
}

const BOOK_SELECT = `
  SELECT b.*,
         u.id AS owner_id, u.username AS owner_username,
         u.display_name AS owner_display_name, u.avatar AS owner_avatar,
         (SELECT COUNT(*) FROM wordbook_entries e WHERE e.wordbook_id = b.id) AS entry_count,
         (SELECT COUNT(*) FROM wordbook_entries e
           WHERE e.wordbook_id = b.id AND TRIM(COALESCE(e.note, '')) <> '') AS note_count
    FROM wordbooks b
    JOIN users u ON u.id = b.user_id`

const bookRow = (id) => db.prepare(`${BOOK_SELECT} WHERE b.id = ?`).get(id)

/** 我的收藏：source_book_id → own_book_id */
function favoriteMap(userId) {
  if (!userId) return new Map()
  const rows = db.prepare('SELECT source_book_id, own_book_id FROM wordbook_favorites WHERE user_id = ?').all(userId)
  return new Map(rows.map((r) => [r.source_book_id, r.own_book_id]))
}

const escapeLike = (q) => q.replace(/[\\%_]/g, '\\$&')

/** GET /api/public/wordbooks?q=&sort=&category=&author=&mine=1&favorited=1&limit=&offset= */
export function listPublicBooks({ user, url }) {
  const q = String(url.searchParams.get('q') ?? '').trim()
  const sort = url.searchParams.get('sort') === 'hot' ? 'hot' : 'new'
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 20, 1), 50)
  const offset = Math.max(Number(url.searchParams.get('offset')) || 0, 0)

  /* 「我的」这两个筛选在未登录时没有意义：直接给空列表，别退化成"全部"骗人 */
  const wantMine = url.searchParams.get('mine') === '1'
  const wantFav = url.searchParams.get('favorited') === '1'
  if ((wantMine || wantFav) && !user) {
    return { status: 200, body: { items: [], total: 0, sort, query: q, hasMore: false } }
  }

  const where = ["b.visibility = 'public'", "b.review_status = 'approved'"]
  const params = []
  if (q) {
    const like = `%${escapeLike(q)}%`
    where.push(
      `(COALESCE(b.public_title, b.name) LIKE ? ESCAPE '\\'
        OR COALESCE(b.public_description, b.description) LIKE ? ESCAPE '\\')`
    )
    params.push(like, like)
  }

  /* 分类：'none' 单独表示"未分类"，其余必须是枚举里的 key */
  const category = String(url.searchParams.get('category') ?? '').trim()
  if (category === 'none') {
    where.push("COALESCE(b.category, '') = ''")
  } else if (category) {
    if (!CATEGORY_KEYS.has(category)) throw badRequest('分类不存在', 'BAD_CATEGORY')
    where.push('b.category = ?')
    params.push(category)
  }

  /* 作者：按用户 id 筛（作者列表由 /facets 给，前端只传 id） */
  const author = Number(url.searchParams.get('author'))
  if (Number.isInteger(author) && author > 0) {
    where.push('b.user_id = ?')
    params.push(author)
  }

  if (wantMine) {
    where.push('b.user_id = ?')
    params.push(user.id)
  }
  if (wantFav) {
    // 只算"副本还在"的收藏（own_book_id 为 NULL 时副本已被删，不该再出现在"我收藏的"里）
    where.push(
      'EXISTS (SELECT 1 FROM wordbook_favorites f WHERE f.source_book_id = b.id AND f.user_id = ? AND f.own_book_id IS NOT NULL)'
    )
    params.push(user.id)
  }

  const order = sort === 'hot' ? 'b.favorite_count DESC, b.published_at DESC' : 'b.published_at DESC'

  const rows = db
    .prepare(`${BOOK_SELECT} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...params, limit, offset)
  const total =
    db.prepare(`SELECT COUNT(*) AS n FROM wordbooks b WHERE ${where.join(' AND ')}`).get(...params)?.n ?? 0

  const favs = favoriteMap(user?.id)
  return {
    status: 200,
    body: {
      items: rows.map((row) =>
        toPublicBook(row, {
          // 只有"副本还在"才算已收藏：用户把副本删掉后（own_book_id 置 NULL）应该能重新收藏
          favorited: Boolean(favs.get(row.id)),
          ownBookId: favs.get(row.id) ?? null,
          mine: Boolean(user) && row.user_id === user.id,
        })
      ),
      total,
      sort,
      query: q,
      hasMore: offset + rows.length < total,
    },
  }
}

/** 公共页正文：可见性判定 + 词条 + 我的收藏状态（按 id 和按分享码两条路共用） */
function readPublicBook(row, { user, url }) {
  const isOwner = Boolean(user) && row.user_id === user.id
  if (!visibleToOthers(row) && !isOwner && !isAdmin(user)) {
    // 不泄露"存在但没公开/没过审"：统一当不存在
    throw new HttpError(404, 'NOT_FOUND', '这个公开词本不存在')
  }

  const includeNotes = row.include_notes !== 0
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 500, 1), MAX_ENTRIES)
  const entries = db
    .prepare('SELECT * FROM wordbook_entries WHERE wordbook_id = ? ORDER BY id LIMIT ?')
    .all(row.id, limit)

  const fav = user
    ? db
        .prepare('SELECT own_book_id FROM wordbook_favorites WHERE user_id = ? AND source_book_id = ?')
        .get(user.id, row.id)
    : null

  return {
    status: 200,
    body: {
      kind: 'wordbook',
      book: toPublicBook(row, {
        favorited: Boolean(fav?.own_book_id),
        ownBookId: fav?.own_book_id ?? null,
        mine: isOwner,
      }),
      entries: entries.map((e) => toPublicEntry(e, includeNotes)),
    },
  }
}

/** GET /api/public/wordbooks/:id?limit= —— unlisted 凭链接也能看；pending/rejected/hidden 只有作者与站主能看 */
export function getPublicBook({ user, params, url }) {
  const id = Number(params.id)
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'NOT_FOUND', '这个公开词本不存在')
  const row = bookRow(id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '这个公开词本不存在')
  return readPublicBook(row, { user, url })
}

/** 分享码只接受 8 位、且只用生成时那套字符集 —— 别的输入根本不用查库 */
const SHARE_CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/

/**
 * GET /api/public/share/:code?limit= —— 凭分享码打开（免登录）。
 *
 * 码只是 id 的替代标识：不暴露自增编号，也挡住了"顺着编号一个个试"。
 * 可见性规则和按 id 完全一致 —— 私有 / 待审 / 被下架的码，别人输进来一律
 * 当成"无效"，不透露这本子是否存在。
 */
export function getSharedBook({ user, params, url }) {
  const code = String(params.code ?? '').trim().toUpperCase()
  if (!SHARE_CODE_RE.test(code)) throw new HttpError(404, 'NOT_FOUND', '分享码无效或已失效')

  /* 一张码表两用：词本先查，没有再看语法册。响应里带 kind，
     前端据此决定渲染词条列表还是语法条目。*/
  const row = db.prepare(`${BOOK_SELECT} WHERE b.share_code = ?`).get(code)
  if (row) return readPublicBook(row, { user, url })

  const gRow = db.prepare(`${GRAMMAR_BOOK_SELECT} WHERE b.share_code = ?`).get(code)
  if (gRow) return readPublicGrammar(gRow, { user, url })

  throw new HttpError(404, 'NOT_FOUND', '分享码无效或已失效')
}

/** 副本重名时加「 2 / 3 …」（同一个用户下） */
function uniqueOwnBookName(userId, wanted) {
  const taken = new Set(
    db.prepare('SELECT name FROM wordbooks WHERE user_id = ?').all(userId).map((r) => String(r.name))
  )
  const base = wanted.slice(0, 40)
  if (!taken.has(base)) return base
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base.slice(0, 36)} ${i}`
    if (!taken.has(candidate)) return candidate
  }
  return `${base.slice(0, 34)} ${Date.now().toString().slice(-4)}`
}

/**
 * POST /api/public/wordbooks/:id/favorite
 * 收藏 = 复制成自己的一个单词本（快照）。记忆状态一律重置 —— 不继承作者的复习进度。
 */
export function favoriteBook({ user, params, body }) {
  const id = Number(params.id)
  const row = bookRow(id)
  if (!row || !visibleToOthers(row)) throw new HttpError(404, 'NOT_FOUND', '这个公开词本不存在')
  if (row.user_id === user.id) throw new HttpError(409, 'CANNOT_FAVORITE_OWN', '这是你自己的单词本')

  const existing = db
    .prepare('SELECT * FROM wordbook_favorites WHERE user_id = ? AND source_book_id = ?')
    .get(user.id, row.id)
  if (existing?.own_book_id) {
    const own = db.prepare('SELECT name FROM wordbooks WHERE id = ?').get(existing.own_book_id)
    throw new HttpError(409, 'ALREADY_FAVORITED', `已经收藏过了（「${own?.name ?? '我的词库'}」）`)
  }

  const bookCount = db.prepare('SELECT COUNT(*) AS n FROM wordbooks WHERE user_id = ?').get(user.id)?.n ?? 0
  if (bookCount >= MAX_BOOKS) {
    throw badRequest(`最多建 ${MAX_BOOKS} 个单词本，先删一本再收藏`, 'TOO_MANY_BOOKS')
  }

  const authorName = row.owner_display_name || row.owner_username || ''
  const wanted = String(body?.name ?? '').trim() || `${row.public_title || row.name}（${authorName}）`
  const copyNotes = body?.copyNotes === undefined ? row.include_notes !== 0 : Boolean(body.copyNotes)
  const ts = nowIso()

  const sourceCount =
    db
      .prepare("SELECT COUNT(*) AS n FROM wordbook_entries WHERE wordbook_id = ? AND TRIM(COALESCE(text, '')) <> ''")
      .get(row.id)?.n ?? 0

  let newBookId = 0
  let added = 0
  db.exec('BEGIN')
  try {
    const name = uniqueOwnBookName(user.id, wanted)
    const info = db
      .prepare('INSERT INTO wordbooks (user_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(user.id, name, row.public_description || row.description || null, ts, ts)
    newBookId = Number(info.lastInsertRowid)

    const copied = db
      .prepare(
        `INSERT INTO wordbook_entries
           (wordbook_id, text, phonetic, meaning, note, tags, extras, created_at, updated_at,
            reps, lapses, ease, interval_days, due_at, last_reviewed_at)
         SELECT ?, text, phonetic, meaning,
                CASE WHEN ? THEN note ELSE NULL END,
                tags, extras, ?, ?,
                0, 0, 2.5, 0, NULL, NULL
           FROM wordbook_entries
          WHERE wordbook_id = ? AND TRIM(COALESCE(text, '')) <> ''
          ORDER BY id
          LIMIT ?`
      )
      .run(newBookId, copyNotes ? 1 : 0, ts, ts, row.id, MAX_ENTRIES)
    added = Number(copied.changes ?? 0)

    // 之前取消过收藏（记录还在、副本被删）时复用那条记录；否则新增
    if (existing) {
      db.prepare(
        'UPDATE wordbook_favorites SET own_book_id = ?, copied_at = ?, synced_at = NULL WHERE user_id = ? AND source_book_id = ?'
      ).run(newBookId, ts, user.id, row.id)
    } else {
      db.prepare(
        'INSERT INTO wordbook_favorites (user_id, source_book_id, own_book_id, copied_at) VALUES (?, ?, ?, ?)'
      ).run(user.id, row.id, newBookId, ts)
      db.prepare('UPDATE wordbooks SET favorite_count = favorite_count + 1 WHERE id = ?').run(row.id)
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  // 事务里改过 favorite_count，响应要用**重新读出来**的那一行（否则前端拿到的还是旧计数）
  const fresh = bookRow(row.id)
  return {
    status: 201,
    body: {
      book: toPublicBook(fresh, { favorited: true, ownBookId: newBookId }),
      ownBook: { id: newBookId, name: db.prepare('SELECT name FROM wordbooks WHERE id = ?').get(newBookId)?.name ?? '' },
      added,
      truncated: Math.max(0, sourceCount - added),
      copiedNotes: copyNotes,
    },
  }
}

/** DELETE /api/public/wordbooks/:id/favorite?deleteOwn=1 —— 默认保留副本，只解除收藏关系 */
export function unfavoriteBook({ user, params, url }) {
  const sourceId = Number(params.id)
  const fav = db
    .prepare('SELECT * FROM wordbook_favorites WHERE user_id = ? AND source_book_id = ?')
    .get(user.id, sourceId)
  if (!fav) throw new HttpError(404, 'NOT_FOUND', '没有收藏过这个公开词本')

  const deleteOwn = url.searchParams.get('deleteOwn') === '1'
  const ownId = fav.own_book_id

  db.exec('BEGIN')
  try {
    db.prepare('DELETE FROM wordbook_favorites WHERE user_id = ? AND source_book_id = ?').run(user.id, sourceId)
    db.prepare('UPDATE wordbooks SET favorite_count = MAX(favorite_count - 1, 0) WHERE id = ?').run(sourceId)
    if (deleteOwn && ownId) {
      db.prepare('DELETE FROM wordbooks WHERE id = ? AND user_id = ?').run(ownId, user.id)
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  return { status: 200, body: { ok: true, deletedOwn: Boolean(deleteOwn && ownId) } }
}

/**
 * GET /api/public/facets —— 公共资源左栏要用的计数（可匿名）。
 *
 * 为什么单独一个接口：分类/作者的数字必须按**全量**算，
 * 不能在分页返回的那 12 条里现场 group by —— 否则第一页只显示 1 个作者。
 *
 * mine / favorited 只在登录时才有值（未登录给 0），前端据此隐藏这两项。
 */
export function publicFacets({ user }) {
  const base = "b.visibility = 'public' AND b.review_status = 'approved'"

  const catRows = db
    .prepare(`SELECT COALESCE(b.category, '') AS category, COUNT(*) AS n FROM wordbooks b WHERE ${base} GROUP BY COALESCE(b.category, '')`)
    .all()
  const catCount = new Map(catRows.map((r) => [r.category, r.n]))

  // 按固定顺序输出（前端左栏顺序稳定），只保留有本子的分类 —— 空分类点了也是空，不如不显示
  const categories = BOOK_CATEGORIES.map((c) => ({
    key: c.key,
    label: c.label,
    count: catCount.get(c.key) ?? 0,
  })).filter((c) => c.count > 0)

  const authors = db
    .prepare(
      `SELECT b.user_id AS id, u.username, u.display_name, u.avatar, COUNT(*) AS count
         FROM wordbooks b
         JOIN users u ON u.id = b.user_id
        WHERE ${base}
        GROUP BY b.user_id, u.username, u.display_name, u.avatar
        ORDER BY count DESC, b.user_id
        LIMIT 50`
    )
    .all()
    .map((r) => ({
      id: r.id,
      displayName: r.display_name || r.username,
      avatar: r.avatar ?? null,
      count: r.count,
    }))

  const total = catRows.reduce((sum, r) => sum + r.n, 0)
  const mine = user
    ? db.prepare(`SELECT COUNT(*) AS n FROM wordbooks b WHERE ${base} AND b.user_id = ?`).get(user.id)?.n ?? 0
    : 0
  const favorited = user
    ? db
        .prepare(
          `SELECT COUNT(*) AS n
             FROM wordbooks b
            WHERE ${base}
              AND EXISTS (SELECT 1 FROM wordbook_favorites f
                           WHERE f.source_book_id = b.id AND f.user_id = ? AND f.own_book_id IS NOT NULL)`
        )
        .get(user.id)?.n ?? 0
    : 0

  return {
    status: 200,
    body: {
      categories,
      authors,
      totals: {
        all: total,
        uncategorized: catCount.get('') ?? 0,
        mine,
        favorited,
      },
      loggedIn: Boolean(user),
    },
  }
}


/* ══════════════════════════════════════════════════════════════════
   公共语法册（P4.10）—— 与公共词本完全同构，只是正文换成语法条目。
   ══════════════════════════════════════════════════════════════════ */

/** 语法册的白名单投影：作者信息 / 条数 / 分享码，不含审核备注等私有字段 */
function toPublicGrammar(row, extra = {}) {
  return {
    id: row.id,
    name: row.public_title || row.name,
    description: row.public_description || row.description || '',
    entryCount: row.entry_count ?? 0,
    isSystem: row.is_system === 1,
    publicTitle: row.public_title ?? '',
    publishedAt: row.published_at ?? null,
    favoriteCount: row.favorite_count ?? 0,
    shareCode: row.share_code ?? '',
    author: {
      id: row.owner_id ?? 0,
      displayName: row.owner_display_name || row.owner_username || '内置语法库',
      avatar: row.owner_avatar ?? null,
    },
    ...extra,
  }
}

const GRAMMAR_BOOK_SELECT = `
  SELECT b.*,
         u.id AS owner_id, u.username AS owner_username,
         u.display_name AS owner_display_name, u.avatar AS owner_avatar,
         (SELECT COUNT(*) FROM grammar_entries e WHERE e.book_id = b.id) AS entry_count
    FROM grammar_books b
    LEFT JOIN users u ON u.id = b.user_id`

const grammarBookRow = (id) => db.prepare(`${GRAMMAR_BOOK_SELECT} WHERE b.id = ?`).get(id)

/** 我的语法册收藏：source_book_id → own_book_id */
function grammarFavoriteMap(userId) {
  if (!userId) return new Map()
  const rows = db
    .prepare('SELECT source_book_id, own_book_id FROM grammar_favorites WHERE user_id = ?')
    .all(userId)
  return new Map(rows.map((r) => [r.source_book_id, r.own_book_id]))
}

/** GET /api/public/grammar?... —— 列表（可匿名） */
export function listPublicGrammar({ user, url }) {
  const q = String(url.searchParams.get('q') ?? '').trim()
  const sort = url.searchParams.get('sort') === 'hot' ? 'hot' : 'new'
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 12, 1), 50)
  const offset = Math.max(Number(url.searchParams.get('offset')) || 0, 0)

  const wantMine = url.searchParams.get('mine') === '1'
  const wantFav = url.searchParams.get('favorited') === '1'
  if ((wantMine || wantFav) && !user) {
    return { status: 200, body: { items: [], total: 0, sort, query: q, hasMore: false } }
  }

  const where = ["b.visibility = 'public'", "b.review_status = 'approved'"]
  const params = []
  if (q) {
    const like = `%${escapeLike(q)}%`
    where.push(
      `(COALESCE(b.public_title, b.name) LIKE ? ESCAPE '\\'
        OR COALESCE(b.public_description, b.description) LIKE ? ESCAPE '\\')`
    )
    params.push(like, like)
  }
  const author = Number(url.searchParams.get('author'))
  if (Number.isInteger(author) && author > 0) {
    where.push('b.user_id = ?')
    params.push(author)
  }
  if (wantMine) {
    where.push('b.user_id = ?')
    params.push(user.id)
  }
  if (wantFav) {
    where.push(
      'EXISTS (SELECT 1 FROM grammar_favorites f WHERE f.source_book_id = b.id AND f.user_id = ? AND f.own_book_id IS NOT NULL)'
    )
    params.push(user.id)
  }

  const order = sort === 'hot' ? 'b.favorite_count DESC, b.published_at DESC' : 'b.published_at DESC'

  const rows = db
    .prepare(`${GRAMMAR_BOOK_SELECT} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...params, limit, offset)
  const total =
    db.prepare(`SELECT COUNT(*) AS n FROM grammar_books b WHERE ${where.join(' AND ')}`).get(...params)?.n ?? 0

  const favs = grammarFavoriteMap(user?.id)
  return {
    status: 200,
    body: {
      items: rows.map((row) =>
        toPublicGrammar(row, {
          favorited: Boolean(favs.get(row.id)),
          ownBookId: favs.get(row.id) ?? null,
          mine: Boolean(user) && row.user_id === user.id,
        })
      ),
      total,
      sort,
      query: q,
      hasMore: offset + rows.length < total,
    },
  }
}

/** 语法册正文：可见性判定 + 条目 + 收藏状态（按 id 和按分享码共用） */
function readPublicGrammar(row, { user, url }) {
  const isOwner = Boolean(user) && row.user_id === user.id
  if (!visibleToOthers(row) && !isOwner && !isAdmin(user)) {
    throw new HttpError(404, 'NOT_FOUND', '这个公开语法册不存在')
  }

  const limit = Math.min(
    Math.max(Number(url.searchParams.get('limit')) || MAX_GRAMMAR_ENTRIES, 1),
    MAX_GRAMMAR_ENTRIES
  )
  const entries = db
    .prepare('SELECT * FROM grammar_entries WHERE book_id = ? ORDER BY sort_order, id LIMIT ?')
    .all(row.id, limit)

  const fav = user
    ? db
        .prepare('SELECT own_book_id FROM grammar_favorites WHERE user_id = ? AND source_book_id = ?')
        .get(user.id, row.id)
    : null

  return {
    status: 200,
    body: {
      kind: 'grammar',
      book: toPublicGrammar(row, {
        favorited: Boolean(fav?.own_book_id),
        ownBookId: fav?.own_book_id ?? null,
        mine: isOwner,
      }),
      entries: entries.map(toGrammarEntry),
    },
  }
}

/** GET /api/public/grammar/:id */
export function getPublicGrammar({ user, params, url }) {
  const id = Number(params.id)
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'NOT_FOUND', '这个公开语法册不存在')
  const row = grammarBookRow(id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '这个公开语法册不存在')
  return readPublicGrammar(row, { user, url })
}

/** 副本重名时加「 2 / 3 …」 */
function uniqueGrammarName(userId, wanted) {
  const taken = new Set(
    db.prepare('SELECT name FROM grammar_books WHERE user_id = ?').all(userId).map((r) => String(r.name))
  )
  const base = wanted.slice(0, MAX_BOOK_NAME_LEN)
  if (!taken.has(base)) return base
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base.slice(0, MAX_BOOK_NAME_LEN - 4)} ${i}`
    if (!taken.has(candidate)) return candidate
  }
  return `${base.slice(0, MAX_BOOK_NAME_LEN - 6)} ${Date.now().toString().slice(-4)}`
}

/** 和 grammar.mjs 的 MAX_BOOK_NAME 保持一致（这里只用于副本命名） */
const MAX_BOOK_NAME_LEN = 40

/**
 * POST /api/public/grammar/:id/favorite
 * 收藏 = 复制成自己的一本语法册（快照），之后作者改/删都不影响你。
 */
export function favoriteGrammar({ user, params, body }) {
  const id = Number(params.id)
  const row = grammarBookRow(id)
  if (!row || !visibleToOthers(row)) throw new HttpError(404, 'NOT_FOUND', '这个公开语法册不存在')
  if (row.user_id === user.id) throw new HttpError(409, 'CANNOT_FAVORITE_OWN', '这是你自己的语法册')

  const existing = db
    .prepare('SELECT * FROM grammar_favorites WHERE user_id = ? AND source_book_id = ?')
    .get(user.id, row.id)
  if (existing?.own_book_id) {
    const own = db.prepare('SELECT name FROM grammar_books WHERE id = ?').get(existing.own_book_id)
    throw new HttpError(409, 'ALREADY_FAVORITED', `已经收藏过了（「${own?.name ?? '我的语法册'}」）`)
  }

  const bookCount =
    db.prepare('SELECT COUNT(*) AS n FROM grammar_books WHERE user_id = ? AND is_system = 0').get(user.id)?.n ?? 0
  if (bookCount >= MAX_GRAMMAR_BOOKS) {
    throw badRequest(`最多建 ${MAX_GRAMMAR_BOOKS} 个语法册，先删一本再收藏`, 'TOO_MANY_BOOKS')
  }

  const authorName = row.owner_display_name || row.owner_username || ''
  const wanted =
    String(body?.name ?? '').trim() ||
    (row.is_system ? `${row.public_title || row.name}（我的副本）` : `${row.public_title || row.name}（${authorName}）`)
  const ts = nowIso()

  const sourceCount = db.prepare('SELECT COUNT(*) AS n FROM grammar_entries WHERE book_id = ?').get(row.id)?.n ?? 0

  let newBookId = 0
  let added = 0
  db.exec('BEGIN')
  try {
    const name = uniqueGrammarName(user.id, wanted)
    const info = db
      .prepare(
        `INSERT INTO grammar_books (user_id, name, description, is_system, visibility, review_status, created_at, updated_at)
         VALUES (?, ?, ?, 0, 'private', 'none', ?, ?)`
      )
      .run(user.id, name, row.public_description || row.description || null, ts, ts)
    newBookId = Number(info.lastInsertRowid)

    const copied = db
      .prepare(
        `INSERT INTO grammar_entries
           (book_id, category, title, en, summary, body, tbl, examples, tips, dir, sort_order, created_at, updated_at)
         SELECT ?, category, title, en, summary, body, tbl, examples, tips, dir, sort_order, ?, ?
           FROM grammar_entries WHERE book_id = ? ORDER BY sort_order, id LIMIT ?`
      )
      .run(newBookId, ts, ts, row.id, MAX_GRAMMAR_ENTRIES)
    added = Number(copied.changes ?? 0)

    if (existing) {
      db.prepare(
        'UPDATE grammar_favorites SET own_book_id = ?, copied_at = ?, synced_at = NULL WHERE user_id = ? AND source_book_id = ?'
      ).run(newBookId, ts, user.id, row.id)
    } else {
      db.prepare(
        'INSERT INTO grammar_favorites (user_id, source_book_id, own_book_id, copied_at) VALUES (?, ?, ?, ?)'
      ).run(user.id, row.id, newBookId, ts)
      db.prepare('UPDATE grammar_books SET favorite_count = favorite_count + 1 WHERE id = ?').run(row.id)
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  const fresh = grammarBookRow(row.id)
  return {
    status: 201,
    body: {
      book: toPublicGrammar(fresh, { favorited: true, ownBookId: newBookId }),
      ownBook: {
        id: newBookId,
        name: db.prepare('SELECT name FROM grammar_books WHERE id = ?').get(newBookId)?.name ?? '',
      },
      added,
      truncated: Math.max(0, sourceCount - added),
    },
  }
}

/** DELETE /api/public/grammar/:id/favorite —— 默认保留副本 */
export function unfavoriteGrammar({ user, params, url }) {
  const sourceId = Number(params.id)
  const fav = db
    .prepare('SELECT * FROM grammar_favorites WHERE user_id = ? AND source_book_id = ?')
    .get(user.id, sourceId)
  if (!fav) throw new HttpError(404, 'NOT_FOUND', '没有收藏过这个公开语法册')

  const deleteOwn = url.searchParams.get('deleteOwn') === '1'
  const ownId = fav.own_book_id

  db.exec('BEGIN')
  try {
    db.prepare('DELETE FROM grammar_favorites WHERE user_id = ? AND source_book_id = ?').run(user.id, sourceId)
    db.prepare('UPDATE grammar_books SET favorite_count = MAX(favorite_count - 1, 0) WHERE id = ?').run(sourceId)
    if (deleteOwn && ownId) {
      db.prepare('DELETE FROM grammar_books WHERE id = ? AND user_id = ?').run(ownId, user.id)
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return { status: 200, body: { ok: true, deletedOwn: Boolean(deleteOwn && ownId) } }
}

/** GET /api/public/grammar/facets —— 语法册左栏计数（作者 / 我的 / 我收藏的） */
export function grammarFacets({ user }) {
  const base = "b.visibility = 'public' AND b.review_status = 'approved'"

  const authors = db
    .prepare(
      `SELECT b.user_id AS id, u.username, u.display_name, u.avatar, COUNT(*) AS count
         FROM grammar_books b
         JOIN users u ON u.id = b.user_id
        WHERE ${base}
        GROUP BY b.user_id, u.username, u.display_name, u.avatar
        ORDER BY count DESC, b.user_id
        LIMIT 50`
    )
    .all()
    .map((r) => ({
      id: r.id,
      displayName: r.display_name || r.username,
      avatar: r.avatar ?? null,
      count: r.count,
    }))

  const total = db.prepare(`SELECT COUNT(*) AS n FROM grammar_books b WHERE ${base}`).get()?.n ?? 0
  const mine = user
    ? db.prepare(`SELECT COUNT(*) AS n FROM grammar_books b WHERE ${base} AND b.user_id = ?`).get(user.id)?.n ?? 0
    : 0
  const favorited = user
    ? db
        .prepare(
          `SELECT COUNT(*) AS n
             FROM grammar_books b
            WHERE ${base}
              AND EXISTS (SELECT 1 FROM grammar_favorites f
                           WHERE f.source_book_id = b.id AND f.user_id = ? AND f.own_book_id IS NOT NULL)`
        )
        .get(user.id)?.n ?? 0
    : 0

  return {
    status: 200,
    body: { authors, totals: { all: total, mine, favorited }, loggedIn: Boolean(user) },
  }
}

/* ══════════════════════════════════════════════════════════════════
   公开课程（P4.31）—— 读的永远是 published_payload（快照）。
   作者/站主例外：作者在审核期间要能看到自己刚提交的那份，所以
   "作者看自己"时允许退回 pending / draft，别人一律只看快照。
   ══════════════════════════════════════════════════════════════════ */

const COURSE_BOOK_SELECT = `
  SELECT b.*,
         u.id AS owner_id, u.username AS owner_username,
         u.display_name AS owner_display_name, u.avatar AS owner_avatar
    FROM course_books b
    LEFT JOIN users u ON u.id = b.user_id`

const courseBookRow = (id) => db.prepare(`${COURSE_BOOK_SELECT} WHERE b.id = ?`).get(id)
const courseBookByCode = (code) => db.prepare(`${COURSE_BOOK_SELECT} WHERE b.share_code = ?`).get(code)

/**
 * 课程能不能被外人看到 —— **不看 review_status，只看有没有已上线的快照**。
 *
 * 这是和词本/语法册唯一一处"看着像、其实必须不一样"的判断：
 * 课程重新提交审核时 review_status 会变成 pending，如果照词本那套写法，
 * 已经上线的旧版会跟着从公共列表消失 —— 学习者正按进度学，课程突然没了。
 * 所以：可见性只由 visibility + 是否存在 published_payload 决定，
 * 审核状态只表示"最新提交的那一版过没过"，不影响线上那一版。
 */
function courseVisible(row) {
  if (row.visibility === 'hidden' || row.visibility === 'private') return false
  if (!row.published_payload) return false
  return row.visibility === 'unlisted' || row.visibility === 'public'
}

/**
 * 课程的白名单投影。目录/首课词从**对外快照**里现切，
 * 列表接口一次给齐，前端不用为了预览再拉整份 payload。
 */
function toPublicCourse(row, extra = {}) {
  const payload = parseCourse(row.published_payload)
  const derived = payload ? courseOutline(payload) : { outline: [], previewWords: [] }
  return {
    id: row.id,
    title: row.published_title || row.title,
    titleMn: payload?.titleMn || row.title_mn || '',
    description: row.published_description || row.description || '',
    stage: row.stage ?? '',
    volumeNo: row.volume_no ?? null,
    isSystem: row.is_system === 1,
    lessonCount: row.lesson_count ?? 0,
    wordCount: row.word_count ?? 0,
    publishedRevision: row.published_revision ?? null,
    publishedAt: row.published_at ?? null,
    favoriteCount: row.favorite_count ?? 0,
    shareCode: row.share_code ?? '',
    outline: derived.outline,
    previewWords: derived.previewWords,
    author: {
      id: row.owner_id ?? 0,
      displayName: row.owner_display_name || row.owner_username || '官方课程',
      avatar: row.owner_avatar ?? null,
    },
    ...extra,
  }
}

/** 我收藏了哪些（source_book_id → own_book_id） */
function courseFavoriteMap(userId) {
  if (!userId) return new Map()
  const rows = db
    .prepare('SELECT source_book_id, own_book_id FROM course_favorites WHERE user_id = ?')
    .all(userId)
  return new Map(rows.map((r) => [r.source_book_id, r.own_book_id]))
}

/** GET /api/public/courses?q=&stage=&source=mine|favorited&author=&sort=new|hot */
export function listPublicCourses({ user, url }) {
  const q = String(url.searchParams.get('q') ?? '').trim()
  const sort = url.searchParams.get('sort') === 'hot' ? 'hot' : 'new'
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 12, 1), 50)
  const offset = Math.max(Number(url.searchParams.get('offset')) || 0, 0)
  const stage = String(url.searchParams.get('stage') ?? '').trim()
  const wantMine = url.searchParams.get('mine') === '1' || url.searchParams.get('source') === 'mine'
  const wantFav = url.searchParams.get('favorited') === '1' || url.searchParams.get('source') === 'favorited'

  if ((wantMine || wantFav) && !user) {
    return { status: 200, body: { items: [], total: 0, sort, query: q, hasMore: false } }
  }

  const where = ["b.visibility = 'public'", 'b.published_payload IS NOT NULL']
  const params = []
  if (q) {
    const like = `%${escapeLike(q)}%`
    where.push(
      `(COALESCE(b.published_title, b.title) LIKE ? ESCAPE '\\'
        OR COALESCE(b.published_description, b.description) LIKE ? ESCAPE '\\')`
    )
    params.push(like, like)
  }
  if (stage) {
    where.push('b.stage = ?')
    params.push(stage)
  }
  const author = Number(url.searchParams.get('author'))
  if (Number.isInteger(author) && author > 0) {
    where.push('b.user_id = ?')
    params.push(author)
  }
  if (wantMine) {
    where.push('b.user_id = ?')
    params.push(user.id)
  }
  if (wantFav) {
    where.push(
      'EXISTS (SELECT 1 FROM course_favorites f WHERE f.source_book_id = b.id AND f.user_id = ? AND f.own_book_id IS NOT NULL)'
    )
    params.push(user.id)
  }

  const order = sort === 'hot' ? 'b.favorite_count DESC, b.published_at DESC' : 'b.published_at DESC'
  const rows = db
    .prepare(`${COURSE_BOOK_SELECT} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...params, limit, offset)
  const total =
    db.prepare(`SELECT COUNT(*) AS n FROM course_books b WHERE ${where.join(' AND ')}`).get(...params)?.n ?? 0

  const favs = courseFavoriteMap(user?.id)
  return {
    status: 200,
    body: {
      items: rows.map((row) =>
        toPublicCourse(row, {
          favorited: Boolean(favs.get(row.id)),
          ownBookId: favs.get(row.id) ?? null,
          mine: Boolean(user) && row.user_id === user.id,
        })
      ),
      total,
      sort,
      query: q,
      hasMore: offset + rows.length < total,
    },
  }
}

/**
 * 详情：对外快照 + 是否可看。
 * 作者/站主在"待审 / 已驳回"时也能看（看的是 pending 或 draft），别人 404。
 */
function readPublicCourse(row, { user }) {
  const isOwner = Boolean(user) && row.user_id === user.id
  if (!courseVisible(row) && !isOwner && !isAdmin(user)) {
    throw new HttpError(404, 'NOT_FOUND', '这册公开课程不存在')
  }
  const payload =
    parseCourse(row.published_payload) ??
    (isOwner || isAdmin(user) ? parseCourse(row.pending_payload) ?? parseCourse(row.draft_payload) : null)
  if (!payload) throw new HttpError(404, 'NOT_FOUND', '这册公开课程还没有发布')

  const fav = user
    ? db
        .prepare('SELECT own_book_id FROM course_favorites WHERE user_id = ? AND source_book_id = ?')
        .get(user.id, row.id)
    : null

  return {
    status: 200,
    body: {
      kind: 'course',
      book: toPublicCourse(row, {
        favorited: Boolean(fav?.own_book_id),
        ownBookId: fav?.own_book_id ?? null,
        mine: isOwner,
      }),
      payload,
    },
  }
}

/** GET /api/public/courses/:id */
export function getPublicCourse({ user, params }) {
  const id = Number(params.id)
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'NOT_FOUND', '这册公开课程不存在')
  const row = courseBookRow(id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '这册公开课程不存在')
  return readPublicCourse(row, { user })
}

/** GET /api/public/courses/by-code/:code —— 免登录分享页 */
export function getPublicCourseByCode({ user, params }) {
  const code = String(params.code ?? '').trim().toUpperCase()
  if (!/^[0-9A-Z]{6,12}$/.test(code)) throw new HttpError(404, 'NOT_FOUND', '分享码无效或已失效')
  const row = courseBookByCode(code)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '分享码无效或已失效')
  return readPublicCourse(row, { user })
}

/** 副本重名：加「 2 / 3 …」 */
function uniqueCourseTitle(userId, wanted) {
  const taken = new Set(
    db.prepare('SELECT title FROM course_books WHERE user_id = ?').all(userId).map((r) => String(r.title))
  )
  const base = wanted.slice(0, 80)
  if (!taken.has(base)) return base
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base.slice(0, 76)} ${i}`
    if (!taken.has(candidate)) return candidate
  }
  return `${base.slice(0, 72)} ${Date.now().toString().slice(-4)}`
}

/**
 * POST /api/public/courses/:id/favorite
 * 收藏 = 复制对外快照成自己的一册私有课程（fork），同时把 payload 返回给前端，
 * 让它立刻写进本机 textbooks —— 一个动作，云端和本机都到位。
 */
export function favoriteCourse({ user, params, body }) {
  const id = Number(params.id)
  const row = courseBookRow(id)
  if (!row || !courseVisible(row)) throw new HttpError(404, 'NOT_FOUND', '这册公开课程不存在')
  if (row.user_id === user.id) throw new HttpError(409, 'CANNOT_FAVORITE_OWN', '这是你自己的课程')

  const payload = parseCourse(row.published_payload)
  if (!payload) throw new HttpError(404, 'NOT_FOUND', '这册公开课程还没有发布')

  const existing = db
    .prepare('SELECT * FROM course_favorites WHERE user_id = ? AND source_book_id = ?')
    .get(user.id, row.id)
  if (existing?.own_book_id) {
    const own = db.prepare('SELECT title FROM course_books WHERE id = ?').get(existing.own_book_id)
    throw new HttpError(409, 'ALREADY_FAVORITED', `已经收藏过了（「${own?.title ?? '我的课程'}」）`)
  }

  const used =
    db.prepare('SELECT COUNT(*) AS n FROM course_books WHERE user_id = ? AND is_system = 0').get(user.id)?.n ?? 0
  if (used >= MAX_COURSE_BOOKS) {
    throw badRequest(`最多存 ${MAX_COURSE_BOOKS} 册课程，先删一册再收藏`, 'QUOTA_EXCEEDED')
  }

  const wanted =
    String(body?.title ?? '').trim() ||
    `${row.published_title || row.title}${row.is_system ? '（我的副本）' : `（${row.owner_display_name || row.owner_username || '作者'}）`}`

  const ts = nowIso()
  let newId = 0
  db.exec('BEGIN')
  try {
    const title = uniqueCourseTitle(user.id, wanted)
    const info = db
      .prepare(
        `INSERT INTO course_books
           (user_id, is_system, title, title_mn, description, stage, volume_no,
            draft_payload, revision, lesson_count, word_count,
            visibility, review_status, forked_from, created_at, updated_at)
         VALUES (?, 0, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'private', 'none', ?, ?, ?)`
      )
      .run(
        user.id,
        title,
        payload.titleMn || null,
        payload.description || row.published_description || row.description || null,
        payload.stage || row.stage || null,
        payload.volumeNo ?? row.volume_no ?? null,
        stringifyCourse(payload),
        row.lesson_count ?? 0,
        row.word_count ?? 0,
        row.id,
        ts,
        ts
      )
    newId = Number(info.lastInsertRowid)

    if (existing) {
      db.prepare(
        'UPDATE course_favorites SET own_book_id = ?, copied_at = ?, synced_at = NULL WHERE user_id = ? AND source_book_id = ?'
      ).run(newId, ts, user.id, row.id)
    } else {
      db.prepare('INSERT INTO course_favorites (user_id, source_book_id, own_book_id, copied_at) VALUES (?, ?, ?, ?)').run(
        user.id,
        row.id,
        newId,
        ts
      )
      db.prepare('UPDATE course_books SET favorite_count = favorite_count + 1 WHERE id = ?').run(row.id)
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  const fresh = courseBookRow(row.id)
  return {
    status: 201,
    body: {
      book: toPublicCourse(fresh, { favorited: true, ownBookId: newId }),
      ownBook: { id: newId, title: db.prepare('SELECT title FROM course_books WHERE id = ?').get(newId)?.title ?? '' },
      payload,
    },
  }
}

/** DELETE /api/public/courses/:id/favorite —— 默认保留副本 */
export function unfavoriteCourse({ user, params, url }) {
  const sourceId = Number(params.id)
  const fav = db
    .prepare('SELECT * FROM course_favorites WHERE user_id = ? AND source_book_id = ?')
    .get(user.id, sourceId)
  if (!fav) throw new HttpError(404, 'NOT_FOUND', '没有收藏过这册公开课程')

  const deleteOwn = url.searchParams.get('deleteOwn') === '1'
  const ownId = fav.own_book_id

  db.exec('BEGIN')
  try {
    db.prepare('DELETE FROM course_favorites WHERE user_id = ? AND source_book_id = ?').run(user.id, sourceId)
    db.prepare('UPDATE course_books SET favorite_count = MAX(favorite_count - 1, 0) WHERE id = ?').run(sourceId)
    if (deleteOwn && ownId) {
      db.prepare('DELETE FROM course_books WHERE id = ? AND user_id = ?').run(ownId, user.id)
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return { status: 200, body: { ok: true, deletedOwn: Boolean(deleteOwn && ownId) } }
}

/** GET /api/public/courses/facets —— 左栏计数（来源 / 学段 / 作者） */
export function courseFacets({ user }) {
  const base = "b.visibility = 'public' AND b.published_payload IS NOT NULL"

  const authors = db
    .prepare(
      `SELECT b.user_id AS id, u.username, u.display_name, u.avatar, COUNT(*) AS count
         FROM course_books b
         JOIN users u ON u.id = b.user_id
        WHERE ${base}
        GROUP BY b.user_id, u.username, u.display_name, u.avatar
        ORDER BY count DESC, b.user_id
        LIMIT 50`
    )
    .all()
    .map((r) => ({
      id: r.id,
      displayName: r.display_name || r.username,
      avatar: r.avatar ?? null,
      count: r.count,
    }))

  const stageRows = db
    .prepare(`SELECT b.stage AS stage, COUNT(*) AS count FROM course_books b WHERE ${base} GROUP BY b.stage`)
    .all()
  const stageMap = new Map(stageRows.map((r) => [r.stage ?? '', r.count]))
  const stages = COURSE_STAGES.map((key) => ({ key, count: stageMap.get(key) ?? 0 }))

  const total = db.prepare(`SELECT COUNT(*) AS n FROM course_books b WHERE ${base}`).get()?.n ?? 0
  const mine = user
    ? db.prepare(`SELECT COUNT(*) AS n FROM course_books b WHERE ${base} AND b.user_id = ?`).get(user.id)?.n ?? 0
    : 0
  const favorited = user
    ? db
        .prepare(
          `SELECT COUNT(*) AS n FROM course_books b
            WHERE ${base}
              AND EXISTS (SELECT 1 FROM course_favorites f
                           WHERE f.source_book_id = b.id AND f.user_id = ? AND f.own_book_id IS NOT NULL)`
        )
        .get(user.id)?.n ?? 0
    : 0

  return {
    status: 200,
    body: { authors, stages, totals: { all: total, mine, favorited }, loggedIn: Boolean(user) },
  }
}
/**
 * GET /api/public/courses/search?q= —— 课程**内容**检索（P3）。
 *
 * 和列表的 `q` 不是一回事：列表那个只搜标题/说明；这个搜到"哪一课讲过这个词"。
 * 数据来自发布时摊平的 course_index，所以只能搜到线上那一版（草稿搜不到）。
 * 命中按 课程 → 课 分组返回，前端点一下就能跳到那一课。
 */
export function searchPublicCourses({ url }) {
  const raw = String(url.searchParams.get('q') ?? '').trim()
  if (raw.length < 2) return { status: 200, body: { q: raw, total: 0, groups: [] } }
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 20, 1), 50)
  const like = `%${escapeLike(raw)}%`

  const rows = db
    .prepare(
      `SELECT ci.book_id, ci.unit_title, ci.lesson_id, ci.lesson_title, ci.word, ci.meaning
         FROM course_index ci
         JOIN course_books b ON b.id = ci.book_id
        WHERE (ci.word LIKE ? ESCAPE '\\' OR ci.meaning LIKE ? ESCAPE '\\')
          AND b.visibility = 'public'
          AND b.published_payload IS NOT NULL
        LIMIT 400`
    )
    .all(like, like)

  if (!rows.length) return { status: 200, body: { q: raw, total: 0, groups: [] } }

  /* 按册归并，册级信息一次取回来（列表要显示作者/分享码） */
  const byBook = new Map()
  for (const r of rows) {
    if (!byBook.has(r.book_id)) byBook.set(r.book_id, [])
    byBook.get(r.book_id).push(r)
  }
  const ids = [...byBook.keys()].slice(0, limit)
  const placeholders = ids.map(() => '?').join(',')
  const books = db
    .prepare(
      `SELECT b.*, u.id AS owner_id, u.username AS owner_username,
              u.display_name AS owner_display_name, u.avatar AS owner_avatar
         FROM course_books b
         LEFT JOIN users u ON u.id = b.user_id
        WHERE b.id IN (${placeholders})`
    )
    .all(...ids)

  const groups = books.map((row) => {
    const hits = new Map()
    for (const r of byBook.get(row.id) ?? []) {
      const key = r.lesson_id || r.lesson_title
      if (!hits.has(key)) hits.set(key, { unit: r.unit_title, lessonId: r.lesson_id, lessonTitle: r.lesson_title, words: [] })
      const g = hits.get(key)
      if (g.words.length < 5) g.words.push({ text: r.word, meaning: r.meaning })
    }
    const list = [...hits.values()]
    return {
      book: toPublicCourse(row),
      hitCount: (byBook.get(row.id) ?? []).length,
      hits: list.slice(0, 6),
    }
  })

  groups.sort((a, b) => b.hitCount - a.hitCount)
  return {
    status: 200,
    body: { q: raw, total: groups.reduce((n, g) => n + g.hitCount, 0), groups },
  }
}

/* ── 课程评分 / 评论（P3）────────────────────────────────────────
   两条克制的规定：
   1. 评分一人一册一条（1–5 星），再点就是改分，不会刷出几十条；
   2. 评论只能删自己的，站主能删任何人的；没有回复线程 ——
      课程评论是"学完说一句"，不是论坛。
   都只对"线上可见"的课开放（私有草稿不能被评论）。 */

const MAX_COMMENT = 400

function socialTarget(rawId) {
  const id = Number(rawId)
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'NOT_FOUND', '这册公开课程不存在')
  const row = courseBookRow(id)
  if (!row || !courseVisible(row)) throw new HttpError(404, 'NOT_FOUND', '这册公开课程不存在')
  return row
}

function ratingOf(bookId, userId) {
  const agg = db
    .prepare('SELECT COUNT(*) AS n, COALESCE(AVG(score), 0) AS avg FROM course_ratings WHERE book_id = ?')
    .get(bookId)
  const mine = userId
    ? db.prepare('SELECT score FROM course_ratings WHERE book_id = ? AND user_id = ?').get(bookId, userId)?.score ?? null
    : null
  return { count: agg?.n ?? 0, avg: Math.round((agg?.avg ?? 0) * 10) / 10, mine }
}

function commentsOf(bookId, userId) {
  const rows = db
    .prepare(
      `SELECT c.id, c.body, c.created_at, c.user_id,
              u.username, u.display_name, u.avatar
         FROM course_comments c
         LEFT JOIN users u ON u.id = c.user_id
        WHERE c.book_id = ?
        ORDER BY c.created_at DESC
        LIMIT 50`
    )
    .all(bookId)
  return rows.map((r) => ({
    id: r.id,
    body: r.body,
    createdAt: r.created_at,
    mine: Boolean(userId) && r.user_id === userId,
    author: {
      id: r.user_id ?? 0,
      displayName: r.display_name || r.username || '已注销用户',
      avatar: r.avatar ?? null,
    },
  }))
}

/** GET /api/public/courses/:id/social —— 评分汇总 + 评论列表 */
export function getCourseSocial({ user, params }) {
  const row = socialTarget(params.id)
  return { status: 200, body: { rating: ratingOf(row.id, user?.id ?? null), comments: commentsOf(row.id, user?.id ?? null) } }
}

/** POST /api/public/courses/:id/rating —— 打星（重复调用 = 改分） */
export function rateCourse({ user, params, body }) {
  const row = socialTarget(params.id)
  const score = Number(body?.score)
  if (!Number.isInteger(score) || score < 1 || score > 5) throw badRequest('评分是 1–5 星', 'BAD_SCORE')
  db.prepare(
    `INSERT INTO course_ratings (book_id, user_id, score, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(book_id, user_id) DO UPDATE SET score = excluded.score, updated_at = excluded.updated_at`
  ).run(row.id, user.id, score, nowIso())
  return { status: 200, body: { rating: ratingOf(row.id, user.id) } }
}

/** POST /api/public/courses/:id/comment */
export function commentCourse({ user, params, body }) {
  const row = socialTarget(params.id)
  const text = String(body?.body ?? '').trim().slice(0, MAX_COMMENT)
  if (text.length < 2) throw badRequest('说点什么再发', 'EMPTY_COMMENT')
  const ts = nowIso()
  const info = db
    .prepare('INSERT INTO course_comments (book_id, user_id, body, created_at) VALUES (?, ?, ?, ?)')
    .run(row.id, user.id, text, ts)
  const created = commentsOf(row.id, user.id).find((c) => c.id === Number(info.lastInsertRowid))
  return { status: 201, body: { comment: created, comments: commentsOf(row.id, user.id) } }
}

/** DELETE /api/public/courses/:id/comment/:cid */
export function deleteCourseComment({ user, params }) {
  const row = socialTarget(params.id)
  const cid = Number(params.cid)
  const c = db.prepare('SELECT * FROM course_comments WHERE id = ? AND book_id = ?').get(cid, row.id)
  if (!c) throw new HttpError(404, 'NOT_FOUND', '这条评论不在了')
  if (c.user_id !== user.id && !isAdmin(user)) {
    throw new HttpError(403, 'FORBIDDEN', '只能删自己的评论')
  }
  db.prepare('DELETE FROM course_comments WHERE id = ?').run(cid)
  return { status: 200, body: { ok: true, comments: commentsOf(row.id, user.id) } }
}

/* ══════════════════════════════════════════════════════════════════
   主页汇总（P5）：一屏把三类公开资源都收进来
   ══════════════════════════════════════════════════════════════════

   为什么单独做一个接口，而不是前端拼三个列表接口：
     · 主页只需要"各有几册 + 最新几条"，三个列表接口要拉三份完整分页数据，
       还要各自处理 hasMore / 排序，纯属浪费；
     · 计数和列表在同一个事务视角里算，不会出现"总数 3、最新却 4 条"那种不一致；
     · 三类资源的可见性规则并不一样（课程不看 review_status，见 courseVisible），
       把这三条规则收在服务端一处，比在前端记三套更不容易写错。
   未登录也能调：主页是给所有人看的。
   ------------------------------------------------------------------ */
const OVERVIEW_LATEST = 4

export function publicOverview() {
  const bookWhere = "b.visibility = 'public' AND b.review_status = 'approved'"
  const grammarWhere = "b.visibility = 'public' AND b.review_status = 'approved'"
  const courseWhere = "b.visibility = 'public' AND b.published_payload IS NOT NULL"

  const bookTotal = Number(db.prepare(`SELECT COUNT(*) AS n FROM wordbooks b WHERE ${bookWhere}`).get()?.n ?? 0)
  const grammarTotal = Number(db.prepare(`SELECT COUNT(*) AS n FROM grammar_books b WHERE ${grammarWhere}`).get()?.n ?? 0)
  const courseTotal = Number(db.prepare(`SELECT COUNT(*) AS n FROM course_books b WHERE ${courseWhere}`).get()?.n ?? 0)

  const books = db
    .prepare(`${BOOK_SELECT} WHERE ${bookWhere} ORDER BY COALESCE(b.published_at, b.updated_at) DESC, b.id DESC LIMIT ?`)
    .all(OVERVIEW_LATEST)
    /* 主页只是"看看有什么"，不带收藏态：统一给 false / null，形状和列表接口一致，
       前端不要为"这块少两个字段"再写分支 */
    .map((row) => toPublicBook(row, { favorited: false, ownBookId: null, mine: false }))

  const grammar = db
    .prepare(
      `${GRAMMAR_BOOK_SELECT} WHERE ${grammarWhere}
        ORDER BY COALESCE(b.published_at, b.updated_at) DESC, b.id DESC LIMIT ?`
    )
    .all(OVERVIEW_LATEST)
    .map((row) => toPublicGrammar(row, { favorited: false, ownBookId: null, mine: false }))

  const courses = db
    .prepare(`${COURSE_BOOK_SELECT} WHERE ${courseWhere} ORDER BY COALESCE(b.published_at, b.updated_at) DESC, b.id DESC LIMIT ?`)
    .all(OVERVIEW_LATEST)
    .map((row) => toPublicCourse(row, { favorited: false, ownBookId: null, mine: false }))

  return {
    status: 200,
    body: {
      books: { total: bookTotal, latest: books },
      grammar: { total: grammarTotal, latest: grammar },
      courses: { total: courseTotal, latest: courses },
    },
  }
}
