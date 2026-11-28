/**
 * 直播互动 REST 接口（P6）。实时那部分（弹幕推送、在线人数）在 live.mjs 的 WS 里。
 *
 * 所有数据都来自本站：用户表、学习记录（算等级）、SQLite 互动表。
 * 电视台那边的真实收视人数我们拿不到，也不假装拿得到。
 */
import { db, isAdmin, nowIso } from '../db.mjs'
import { badRequest, HttpError } from '../http.mjs'
import {
  validChannel,
  levelOf,
  onlineCount,
  settingsFor,
  saveSettings,
  issueTicket,
  createDanmaku,
  LIVE_SETTINGS_DEFAULTS,
  setUserPresence,
} from '../live.mjs'

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const REASONS = new Set(['vulgar', 'fraud', 'flame'])
const REPORT_STATUSES = new Set(['open', 'handled', 'dismissed'])

function channelOf(url) {
  const channel = String(url?.searchParams?.get('channel') ?? '')
  if (!validChannel(channel)) throw badRequest('频道不对')
  return channel
}

function requireUser(user) {
  if (!user) throw new HttpError(401, 'UNAUTHORIZED', '登录后才能互动')
  return user
}

function danmakuRows(channel, limit = 80) {
  return db
    .prepare(
      `SELECT d.id, d.body, d.anonymous, d.level, d.created_at,
              COALESCE(u.display_name, u.username, '观众') AS name
         FROM live_danmaku d LEFT JOIN users u ON u.id = d.user_id
        WHERE d.channel = ? ORDER BY d.id DESC LIMIT ?`
    )
    .all(channel, limit)
    .map((r) => ({
      id: r.id,
      body: r.body,
      anonymous: Boolean(r.anonymous),
      level: r.level,
      name: r.anonymous ? '匿名' : r.name,
      createdAt: r.created_at,
    }))
    .reverse()
}

function commentRows(channel, viewerId) {
  return db
    .prepare(
      `SELECT c.id, c.body, c.created_at, c.user_id,
              COALESCE(u.display_name, u.username, '观众') AS name,
              (SELECT COUNT(*) FROM live_reports r
                WHERE r.target_type='comment' AND r.target_id=c.id AND r.reporter_id=?) AS reported
         FROM live_comments c LEFT JOIN users u ON u.id = c.user_id
        WHERE c.channel = ? AND c.deleted = 0 ORDER BY c.id DESC LIMIT 30`
    )
    .all(viewerId ?? 0, channel)
    .map((r) => ({
      id: r.id,
      body: r.body,
      name: r.name,
      createdAt: r.created_at,
      mine: viewerId ? r.user_id === viewerId : false,
      reported: Boolean(r.reported),
    }))
    .reverse()
}

/** 一次拿齐播放器需要的本站数据，少一次往返就少一次白屏 */
export function state({ user, url }) {
  const channel = channelOf(url)
  const uid = user?.id ?? null
  const likes = db.prepare('SELECT COUNT(*) AS n FROM live_likes WHERE channel = ?').get(channel).n
  const favorite = uid
    ? Boolean(db.prepare('SELECT 1 FROM live_favorites WHERE channel=? AND user_id=?').get(channel, uid))
    : false
  const liked = uid ? Boolean(db.prepare('SELECT 1 FROM live_likes WHERE channel=? AND user_id=?').get(channel, uid)) : false
  const history = uid
    ? db.prepare('SELECT seconds, visits, last_at FROM live_history WHERE channel=? AND user_id=?').get(channel, uid)
    : null
  const marks = uid
    ? db
        .prepare('SELECT id, label, at_seconds, created_at FROM live_marks WHERE channel=? AND user_id=? ORDER BY id DESC LIMIT 30')
        .all(channel, uid)
        .map((m) => ({ id: m.id, label: m.label, atSeconds: m.at_seconds, createdAt: m.created_at }))
        .reverse()
    : []
  return {
    channel,
    online: onlineCount(channel),
    likes,
    liked,
    favorite,
    history: history ?? { seconds: 0, visits: 0, last_at: null },
    marks,
    danmaku: danmakuRows(channel),
    comments: commentRows(channel, uid),
    settings: settingsFor(uid),
    level: uid ? levelOf(uid) : 1,
    loggedIn: Boolean(uid),
  }
}

