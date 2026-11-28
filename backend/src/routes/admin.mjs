/**
 * 站主审核（公开词本）—— 对应 公开词库设计.md 的 P2。
 *
 *   GET  /api/admin/reviews?status=pending|rejected|approved   待审/已处理列表
 *   GET  /api/admin/reviews/count                              待审数量（界面红点）
 *   POST /api/admin/reviews/:id { action, note? }              通过 / 拒绝 / 强制下架
 *
 * 站长是谁：见 db.mjs 的 OWNER_USERNAME / ensureAdminExists() —— **唯一**，
 * 由 OWNER_USERNAME 指定，别的账号永远是普通用户。
 * **每个接口都再校验一次角色**，前端藏起入口只是 UX，不是权限。
 */
import {
  db,
  isAdmin,
  isOwner,
  nowIso,
  OWNER_USERNAME,
  ownerRow,
  today,
  toCourseBook,
  toGrammarBook,
  toPublicUser,
  toWordbook,
} from '../db.mjs'
import { HttpError, badRequest } from '../http.mjs'
import { archiveReview } from '../audit.mjs'
import { courseOutline, parseCourse } from '../lib/coursePayload.mjs'
import { clearCourseIndex, reindexCourse } from '../lib/courseIndex.mjs'

/** 审核看到的预览给几条 */
const PREVIEW_LIMIT = 5
const MAX_NOTE = 200

function requireAdmin(user) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能审核公开内容')
}

/** 审核单条记录里只给这几条预览；时间/审核人记在各自的册上，方便回溯 */
const REVIEWABLE = ['pending', 'approved', 'rejected']

/** 词本审核条目 */
function toBookReviewItem(row) {
  const entries = db
    .prepare(
      `SELECT text, phonetic, meaning,
              CASE WHEN ? THEN note ELSE NULL END AS note, tags
         FROM wordbook_entries WHERE wordbook_id = ? ORDER BY id LIMIT ?`
    )
    .all(row.include_notes === 0 ? 0 : 1, row.id, PREVIEW_LIMIT)
  return {
    kind: 'wordbook',
    book: toWordbook({ ...row, entry_count: row.entry_count, note_count: row.note_count }),
    author: {
      id: row.owner_id,
      username: row.owner_username,
      displayName: row.owner_display_name || row.owner_username,
      avatar: row.owner_avatar ?? null,
    },
    preview: entries.map((e) => ({
      text: e.text,
      phonetic: e.phonetic ?? '',
      meaning: e.meaning ?? '',
      note: e.note ?? '',
      tags: e.tags ? String(e.tags).split(',').filter(Boolean) : [],
    })),
  }
}

/** 语法册审核条目（预览换成语法条目：标题 + 摘要 + 分类） */
function toGrammarReviewItem(row) {
  const entries = db
    .prepare('SELECT title, summary, category FROM grammar_entries WHERE book_id = ? ORDER BY sort_order, id LIMIT ?')
    .all(row.id, PREVIEW_LIMIT)
  return {
    kind: 'grammar',
    book: toGrammarBook(row),
    author: {
      id: row.owner_id,
      username: row.owner_username,
      displayName: row.owner_display_name || row.owner_username,
      avatar: row.owner_avatar ?? null,
    },
    preview: entries.map((e) => ({
      text: e.title,
      summary: e.summary ?? '',
      category: e.category,
    })),
  }
}

/** 课程审核条目：预览的是**提交那一刻的快照**（pending_payload），不是作者现在的草稿 */
function toCourseReviewItem(row) {
  const payload = parseCourse(row.pending_payload) ?? parseCourse(row.draft_payload)
  const { outline } = courseOutline(payload, { units: PREVIEW_LIMIT })
  return {
    kind: 'course',
    book: toCourseBook(row),
    author: {
      id: row.owner_id,
      username: row.owner_username,
      displayName: row.owner_display_name || row.owner_username,
      avatar: row.owner_avatar ?? null,
    },
    preview: outline.map((o) => ({ text: o.lesson, summary: o.unit, category: `${o.words} 词` })),
  }
}

/** 把"待审/已处理"的查询条件拼出来（status=all 就是全部非私有） */
function reviewWhere(status, alias = 'b') {
  if (status === 'all') return { where: `${alias}.review_status <> 'none'`, params: [] }
  return { where: `${alias}.review_status = ?`, params: [status] }
}

