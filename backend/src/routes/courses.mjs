/**
 * 课程（P4.31）—— 私人课程 + 发布，见 课程公开设计.md。
 *
 *   GET    /api/courses                          我的 + 官方（册级元数据，不含 payload）
 *   POST   /api/courses                          上云新建 { title, payload }
 *   GET    /api/courses/:id                      取整份 draft_payload + revision（拉取用）
 *   PATCH  /api/courses/:id                      改元数据 / 整份 payload（带 baseRevision 乐观锁）
 *   DELETE /api/courses/:id                      删（官方课程不可删）
 *   POST   /api/courses/:id/publish              private 撤回 / unlisted 立即快照 / public 送审
 *   POST   /api/courses/:id/share                分享码（幂等）
 *   POST   /api/courses/:id/share/reset          换码
 *   GET    /api/courses/:id/progress             我的学习进度（P3，跨设备续学）
 *   PUT    /api/courses/:id/progress             整份覆盖进度
 *
 * 和 wordbooks / grammar 的关键差别（都不是随手为之）：
 *   1. 内容整份存 JSON，不拆条目表 —— 课程是嵌套文档，拆表后读写都要 join + 拼装，
 *      且审核与快照天然是整份。代价是不能按课检索，那是以后另建派生索引的事。
 *   2. 发布是"生成快照"而不是"改可见性就生效" —— 教材不能因为作者改一版就整册下线，
 *      而且审核的那份必须等于线上的那份。所以 public 走 pending_payload → published_payload，
 *      unlisted 则直接把草稿快照过去（不审核）。
 *   3. 同步是整份覆盖 + revision 乐观锁，没有字段级合并。
 */
import { randomInt } from 'node:crypto'
import { db, isAdmin, nowIso, parseJson, toCourseBook } from '../db.mjs'
import { badRequest, conflict, HttpError } from '../http.mjs'
import {
  MAX_COURSE_BOOKS,
  normalizeCourse,
  parseCourse,
  stringifyCourse,
} from '../lib/coursePayload.mjs'
import { archiveSubmission } from '../audit.mjs'
import { clearCourseIndex, reindexCourse } from '../lib/courseIndex.mjs'

const MAX_TITLE = 80
const MAX_DESC = 400

const asText = (v) => (typeof v === 'string' ? v : '')

/**
 * 取课程并鉴权。
 *   write=false：官方课程人人可读；普通课程只给作者
 *   write=true ：官方课程只给站主；普通课程只给作者
 * 越权一律 404（不泄露"存在但不属于你"），和词本/语法册一致。
 */
function ownCourse(user, rawId, { write = false } = {}) {
  const id = Number(rawId)
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'NOT_FOUND', '课程不存在')
  const row = db.prepare('SELECT * FROM course_books WHERE id = ?').get(id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '课程不存在')

  if (row.is_system === 1) {
    if (write && !isAdmin(user)) {
      throw new HttpError(403, 'FORBIDDEN', '官方课程只有站主能改；想改就收藏一份自己的副本')
    }
    return row
  }
  if (row.user_id !== user.id) throw new HttpError(404, 'NOT_FOUND', '课程不存在')
  return row
}

/** 我的课程数量（不含官方、不含收到的副本？都算 —— 副本也是我的） */
function quotaLeft(userId) {
  const n =
    db.prepare('SELECT COUNT(*) AS n FROM course_books WHERE user_id = ? AND is_system = 0').get(userId)?.n ?? 0
  return MAX_COURSE_BOOKS - n
}

const COURSE_SELECT = `
  SELECT b.*,
         (SELECT 1) AS _self,
         u.id AS owner_id, u.username AS owner_username,
         u.display_name AS owner_display_name, u.avatar AS owner_avatar
    FROM course_books b
    LEFT JOIN users u ON u.id = b.user_id`

/** GET /api/courses —— 官方课排最前，然后最近改过的自己的 */
export function listCourses({ user }) {
  const rows = db
    .prepare(
      `${COURSE_SELECT}
        WHERE b.is_system = 1 OR b.user_id = ?
        ORDER BY b.is_system DESC, b.updated_at DESC`
    )
    .all(user.id)
  return {
    status: 200,
    body: {
      items: rows.map(toCourseBook),
      quota: { max: MAX_COURSE_BOOKS, used: MAX_COURSE_BOOKS - quotaLeft(user.id) },
    },
  }
}