export function ticket({ user }) {
  const u = requireUser(user)
  return { ticket: issueTicket(u.id), expiresIn: 60 }
}

export function settings({ user }) {
  if (!user) return { settings: { ...LIVE_SETTINGS_DEFAULTS } }
  return { settings: settingsFor(user.id) }
}

export function updateSettings({ user, body }) {
  const u = requireUser(user)
  const before = settingsFor(u.id)
  const next = saveSettings(u.id, body)
  if (before.hideOnline !== next.hideOnline) setUserPresence(u.id, !next.hideOnline)
  return { settings: next }
}

export function postDanmaku({ user, body }) {
  const u = requireUser(user)
  const channel = text(body.channel, 48)
  if (!validChannel(channel)) throw badRequest('频道不对')
  const item = createDanmaku(u.id, channel, body.body, body.anonymous)
  if (!item) throw badRequest('弹幕是空的，或者发得太快了（每 5 秒最多 3 条）')
  return { item }
}

export function postComment({ user, body }) {
  const u = requireUser(user)
  const channel = text(body.channel, 48)
  const content = text(body.body, 500)
  if (!validChannel(channel)) throw badRequest('频道不对')
  if (!content) throw badRequest('评论不能是空的')
  const result = db
    .prepare('INSERT INTO live_comments (channel, user_id, body, created_at) VALUES (?, ?, ?, ?)')
    .run(channel, u.id, content, nowIso())
  return {
    comment: {
      id: Number(result.lastInsertRowid),
      body: content,
      name: String(u.display_name || u.username || '观众'),
      createdAt: nowIso(),
      mine: true,
      reported: false,
    },
  }
}

export function deleteComment({ user, params }) {
  const u = requireUser(user)
  const id = Number(params.id)
  const row = db.prepare('SELECT user_id FROM live_comments WHERE id = ?').get(id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '评论不存在')
  if (row.user_id !== u.id && !isAdmin(u)) throw new HttpError(403, 'FORBIDDEN', '只能删自己的评论')
  db.prepare('UPDATE live_comments SET deleted = 1 WHERE id = ?').run(id)
  return { status: 204 }
}

export function like({ user, body }) {
  const u = requireUser(user)
  const channel = text(body.channel, 48)
  if (!validChannel(channel)) throw badRequest('频道不对')
  db.prepare('INSERT OR IGNORE INTO live_likes (channel, user_id, created_at) VALUES (?, ?, ?)').run(
    channel,
    u.id,
    nowIso()
  )
  return { likes: db.prepare('SELECT COUNT(*) AS n FROM live_likes WHERE channel = ?').get(channel).n, liked: true }
}

export function unlike({ user, body }) {
  const u = requireUser(user)
  const channel = text(body.channel, 48)
  if (!validChannel(channel)) throw badRequest('频道不对')
  db.prepare('DELETE FROM live_likes WHERE channel=? AND user_id=?').run(channel, u.id)
  return { likes: db.prepare('SELECT COUNT(*) AS n FROM live_likes WHERE channel = ?').get(channel).n, liked: false }
}

export function favorite({ user, body }) {
  const u = requireUser(user)
  const channel = text(body.channel, 48)
  if (!validChannel(channel)) throw badRequest('频道不对')
  db.prepare('INSERT OR IGNORE INTO live_favorites (channel, user_id, created_at) VALUES (?, ?, ?)').run(
    channel,
    u.id,
    nowIso()
  )
  return { favorite: true }
}

export function unfavorite({ user, body }) {
  const u = requireUser(user)
  const channel = text(body.channel, 48)
  if (!validChannel(channel)) throw badRequest('频道不对')
  db.prepare('DELETE FROM live_favorites WHERE channel=? AND user_id=?').run(channel, u.id)
  return { favorite: false }
}