const BOOK_REVIEW_SELECT = `
  SELECT b.*, u.id AS owner_id, u.username AS owner_username,
         u.display_name AS owner_display_name, u.avatar AS owner_avatar,
         (SELECT COUNT(*) FROM wordbook_entries e WHERE e.wordbook_id = b.id) AS entry_count,
         (SELECT COUNT(*) FROM wordbook_entries e
           WHERE e.wordbook_id = b.id AND TRIM(COALESCE(e.note, '')) <> '') AS note_count
    FROM wordbooks b
    JOIN users u ON u.id = b.user_id`

const COURSE_REVIEW_SELECT = `
  SELECT b.*, u.id AS owner_id, u.username AS owner_username,
         u.display_name AS owner_display_name, u.avatar AS owner_avatar
    FROM course_books b
    JOIN users u ON u.id = b.user_id`

const GRAMMAR_REVIEW_SELECT = `
  SELECT b.*, u.id AS owner_id, u.username AS owner_username,
         u.display_name AS owner_display_name, u.avatar AS owner_avatar,
         (SELECT COUNT(*) FROM grammar_entries e WHERE e.book_id = b.id) AS entry_count
    FROM grammar_books b
    JOIN users u ON u.id = b.user_id`

/**
 * GET /api/admin/reviews?status=pending&kind=all|wordbook|grammar
 *
 * 两个来源（单词本 / 语法册）合并成一个列表，按更新时间倒序 ——
 * 站主看到的是"一条待审流"，不该为了审两种东西来回切页。
 * 返回的每一项都带 kind，前端据此决定预览怎么渲染、裁决时回传哪一种。
 */
export function listReviews({ user, url }) {
  requireAdmin(user)
  const status = String(url.searchParams.get('status') ?? 'pending')
  if (status !== 'all' && !REVIEWABLE.includes(status)) {
    throw badRequest('status 只能是 pending / approved / rejected / all', 'BAD_STATUS')
  }
  const kind = String(url.searchParams.get('kind') ?? 'all')
  if (!['all', 'wordbook', 'grammar', 'course'].includes(kind)) {
    throw badRequest('kind 只能是 all / wordbook / grammar / course', 'BAD_KIND')
  }
  const limit = pageLimit(url.searchParams.get('limit'), 50, 200)

  const items = []
  if (kind !== 'grammar' && kind !== 'course') {
    const { where, params } = reviewWhere(status)
    const rows = db
      .prepare(`${BOOK_REVIEW_SELECT} WHERE ${where} ORDER BY b.updated_at DESC LIMIT ?`)
      .all(...params, limit)
    items.push(...rows.map(toBookReviewItem))
  }
  if (kind !== 'wordbook' && kind !== 'course') {
    const { where, params } = reviewWhere(status)
    /* 内置语法库不属于"作者提交的内容"，不进待审流（它也永远不会是 pending）。
       GRAMMAR_REVIEW_SELECT 是 JOIN users，user_id 为 NULL 会自动被过滤掉，
       但那只是巧合 —— 这里显式写清，将来改成 LEFT JOIN 也不会漏出来。 */
    const rows = db
      .prepare(`${GRAMMAR_REVIEW_SELECT} WHERE ${where} AND b.is_system = 0 ORDER BY b.updated_at DESC LIMIT ?`)
      .all(...params, limit)
    items.push(...rows.map(toGrammarReviewItem))
  }

  if (kind !== 'wordbook' && kind !== 'grammar') {
    const { where, params } = reviewWhere(status)
    const rows = db
      .prepare(`${COURSE_REVIEW_SELECT} WHERE ${where} AND b.is_system = 0 ORDER BY b.updated_at DESC LIMIT ?`)
      .all(...params, limit)
    items.push(...rows.map(toCourseReviewItem))
  }

  // updatedAt 是 ISO 字符串，字典序就是时间序
  items.sort((a, b) => String(b.book.updatedAt).localeCompare(String(a.book.updatedAt)))

  return { status: 200, body: { items: items.slice(0, limit), status, kind } }
}