/** POST /api/courses —— 把本机一册传上云（或新建空架） */
export function createCourse({ user, body }) {
  if (quotaLeft(user.id) <= 0) {
    throw badRequest(`最多存 ${MAX_COURSE_BOOKS} 册课程，先删一册再上传`, 'QUOTA_EXCEEDED')
  }
  const { book, stats } = normalizeCourse(body?.payload)
  const payload = stringifyCourse(book)
  const ts = nowIso()
  const info = db
    .prepare(
      `INSERT INTO course_books
         (user_id, is_system, title, title_mn, description, stage, volume_no,
          draft_payload, revision, lesson_count, word_count,
          visibility, review_status, created_at, updated_at)
       VALUES (?, 0, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'private', 'none', ?, ?)`
    )
    .run(
      user.id,
      book.title,
      book.titleMn || null,
      book.description || null,
      book.stage || null,
      book.volumeNo,
      payload,
      stats.lessons,
      stats.words,
      ts,
      ts
    )
  const row = db.prepare('SELECT * FROM course_books WHERE id = ?').get(Number(info.lastInsertRowid))
  return { status: 201, body: { book: toCourseBook(row), payload: book } }
}

/** GET /api/courses/:id —— 整份草稿（拉取/预览用） */
export function getCourse({ user, params }) {
  const row = ownCourse(user, params.id)
  const payload = parseCourse(row.draft_payload)
  if (!payload) throw new HttpError(500, 'CORRUPT_PAYLOAD', '这册课程的正文损坏了，请联系站主')
  return { status: 200, body: { book: toCourseBook(row), payload } }
}

/**
 * PATCH /api/courses/:id
 * body: { baseRevision?, title?, description?, stage?, volumeNo?, payload? }
 *
 * 乐观锁：带了 baseRevision 且和库里不一致 → 409，并把云端现状返回给前端，
 * 让用户自己选"用本机覆盖"还是"拉云端覆盖"。任何一次写都让 revision +1，
 * 这样"元数据改了"也能被另一台设备感知到。
 */
export function updateCourse({ user, params, body }) {
  const row = ownCourse(user, params.id, { write: true })
  if (row.is_system === 1) throw badRequest('官方课程不能这样改', 'SYSTEM_COURSE')

  if (body?.baseRevision !== undefined && Number(body.baseRevision) !== Number(row.revision)) {
    throw conflict('云端已经有新版本了，先决定用哪一边', 'REVISION_CONFLICT')
  }

  const patch = {}
  if (body?.payload !== undefined) {
    const { book, stats } = normalizeCourse(body.payload)
    patch.draft_payload = stringifyCourse(book)
    patch.title = book.title
    patch.title_mn = book.titleMn || null
    patch.description = book.description || null
    patch.stage = book.stage || null
    patch.volume_no = book.volumeNo
    patch.lesson_count = stats.lessons
    patch.word_count = stats.words
  } else {
    /* 只改元数据（不改正文）：标题这类字段直接覆盖，正文保持不动 */
    if (body?.title !== undefined) {
      const title = asText(body.title).trim().slice(0, MAX_TITLE)
      if (!title) throw badRequest('课程标题不能为空', 'EMPTY_TITLE')
      patch.title = title
    }
    if (body?.description !== undefined) patch.description = asText(body.description).trim().slice(0, MAX_DESC) || null
  }

  if (Object.keys(patch).length === 0) {
    return { status: 200, body: { book: toCourseBook(row), payload: parseCourse(row.draft_payload) } }
  }

  /* 正文变了 → 已过审/待审的公开版不受影响（快照隔离），但要提醒作者"线上还是旧版"。
     这里不把 review_status 打回 pending：草稿改动不等于要重新提交，
     作者点「发布」时才会生成新快照。 */
  const keys = Object.keys(patch)
  const ts = nowIso()
  db.prepare(
    `UPDATE course_books SET ${keys.map((k) => `${k} = ?`).join(', ')}, revision = revision + 1, updated_at = ? WHERE id = ?`
  ).run(...keys.map((k) => patch[k]), ts, row.id)

  const fresh = db.prepare('SELECT * FROM course_books WHERE id = ?').get(row.id)
  return {
    status: 200,
    body: { book: toCourseBook(fresh), payload: parseCourse(fresh.draft_payload) },
  }
}

/** DELETE /api/courses/:id */
export function deleteCourse({ user, params }) {
  const row = ownCourse(user, params.id, { write: true })
  if (row.is_system === 1) throw badRequest('官方课程不能删', 'SYSTEM_COURSE')
  db.prepare('DELETE FROM course_books WHERE id = ?').run(row.id)
  return { status: 200, body: { ok: true } }
}

/* ── 发布 ─────────────────────────────────────────────────────── */

const VISIBILITIES = new Set(['private', 'unlisted', 'public'])

/**
 * POST /api/courses/:id/publish { visibility }
 *
 * private  ：撤回。已发布的快照留着（下次再公开不用重新审核？不 —— 重新走 public 仍要审），
 *            但可见性判断先看 visibility，所以线上立刻消失。
 * unlisted ：链接可见，不审核，直接把当前草稿快照成对外版本。
 * public   ：提交审核，草稿复制进 pending_payload；旧的 published_payload 继续对外，
 *            审核期间不会断档。
 */
