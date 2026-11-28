/**
 * 问题反馈（P4.12）
 *
 *   POST   /api/feedback                提交（登录用户）
 *   GET    /api/feedback/mine           我提交过的 + 站长的答复
 *   GET    /api/admin/feedback          站主：全部反馈（可按状态/类型筛）
 *   POST   /api/admin/feedback/:id/reply 站主答复（答复即置为 replied）
 *   POST   /api/admin/feedback/:id/status 站主改状态（open / replied / closed）
 *
 * 为什么不做"工单线程"：这类站内反馈实际是"用户说一句、站长回一句"，
 * 一条 reply 就够；真正的来回沟通会走联系方式（contact 字段）。
 * 线程化要多两张表和一个消息列表，收益远不如把表单和答复做顺。
 */
import { db, isAdmin, nowIso, toFeedback, FEEDBACK_KINDS, FEEDBACK_STATUSES } from '../db.mjs'
import { badRequest, HttpError } from '../http.mjs'

const asText = (v) => (typeof v === 'string' ? v : '')
const text = (v, max) => asText(v).trim().slice(0, max)

const MAX_TITLE = 80
const MAX_BODY = 4000
const MAX_CONTACT = 120
const MAX_PAGE = 120
const MAX_REPLY = 2000
/** 每人每天最多提几条：够正常用，也挡得住刷屏 */
const DAILY_LIMIT = 10

const KIND_SET = new Set(FEEDBACK_KINDS)

/** 带上作者信息（LEFT JOIN：作者注销后 user_id 变 NULL，标题正文还能看） */
const SELECT_WITH_AUTHOR = `
  SELECT f.*, u.username AS author_username, u.display_name AS author_display_name, u.avatar AS author_avatar
    FROM feedback f
    LEFT JOIN users u ON u.id = f.user_id
`

/** POST /api/feedback */
export function createFeedback({ user, body }) {
  const kind = asText(body.kind) || 'other'
  if (!KIND_SET.has(kind)) throw badRequest('请选择反馈类型', 'BAD_KIND')

  const title = text(body.title, MAX_TITLE)
  if (!title) throw badRequest('写一句标题，方便站长快速知道是什么问题', 'EMPTY_TITLE')

  const content = text(body.body, MAX_BODY)
  if (content.length < 5) throw badRequest('正文太短了，写两句具体情况', 'TOO_SHORT')

  const dayStart = new Date()
  dayStart.setHours(0, 0, 0, 0)
  const todayCount =
    db
      .prepare('SELECT COUNT(*) AS n FROM feedback WHERE user_id = ? AND created_at >= ?')
      .get(user.id, dayStart.toISOString())?.n ?? 0
  if (todayCount >= DAILY_LIMIT) {
    throw new HttpError(429, 'FEEDBACK_DAILY_LIMIT', `一天最多提 ${DAILY_LIMIT} 条反馈，明天再来吧`)
  }

  const ts = nowIso()
  const info = db
    .prepare(
      `INSERT INTO feedback (user_id, kind, title, body, contact, page, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)`
    )
    .run(
      user.id,
      kind,
      title,
      content,
      text(body.contact, MAX_CONTACT) || null,
      text(body.page, MAX_PAGE) || null,
      ts,
      ts
    )

  const row = db.prepare(`${SELECT_WITH_AUTHOR} WHERE f.id = ?`).get(Number(info.lastInsertRowid))
  return { status: 201, body: { item: toFeedback(row) } }
}

/** GET /api/feedback/mine */
export function myFeedback({ user }) {
  const rows = db
    .prepare(`${SELECT_WITH_AUTHOR} WHERE f.user_id = ? ORDER BY f.created_at DESC LIMIT 100`)
    .all(user.id)
  return {
    status: 200,
    body: { items: rows.map(toFeedback), dailyLimit: DAILY_LIMIT },
  }
}

/** GET /api/admin/feedback?status=&kind=&q=&limit= */
export function listFeedback({ user, url }) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能看全部反馈')

  const where = []
  const args = []

  const status = asText(url.searchParams.get('status')).trim()
  if (status && FEEDBACK_STATUSES.includes(status)) {
    where.push('f.status = ?')
    args.push(status)
  }
  const kind = asText(url.searchParams.get('kind')).trim()
  if (kind && KIND_SET.has(kind)) {
    where.push('f.kind = ?')
    args.push(kind)
  }
  const q = asText(url.searchParams.get('q')).trim()
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`
    where.push("(f.title LIKE ? ESCAPE '\\' OR f.body LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')")
    args.push(like, like, like)
  }

  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 100, 1), 300)
  const rows = db
    .prepare(
      `${SELECT_WITH_AUTHOR}
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY CASE f.status WHEN 'open' THEN 0 WHEN 'replied' THEN 1 ELSE 2 END,
                 f.created_at DESC
        LIMIT ?`
    )
    .all(...args, limit)

  const counts = { open: 0, replied: 0, closed: 0 }
  for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM feedback GROUP BY status').all()) {
    if (counts[r.status] !== undefined) counts[r.status] = r.n
  }

  return { status: 200, body: { items: rows.map(toFeedback), counts } }
}

/** POST /api/admin/feedback/:id/reply */
export function replyFeedback({ user, params, body }) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能答复')
  const id = Number(params.id)
  const row = db.prepare('SELECT * FROM feedback WHERE id = ?').get(id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '这条反馈不存在')

  const reply = text(body.reply, MAX_REPLY)
  if (!reply) throw badRequest('答复不能为空', 'EMPTY_REPLY')

  db.prepare(
    `UPDATE feedback SET reply = ?, status = 'replied', replied_at = ?, replied_by = ?, updated_at = ? WHERE id = ?`
  ).run(reply, nowIso(), user.id, nowIso(), id)

  const fresh = db.prepare(`${SELECT_WITH_AUTHOR} WHERE f.id = ?`).get(id)
  return { status: 200, body: { item: toFeedback(fresh) } }
}

/** POST /api/admin/feedback/:id/status —— 关闭 / 重新打开 */
export function setFeedbackStatus({ user, params, body }) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能改状态')
  const id = Number(params.id)
  const row = db.prepare('SELECT * FROM feedback WHERE id = ?').get(id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '这条反馈不存在')

  const status = asText(body.status)
  if (!FEEDBACK_STATUSES.includes(status)) throw badRequest('状态只能是 open / replied / closed', 'BAD_STATUS')
  db.prepare('UPDATE feedback SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), id)

  const fresh = db.prepare(`${SELECT_WITH_AUTHOR} WHERE f.id = ?`).get(id)
  return { status: 200, body: { item: toFeedback(fresh) } }
}