/** GET /api/admin/reviews/count —— 待审数量（红点）；分项给前端画徽章 */
export function reviewCount({ user }) {
  requireAdmin(user)
  const pendingBooks = db.prepare("SELECT COUNT(*) AS n FROM wordbooks WHERE review_status = 'pending'").get()?.n ?? 0
  const pendingGrammar =
    db.prepare("SELECT COUNT(*) AS n FROM grammar_books WHERE review_status = 'pending'").get()?.n ?? 0
  const pendingCourses =
    db.prepare("SELECT COUNT(*) AS n FROM course_books WHERE review_status = 'pending'").get()?.n ?? 0
  return {
    status: 200,
    body: { pending: pendingBooks + pendingGrammar + pendingCourses, pendingBooks, pendingGrammar, pendingCourses },
  }
}

/** POST /api/admin/reviews/:id { kind, action: 'approve'|'reject'|'hide', note? } */
export function decideReview({ user, params, body }) {
  requireAdmin(user)
  const id = Number(params.id)
  const kind = String(body?.kind ?? 'wordbook')
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'NOT_FOUND', '这条内容不存在')
  if (kind !== 'wordbook' && kind !== 'grammar' && kind !== 'course') {
    throw badRequest('kind 只能是 wordbook / grammar / course', 'BAD_KIND')
  }

  /* 表名不能参数化，这里只可能是上面三选一，安全 */
  const table = kind === 'grammar' ? 'grammar_books' : kind === 'course' ? 'course_books' : 'wordbooks'
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '这条内容不存在')
  if (row.is_system === 1) throw badRequest('内置内容不需要审核', 'SYSTEM_BOOK')
  /* 课程走"快照审核"：通过 = 把提交时那份快照提升为对外版本，
     所以必须先有 pending_payload（没有就是作者还没提交、或已撤回） */
  if (kind === 'course' && String(body?.action ?? '') === 'approve' && !row.pending_payload) {
    throw badRequest('这册课程没有待审的版本（可能已撤回），让它重新提交', 'NO_PENDING')
  }

  const action = String(body?.action ?? '')
  const note = String(body?.note ?? '').trim().slice(0, MAX_NOTE)
  const ts = nowIso()

  if (action === 'approve') {
    if (row.visibility !== 'public') {
      throw badRequest('作者没有申请公开（可能已撤回）', 'NOT_PUBLIC')
    }
    if (kind === 'course') {
      /* 快照提升：pending → published。线上换新版，审核期间旧版一直在，不断档。 */
      db.prepare(
        `UPDATE course_books
            SET review_status = 'approved', review_note = NULL, reviewed_at = ?, reviewed_by = ?,
                published_payload = pending_payload, published_revision = pending_revision,
                published_title = title, published_description = description,
                published_at = ?, pending_payload = NULL, pending_revision = NULL, submitted_at = NULL
          WHERE id = ?`
      ).run(ts, user.id, ts, id)
    } else {
      db.prepare(
        `UPDATE ${table}
            SET review_status = 'approved', review_note = NULL, reviewed_at = ?, reviewed_by = ?, published_at = ?
          WHERE id = ?`
      ).run(ts, user.id, ts, id)
    }
  } else if (action === 'reject') {
    db.prepare(
      `UPDATE ${table}
          SET review_status = 'rejected', review_note = ?, reviewed_at = ?, reviewed_by = ?, published_at = NULL
        WHERE id = ?`
    ).run(note || null, ts, user.id, id)
  } else if (action === 'hide') {
    db.prepare(
      `UPDATE ${table}
          SET visibility = 'hidden', review_note = ?, reviewed_at = ?, reviewed_by = ?, published_at = NULL
        WHERE id = ?`
    ).run(note || null, ts, user.id, id)
  } else {
    throw badRequest('action 只能是 approve / reject / hide', 'BAD_ACTION')
  }

  /* 审核记录单独存档（P4.28）：谁、什么时候、从哪个 IP 通过的/拒的、理由是什么 */
  archiveReview({ kind, refId: id, reviewer: user, decision: action, note })

  /* 课程检索索引跟着"线上那一版"走（P3）：过审=换新版→重建；下架=下线→清空 */
  if (kind === 'course') {
    try {
      const fresh = db.prepare('SELECT * FROM course_books WHERE id = ?').get(id)
      if (action === 'approve') reindexCourse(id, fresh.published_payload)
      else if (action === 'hide') clearCourseIndex(id)
    } catch (err) {
      console.error('[course-index] admin reindex failed', id, err)
    }
  }

  const updated = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id)
  const book =
    kind === 'grammar' ? toGrammarBook(updated) : kind === 'course' ? toCourseBook(updated) : toWordbook(updated)
  return { status: 200, body: { kind, book } }
}