export function publishCourse({ user, params, body }) {
  const row = ownCourse(user, params.id, { write: true })

  const visibility = String(body?.visibility ?? 'public')
  if (!VISIBILITIES.has(visibility)) throw badRequest('可见性只能是 private / unlisted / public', 'BAD_VISIBILITY')

  const ts = nowIso()

  /* 官方课程（is_system=1）走另一条路（P3）：
     它本来就是公开的，没有作者可审，所以站主点「发布」= 直接把草稿拍成线上版。
     改私有/链接可见对官方课没有意义，直接拒。 */
  if (row.is_system === 1) {
    if (visibility !== 'public') throw badRequest('官方课程只有"公开"这一档', 'SYSTEM_COURSE')
    db.prepare(
      `UPDATE course_books
          SET visibility = 'public', review_status = 'approved', review_note = NULL,
              reviewed_at = ?, reviewed_by = ?, submitted_at = NULL,
              pending_payload = NULL, pending_revision = NULL,
              published_payload = draft_payload, published_revision = revision,
              published_title = title, published_description = description,
              published_at = ?, updated_at = ?
        WHERE id = ?`
    ).run(ts, user.id, ts, ts, row.id)
    const fresh = db.prepare('SELECT * FROM course_books WHERE id = ?').get(row.id)
    try {
      reindexCourse(row.id, fresh.published_payload)
    } catch (err) {
      console.error('[course-index] official reindex failed', row.id, err)
    }
    return { status: 200, body: { book: toCourseBook(fresh) } }
  }

  if (visibility === 'private') {
    db.prepare(
      `UPDATE course_books
          SET visibility = 'private', review_status = 'none', review_note = NULL,
              reviewed_at = NULL, reviewed_by = NULL, submitted_at = NULL,
              pending_payload = NULL, pending_revision = NULL, updated_at = ?
        WHERE id = ?`
    ).run(ts, row.id)
    /* 撤回 = 线上没这册了，检索里也不该再出现（published_payload 留着给"恢复"用） */
    try {
      clearCourseIndex(row.id)
    } catch (err) {
      console.error('[course-index] clear failed', row.id, err)
    }
    return { status: 200, body: { book: toCourseBook(db.prepare('SELECT * FROM course_books WHERE id = ?').get(row.id)) } }
  }

  /* 空课不值得公开：公共列表会全是空壳 */
  const lessonCount = db.prepare('SELECT lesson_count AS n FROM course_books WHERE id = ?').get(row.id)?.n ?? 0
  if (lessonCount <= 0) throw badRequest('这册课程还没有课，先编一课再公开', 'EMPTY_COURSE')

  if (visibility === 'unlisted') {
    db.prepare(
      `UPDATE course_books
          SET visibility = 'unlisted', review_status = 'none', review_note = NULL,
              reviewed_at = NULL, reviewed_by = NULL, submitted_at = NULL,
              pending_payload = NULL, pending_revision = NULL,
              published_payload = draft_payload, published_revision = revision,
              published_title = title, published_description = description,
              published_at = ?, updated_at = ?
        WHERE id = ?`
    ).run(ts, ts, row.id)
  } else {
    db.prepare(
      `UPDATE course_books
          SET visibility = 'public', review_status = 'pending', review_note = NULL,
              reviewed_at = NULL, reviewed_by = NULL,
              pending_payload = draft_payload, pending_revision = revision, submitted_at = ?,
              updated_at = ?
        WHERE id = ?`
    ).run(ts, ts, row.id)

    /* 投稿存档（P4.28）：审核对象是那一刻的快照，和 pending_payload 一致 */
    const fresh = db.prepare('SELECT * FROM course_books WHERE id = ?').get(row.id)
    archiveSubmission({
      kind: 'course',
      refId: row.id,
      user,
      title: fresh?.title ?? null,
      payload: {
        title: fresh?.title ?? null,
        description: fresh?.description ?? null,
        stage: fresh?.stage ?? null,
        revision: fresh?.pending_revision ?? null,
        lessonCount: fresh?.lesson_count ?? 0,
        wordCount: fresh?.word_count ?? 0,
        /* 存档里放整份快照：将来争议时能证明"当时提交的是什么" */
        course: parseJson(fresh?.pending_payload, null),
      },
    })
  }

  const updated = db.prepare('SELECT * FROM course_books WHERE id = ?').get(row.id)
  /* 链接可见是立刻上线，所以立刻建索引；public 要等过审（admin decideReview 里建） */
  if (visibility === 'unlisted') {
    try {
      reindexCourse(row.id, updated.published_payload)
    } catch (err) {
      console.error('[course-index] reindex failed', row.id, err)
    }
  }
  return { status: 200, body: { book: toCourseBook(updated) } }
}