/** 观看时长：前端每 15 秒报一次，单次最多记 30 秒（防止页面后台挂着刷时长） */
export function watch({ user, body }) {
  const u = requireUser(user)
  const channel = text(body.channel, 48)
  const seconds = Math.min(30, Math.max(0, Math.round(Number(body.seconds) || 0)))
  const first = body.first === true ? 1 : 0
  if (!validChannel(channel) || seconds <= 0) throw badRequest('参数不对')
  db.prepare(
    `INSERT INTO live_history (channel, user_id, seconds, visits, last_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(channel, user_id) DO UPDATE SET
       seconds = live_history.seconds + excluded.seconds,
       visits  = live_history.visits + excluded.visits,
       last_at = excluded.last_at`
  ).run(channel, u.id, seconds, first, nowIso())
  return { ok: true }
}

export function addMark({ user, body }) {
  const u = requireUser(user)
  const channel = text(body.channel, 48)
  const label = text(body.label, 120) || '标记'
  const at = Math.max(0, Math.round(Number(body.atSeconds) || 0))
  if (!validChannel(channel)) throw badRequest('频道不对')
  const result = db
    .prepare('INSERT INTO live_marks (channel, user_id, label, at_seconds, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(channel, u.id, label, at, nowIso())
  return { mark: { id: Number(result.lastInsertRowid), label, atSeconds: at, createdAt: nowIso() } }
}

export function removeMark({ user, params }) {
  const u = requireUser(user)
  db.prepare('DELETE FROM live_marks WHERE id=? AND user_id=?').run(Number(params.id), u.id)
  return { status: 204 }
}

export function report({ user, body }) {
  const u = requireUser(user)
  const channel = text(body.channel, 48)
  const targetType = ['danmaku', 'comment', 'channel'].includes(body.targetType) ? body.targetType : 'channel'
  if (!validChannel(channel) || !REASONS.has(body.reason)) throw badRequest('举报理由不对')
  const targetId = Number(body.targetId) || null
  const detail = text(body.detail, 300)
  /* 同一目标同一理由只留一条，避免刷屏 */
  const dup = db
    .prepare(
      `SELECT id FROM live_reports WHERE reporter_id=? AND channel=? AND target_type=?
        AND target_id IS ? AND reason=? ORDER BY id DESC LIMIT 1`
    )
    .get(u.id, channel, targetType, targetId, body.reason)
  if (dup) return { id: dup.id, duplicated: true }
  const result = db
    .prepare(
      `INSERT INTO live_reports (channel, target_type, target_id, reporter_id, reason, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(channel, targetType, targetId, u.id, body.reason, detail, nowIso())
  return { id: Number(result.lastInsertRowid), duplicated: false }
}

/** 跨设备同步：历史 / 收藏 / 标记，全是账号维度 */
export function mine({ user }) {
  const u = requireUser(user)
  return {
    history: db
      .prepare('SELECT channel, seconds, visits, last_at FROM live_history WHERE user_id=? ORDER BY last_at DESC LIMIT 50')
      .all(u.id),
    favorites: db
      .prepare('SELECT channel, created_at FROM live_favorites WHERE user_id=? ORDER BY created_at DESC')
      .all(u.id),
    marks: db
      .prepare('SELECT channel, label, at_seconds, created_at FROM live_marks WHERE user_id=? ORDER BY id DESC LIMIT 100')
      .all(u.id),
  }
}

export function adminReports({ user, url }) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能看举报')
  const status = String(url.searchParams.get('status') ?? 'open')
  if (!REPORT_STATUSES.has(status)) throw badRequest('状态不对')
  return {
    reports: db
      .prepare(
        `SELECT r.*, u.username AS reporter, h.username AS handler
           FROM live_reports r
           LEFT JOIN users u ON u.id = r.reporter_id
           LEFT JOIN users h ON h.id = r.handler_id
          WHERE r.status = ? ORDER BY r.id DESC LIMIT 200`
      )
      .all(status),
  }
}

export function decideReport({ user, body, params }) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能处理举报')
  const id = Number(params?.id ?? body.id)
  const status = String(body.status ?? '')
  if (!REPORT_STATUSES.has(status) || status === 'open') throw badRequest('处理结果不对')
  db.prepare('UPDATE live_reports SET status=?, handled_at=?, handler_id=? WHERE id=?').run(
    status,
    nowIso(),
    user.id,
    id
  )
  return { ok: true }
}