/* ══════════════════════════════════════════════════════════════════
   后台管理页（/admin）用的三块：概览数字、用户管理、词本管理。
   审核相关的三个接口在上面；这几个同样是 requireAdmin 打头。

   为什么单独做而不是让前端自己拼：
     · 概览要一次算十来个 COUNT —— 一个接口来回，省得前端开五六个请求；
     · 用户列表要带"他有几本书/几个词"这类聚合，现有接口没地方给；
     · 用户列表**不返回邮箱**（purposefully）：后台够用即可，少一处泄漏面，
       要看某个人的邮箱目前只能查库。
   ══════════════════════════════════════════════════════════════════ */

/** 把 "?limit=50" 这类参数收成 1..MAX 之间的整数（防止 LIMIT 被塞成负数或天文数字） */
function pageLimit(raw, def = 50, max = 200) {
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 1) return def
  return Math.min(Math.floor(n), max)
}

/** LIKE 的通配符要转义，否则用户搜 "100%" 会变成全表扫描式的任意匹配 */
function likePattern(q) {
  return `%${String(q).replace(/[%_]/g, (c) => `\\${c}`)}%`
}

/** GET /api/admin/overview —— 后台首页那排数字 */
export function overview({ user }) {
  requireAdmin(user)

  const one = (sql, ...params) => db.prepare(sql).get(...params) ?? {}
  const day = today()
  const weekAgo = new Date(Date.now() - 6 * 86400_000).toISOString().slice(0, 10)

  const users = one(`
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END) AS admins,
           SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS newToday,
           SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS newWeek
      FROM users`, day, weekAgo)

  const books = one(`
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN visibility = 'private'  THEN 1 ELSE 0 END) AS private,
           SUM(CASE WHEN visibility = 'unlisted' THEN 1 ELSE 0 END) AS unlisted,
           SUM(CASE WHEN visibility = 'public'   THEN 1 ELSE 0 END) AS public,
           SUM(CASE WHEN visibility = 'hidden'   THEN 1 ELSE 0 END) AS hidden,
           SUM(CASE WHEN review_status = 'pending'  THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN review_status = 'approved' THEN 1 ELSE 0 END) AS approved,
           SUM(CASE WHEN review_status = 'rejected' THEN 1 ELSE 0 END) AS rejected
      FROM wordbooks`)

  const entries = one('SELECT COUNT(*) AS total FROM wordbook_entries')
  const favorites = one('SELECT COUNT(*) AS total FROM wordbook_favorites')

  /* 语法册（P4.10）：和词本分开统计，后台卡片各显示各的 */
  const grammar = one(`
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN review_status = 'pending'  THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN review_status = 'approved' THEN 1 ELSE 0 END) AS approved,
           SUM(CASE WHEN review_status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
           SUM(CASE WHEN is_system = 1 THEN 1 ELSE 0 END) AS system
      FROM grammar_books`)
  const grammarEntries = one('SELECT COUNT(*) AS total FROM grammar_entries')

  /* 课程（P4.31）：整份 JSON 存一门课，所以只统计"册 / 课 / 词"三个数 */
  const courses = one(`
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN review_status = 'pending'  THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN review_status = 'approved' THEN 1 ELSE 0 END) AS approved,
           SUM(CASE WHEN visibility = 'public'      THEN 1 ELSE 0 END) AS public,
           SUM(CASE WHEN is_system = 1              THEN 1 ELSE 0 END) AS system,
           COALESCE(SUM(lesson_count), 0) AS lessons,
           COALESCE(SUM(word_count), 0)   AS words
      FROM course_books`)

  /* 笔记本（P4.20 / 后台 P4.26）：概览给一张卡，点一下进笔记本管理 */
  const notebooks = one(`
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN locked = 1 THEN 1 ELSE 0 END) AS locked,
           SUM(CASE WHEN visibility <> 'private' THEN 1 ELSE 0 END) AS shared,
           SUM(CASE WHEN kind = 'audio' THEN 1 ELSE 0 END) AS audio
      FROM notebooks`)
  const notebookPages = one('SELECT COUNT(*) AS total FROM notebook_pages')

  /* 会员（P4.20）：有效 / 快到期 / 兑换码剩余次数 */
  const vipNow = nowIso()
  const vip = one(`
    SELECT SUM(CASE WHEN vip_until IS NOT NULL AND vip_until > ? THEN 1 ELSE 0 END) AS active,
           SUM(CASE WHEN vip_until IS NOT NULL AND vip_until > ? AND vip_until <= ? THEN 1 ELSE 0 END) AS expiring
      FROM users`, vipNow, vipNow, new Date(Date.now() + 7 * 86400_000).toISOString())
  const vipCodes = one(`
    SELECT COUNT(*) AS usable,
           COALESCE(SUM(max_uses - used_count), 0) AS uses
      FROM vip_codes WHERE disabled = 0 AND used_count < max_uses`)

  const studyToday = one(`
    SELECT COUNT(DISTINCT user_id) AS learners,
           COALESCE(SUM(new_count), 0)    AS newCount,
           COALESCE(SUM(review_count), 0) AS reviewCount
      FROM study_records WHERE day = ?`, day)

  /* 反馈（P4.12）：后台导航上的红点直接读 open 这个数，
     所以放在 overview 里一次给齐，省得进后台先打一次反馈列表 */
  const feedback = one(`
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN status = 'open'    THEN 1 ELSE 0 END) AS open,
           SUM(CASE WHEN status = 'replied' THEN 1 ELSE 0 END) AS replied,
           SUM(CASE WHEN status = 'closed'  THEN 1 ELSE 0 END) AS closed
      FROM feedback`)

  /** 最近 7 天每天的学习人次 —— 首页那根小柱图 */
  const trend = db
    .prepare(`
      SELECT day,
             COUNT(DISTINCT user_id)     AS learners,
             COALESCE(SUM(new_count), 0)    AS newCount,
             COALESCE(SUM(review_count), 0) AS reviewCount
        FROM study_records
       WHERE day >= ?
       GROUP BY day
       ORDER BY day`)
    .all(weekAgo)

  const n = (v) => Number(v ?? 0)

  return {
    status: 200,
    body: {
      /* 站长用户名一起给出去：后台据此把唯一站主那一行标出来（用库里的真实写法） */
      owner: ownerRow()?.username ?? OWNER_USERNAME,
      users: {
        total: n(users.total),
        admins: n(users.admins),
        newToday: n(users.newToday),
        newWeek: n(users.newWeek),
      },
      books: {
        total: n(books.total),
        private: n(books.private),
        unlisted: n(books.unlisted),
        public: n(books.public),
        hidden: n(books.hidden),
        pending: n(books.pending),
        approved: n(books.approved),
        rejected: n(books.rejected),
      },
      entries: n(entries.total),
      favorites: n(favorites.total),
      grammar: {
        total: n(grammar.total),
        pending: n(grammar.pending),
        approved: n(grammar.approved),
        rejected: n(grammar.rejected),
        system: n(grammar.system),
        entries: n(grammarEntries.total),
      },
      courses: {
        total: n(courses.total),
        pending: n(courses.pending),
        approved: n(courses.approved),
        public: n(courses.public),
        system: n(courses.system),
        lessons: n(courses.lessons),
        words: n(courses.words),
      },
      notebooks: {
        total: n(notebooks.total),
        locked: n(notebooks.locked),
        shared: n(notebooks.shared),
        audio: n(notebooks.audio),
        pages: n(notebookPages.total),
      },
      vip: {
        active: n(vip.active),
        expiring: n(vip.expiring),
        codes: n(vipCodes.usable),
        codeUses: n(vipCodes.uses),
      },
      studyToday: {
        learners: n(studyToday.learners),
        newCount: n(studyToday.newCount),
        reviewCount: n(studyToday.reviewCount),
      },
      feedback: {
        total: n(feedback.total),
        open: n(feedback.open),
        replied: n(feedback.replied),
        closed: n(feedback.closed),
      },
      trend: trend.map((r) => ({
        day: r.day,
        learners: n(r.learners),
        newCount: n(r.newCount),
        reviewCount: n(r.reviewCount),
      })),
    },
  }
}