/* ── 分享码 ───────────────────────────────────────────────────── */

const SHARE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
const SHARE_CODE_LEN = 8

/** 全站唯一（词本 / 语法册 / 课程共用一个码空间，首页输码才好使） */
function uniqueShareCode() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let code = ''
    for (let i = 0; i < SHARE_CODE_LEN; i += 1) code += SHARE_ALPHABET[randomInt(SHARE_ALPHABET.length)]
    const taken =
      db.prepare('SELECT 1 FROM course_books WHERE share_code = ?').get(code) ||
      db.prepare('SELECT 1 FROM grammar_books WHERE share_code = ?').get(code) ||
      db.prepare('SELECT 1 FROM wordbooks WHERE share_code = ?').get(code)
    if (!taken) return code
  }
  throw new HttpError(500, 'SHARE_CODE_FAILED', '分享码生成失败，请重试')
}

/** POST /api/courses/:id/share */
export function ensureShareCode({ user, params }) {
  const row = ownCourse(user, params.id, { write: true })
  if (row.share_code) return { status: 200, body: { shareCode: row.share_code } }
  const code = uniqueShareCode()
  db.prepare('UPDATE course_books SET share_code = ? WHERE id = ?').run(code, row.id)
  return { status: 200, body: { shareCode: code } }
}

/** POST /api/courses/:id/share/reset */
export function resetShareCode({ user, params }) {
  const row = ownCourse(user, params.id, { write: true })
  const code = uniqueShareCode()
  db.prepare('UPDATE course_books SET share_code = ?, updated_at = ? WHERE id = ?').run(code, nowIso(), row.id)
  return { status: 200, body: { shareCode: code } }
}

/* ── 学习进度（P3）────────────────────────────────────────────────
   进度是"我学到哪儿"，和课程内容不是一份东西，所以不塞进 payload：
   · 作者改一版课程，学习者的进度不能跟着重置；
   · 同一册被 3 个人收藏，各自的进度互不相干；
   · 进度会频繁写（翻一课就写一次），混进 payload 会把 revision 顶得飞快，
     上云冲突全被进度制造出来。
   所以单独一张 course_progress，主键 (user, book, lesson_key)。

   合并策略：整份覆盖（本机为准）。不做逐条时间戳合并 —— 学习进度错一格
   没人会在意，为它写一套 CRDT 不值得；"我刚勾的那几个"永远是对的。 */

const MAX_PROGRESS_KEYS = 2000
const MAX_LESSON_KEY = 120

/** 能学 = 自己的课 / 官方课 / 已对外发布（含链接可见）的课 */
function learnableCourse(user, rawId) {
  const id = Number(rawId)
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'NOT_FOUND', '课程不存在')
  const row = db.prepare('SELECT * FROM course_books WHERE id = ?').get(id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '课程不存在')
  if (row.is_system === 1) return row
  if (row.user_id === user.id) return row
  if (row.visibility !== 'private' && row.visibility !== 'hidden' && row.published_payload) return row
  throw new HttpError(404, 'NOT_FOUND', '课程不存在')
}

function readProgressOf(userId, bookId) {
  const rows = db
    .prepare("SELECT lesson_key, updated_at FROM course_progress WHERE user_id = ? AND book_id = ? AND state = 'done'")
    .all(userId, bookId)
  const done = rows.map((r) => r.lesson_key)
  const updatedAt = rows.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), '')
  return { done, updatedAt }
}

/** GET /api/courses/:id/progress */
export function getCourseProgress({ user, params }) {
  const row = learnableCourse(user, params.id)
  const { done, updatedAt } = readProgressOf(user.id, row.id)
  return { status: 200, body: { bookId: row.id, done, updatedAt } }
}

/** PUT /api/courses/:id/progress —— 整份覆盖（本机为准） */
export function saveCourseProgress({ user, params, body }) {
  const row = learnableCourse(user, params.id)
  const raw = body?.done
  if (!Array.isArray(raw)) throw badRequest('BAD_PROGRESS', 'done 必须是字符串数组')
  const done = [
    ...new Set(
      raw
        .filter((k) => typeof k === 'string' && k.length > 0 && k.length <= MAX_LESSON_KEY)
        .slice(0, MAX_PROGRESS_KEYS)
    ),
  ]
  const ts = nowIso()
  const del = db.prepare('DELETE FROM course_progress WHERE user_id = ? AND book_id = ?')
  const ins = db.prepare(
    "INSERT INTO course_progress (user_id, book_id, lesson_key, state, updated_at) VALUES (?, ?, ?, 'done', ?)"
  )
  db.exec('BEGIN IMMEDIATE')
  try {
    del.run(user.id, row.id)
    for (const key of done) ins.run(user.id, row.id, key, ts)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return { status: 200, body: { bookId: row.id, done, updatedAt: ts } }
}