/** GET /api/admin/users?q=&limit= —— 用户管理列表（带各自的书/词数量） */
export function listUsers({ user, url }) {
  requireAdmin(user)
  const q = String(url.searchParams.get('q') ?? '').trim()
  const role = String(url.searchParams.get('role') ?? '')
  const limit = pageLimit(url.searchParams.get('limit'))

  const where = []
  const params = []
  if (q) {
    // 注意 SQLite 的字符串里 \ 就是普通字符，所以这里的 ESCAPE '\' 是一个字符长的转义符
    where.push(`(u.username LIKE ? ESCAPE '\\'
                 OR COALESCE(u.display_name, '') LIKE ? ESCAPE '\\')`)
    params.push(likePattern(q), likePattern(q))
  }
  if (role === 'admin' || role === 'user') {
    where.push('u.role = ?')
    params.push(role)
  }
  const sql = `
    SELECT u.*,
           (SELECT COUNT(*) FROM wordbooks b WHERE b.user_id = u.id) AS book_count,
           (SELECT COUNT(*) FROM wordbook_entries e
              JOIN wordbooks b2 ON b2.id = e.wordbook_id
             WHERE b2.user_id = u.id) AS entry_count,
           (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id = u.id) AS last_login_at
      FROM users u
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY u.id DESC
     LIMIT ?`

  const rows = db.prepare(sql).all(...params, limit)

  return {
    status: 200,
    body: {
      /* 站长是谁：前端据此把唯一站主那一行标出来（用库里的真实写法，大小写可能与配置不同） */
      owner: ownerRow()?.username ?? OWNER_USERNAME,
      items: rows.map((r) => {
        const pub = toPublicUser(r)
        return {
          // 注意：**不带 email**（见文件头说明），后台列表够用就行
          id: pub.id,
          username: pub.username,
          displayName: pub.displayName,
          avatar: pub.avatar,
          role: pub.role,
          createdAt: pub.createdAt,
          bookCount: Number(r.book_count ?? 0),
          entryCount: Number(r.entry_count ?? 0),
          lastLoginAt: r.last_login_at ?? null,
        }
      }),
    },
  }
}

/**
 * PUT /api/admin/users/:id/role { role: 'user' | 'admin' } —— 提/降权。
 *
 * 现在是**唯一站长**（OWNER_USERNAME）：
 *   1. 站长本人的角色不能改 —— 改了就没人能进后台，而且"唯一"也就不成立了；
 *   2. 谁都不能被提成 admin —— 本站永远只有一个站主；
 *   3. 普通用户之间改（user→user）直接返回 changed:false，不算错。
 * 保留"不能改自己"这道判断，是为了以后真需要移交时不用重写。
 */
export function setUserRole({ user, params, body }) {
  requireAdmin(user)
  const id = Number(params.id)
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'NOT_FOUND', '用户不存在')
  if (id === user.id) throw badRequest('不能修改自己的角色（本站站长为唯一账号，不支持移交）', 'CANNOT_CHANGE_SELF')

  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id)
  if (!target) throw new HttpError(404, 'NOT_FOUND', '用户不存在')

  const role = String(body?.role ?? '')
  if (role !== 'user' && role !== 'admin') throw badRequest("role 只能是 user / admin", 'BAD_ROLE')

  // 站长是钉死的：既不能被降，也不能有第二个
  if (isOwner(target)) {
    throw badRequest(`站长（${OWNER_USERNAME}）的角色不能改`, 'OWNER_IMMUTABLE')
  }
  if (role === 'admin') {
    throw badRequest(`本站只有 ${OWNER_USERNAME} 一个站长，不能加别的站主`, 'OWNER_ONLY')
  }
  if (target.role === role) return { status: 200, body: { ok: true, changed: false, role } }

  if (role === 'user') {
    const admins = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get()?.n ?? 0
    if (admins <= 1) throw badRequest('至少要留一个站主', 'LAST_ADMIN')
  }

  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id)
  return { status: 200, body: { ok: true, changed: true, role } }
}

/** GET /api/admin/wordbooks?q=&visibility=&review=&limit= —— 全部词本（含私有的） */
export function listBooks({ user, url }) {
  requireAdmin(user)
  const q = String(url.searchParams.get('q') ?? '').trim()
  const visibility = String(url.searchParams.get('visibility') ?? '')
  const review = String(url.searchParams.get('review') ?? '')
  const limit = pageLimit(url.searchParams.get('limit'))

  const where = []
  const params = []
  if (q) {
    where.push(`(b.name LIKE ? ESCAPE '\\'
                 OR COALESCE(b.public_title, '') LIKE ? ESCAPE '\\'
                 OR COALESCE(u.username, '') LIKE ? ESCAPE '\\'
                 OR COALESCE(u.display_name, '') LIKE ? ESCAPE '\\')`)
    params.push(likePattern(q), likePattern(q), likePattern(q), likePattern(q))
  }
  if (['private', 'unlisted', 'public', 'hidden'].includes(visibility)) {
    where.push('b.visibility = ?')
    params.push(visibility)
  }
  if (['none', 'pending', 'approved', 'rejected'].includes(review)) {
    where.push('b.review_status = ?')
    params.push(review)
  }

  const sql = `
    SELECT b.*, u.id AS owner_id, u.username AS owner_username,
           u.display_name AS owner_display_name, u.avatar AS owner_avatar,
           (SELECT COUNT(*) FROM wordbook_entries e WHERE e.wordbook_id = b.id) AS entry_count,
           (SELECT COUNT(*) FROM wordbook_entries e
             WHERE e.wordbook_id = b.id AND TRIM(COALESCE(e.note, '')) <> '') AS note_count
      FROM wordbooks b
      JOIN users u ON u.id = b.user_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY b.updated_at DESC
     LIMIT ?`

  const rows = db.prepare(sql).all(...params, limit)

  return {
    status: 200,
    body: {
      items: rows.map((r) => ({
        book: toWordbook(r),
        author: {
          id: r.owner_id,
          username: r.owner_username,
          displayName: r.owner_display_name || r.owner_username,
          avatar: r.owner_avatar ?? null,
        },
        noteCount: Number(r.note_count ?? 0),
      })),
    },
  }
}

/**
 * GET /api/admin/grammar/books?q=&visibility=&review=&limit= —— 全部语法册。
 *
 * 和「公开内容审核」的分工：那边只管 review_status <> 'none' 的待审/已审内容，
 * 这里和词本管理同构 —— 全站通看（含内置库和作者自己都没公开的），只读不删。
 * 内置库 user_id 为 NULL，所以必须 LEFT JOIN；作者列给"内置语法库"
 * （不能编一个 id=0 的作者去点进用户详情，前端据此不渲染头像）。
 */
export function listGrammarBooks({ user, url }) {
  requireAdmin(user)
  const q = String(url.searchParams.get('q') ?? '').trim()
  const visibility = String(url.searchParams.get('visibility') ?? '')
  const review = String(url.searchParams.get('review') ?? '')
  const limit = pageLimit(url.searchParams.get('limit'))

  const where = []
  const params = []
  if (q) {
    where.push(`(b.name LIKE ? ESCAPE '\\'
                 OR COALESCE(b.public_title, '') LIKE ? ESCAPE '\\'
                 OR COALESCE(u.username, '') LIKE ? ESCAPE '\\'
                 OR COALESCE(u.display_name, '') LIKE ? ESCAPE '\\')`)
    params.push(likePattern(q), likePattern(q), likePattern(q), likePattern(q))
  }
  if (['private', 'unlisted', 'public', 'hidden'].includes(visibility)) {
    where.push('b.visibility = ?')
    params.push(visibility)
  }
  if (['none', 'pending', 'approved', 'rejected'].includes(review)) {
    where.push('b.review_status = ?')
    params.push(review)
  }

  /* 别用 owner_* 这组别名：toGrammarBook 看到 row.owner_id 就会把 author 塞进 book 里，
     而这里作者是列表行的一部分，重复一份反而让前端两处口径不一致 */
  const sql = `
    SELECT b.*, u.id AS author_id, u.username AS author_username,
           u.display_name AS author_display_name, u.avatar AS author_avatar,
           (SELECT COUNT(*) FROM grammar_entries e WHERE e.book_id = b.id) AS entry_count
      FROM grammar_books b
      LEFT JOIN users u ON u.id = b.user_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY b.updated_at DESC
     LIMIT ?`

  const rows = db.prepare(sql).all(...params, limit)

  return {
    status: 200,
    body: {
      items: rows.map((r) => ({
        book: toGrammarBook(r),
        author:
          r.author_id === null
            ? { id: 0, username: '', displayName: '内置语法库', avatar: null }
            : {
                id: r.author_id,
                username: r.author_username,
                displayName: r.author_display_name || r.author_username,
                avatar: r.author_avatar ?? null,
              },
      })),
    },
  }
}

/**
 * GET /api/admin/courses?q=&visibility=&review=&limit=
 * 全站课程总览（含官方课）。审核动作仍走 /api/admin/reviews（kind=course），
 * 这里只负责"看得到 + 能下架"，避免两处各写一套裁决。
 */
export function listCourses({ user, url }) {
  requireAdmin(user)
  const q = String(url.searchParams.get('q') ?? '').trim()
  const visibility = String(url.searchParams.get('visibility') ?? '')
  const review = String(url.searchParams.get('review') ?? '')
  const limit = pageLimit(url.searchParams.get('limit'))

  const where = []
  const params = []
  if (q) {
    where.push(`(b.title LIKE ? ESCAPE '\\'
                 OR COALESCE(b.title_mn, '') LIKE ? ESCAPE '\\'
                 OR COALESCE(b.published_title, '') LIKE ? ESCAPE '\\'
                 OR COALESCE(u.username, '') LIKE ? ESCAPE '\\'
                 OR COALESCE(u.display_name, '') LIKE ? ESCAPE '\\')`)
    params.push(likePattern(q), likePattern(q), likePattern(q), likePattern(q), likePattern(q))
  }
  if (['private', 'unlisted', 'public', 'hidden'].includes(visibility)) {
    where.push('b.visibility = ?')
    params.push(visibility)
  }
  if (['none', 'pending', 'approved', 'rejected'].includes(review)) {
    where.push('b.review_status = ?')
    params.push(review)
  }

  /* 作者字段单独用 author_*：toCourseBook 看到 owner_id 才会塞 author，
     这里由列表行自己给，避免两处口径 */
  const rows = db
    .prepare(
      `SELECT b.*, u.id AS author_id, u.username AS author_username,
              u.display_name AS author_display_name, u.avatar AS author_avatar
         FROM course_books b
         LEFT JOIN users u ON u.id = b.user_id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY b.updated_at DESC
        LIMIT ?`
    )
    .all(...params, limit)

  return {
    status: 200,
    body: {
      items: rows.map((r) => ({
        book: toCourseBook(r),
        author:
          r.author_id === null
            ? { id: 0, username: '', displayName: '官方课程', avatar: null }
            : {
                id: r.author_id,
                username: r.author_username,
                displayName: r.author_display_name || r.author_username,
                avatar: r.author_avatar ?? null,
              },
      })),
    },
  }
}

/**
 * POST /api/admin/courses/:id/promote —— 把一册普通课程收编为官方课程（P3）。
 *
 * 为什么是"就地改"而不是"复制一份"：复制会在公共列表里留下两份同名课，
 * 站主还得再让人撤一版。
 *
 *   收编：is_system=1，作者置空（官方课没有作者），直接用当前线上那一版当官方版；
 *         没有线上版就用草稿（等于"我把这册定成官方教材"）。收编后不占作者配额。
 *   撤销：is_system=0，作者改回操作者自己 —— 官方课没有作者了，
 *         直接还给原作者的语义在这里没法保证（可能已经换人改过），
 *         所以明确交给站长，之后由站长决定删除或转交。
 *
 * body: { demote?: boolean }
 */
export function promoteCourse({ user, params, body }) {
  const id = Number(params.id)
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'NOT_FOUND', '课程不存在')
  const row = db.prepare('SELECT * FROM course_books WHERE id = ?').get(id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '课程不存在')

  const ts = nowIso()

  if (body?.demote) {
    if (row.is_system !== 1) throw badRequest('这册不是官方课程', 'NOT_SYSTEM')
    db.prepare('UPDATE course_books SET is_system = 0, user_id = ?, updated_at = ? WHERE id = ?').run(user.id, ts, id)
    const back = db.prepare('SELECT * FROM course_books WHERE id = ?').get(id)
    return { status: 200, body: { book: toCourseBook(back) } }
  }

  const payload = row.published_payload ?? row.draft_payload
  if (!payload) throw badRequest('这册课程还没有内容', 'EMPTY_COURSE')

  db.prepare(
    `UPDATE course_books
        SET is_system = 1, user_id = NULL, visibility = 'public', review_status = 'approved',
            review_note = NULL, reviewed_at = ?, reviewed_by = ?,
            pending_payload = NULL, pending_revision = NULL, submitted_at = NULL,
            published_payload = ?, published_revision = revision,
            published_title = title, published_description = description,
            published_at = COALESCE(published_at, ?), updated_at = ?
      WHERE id = ?`
  ).run(ts, user.id, payload, ts, ts, id)

  try {
    reindexCourse(id, payload)
  } catch (err) {
    console.error('[course-index] promote reindex failed', id, err)
  }
  const fresh = db.prepare('SELECT * FROM course_books WHERE id = ?').get(id)
  return { status: 200, body: { book: toCourseBook(fresh) } }
}
