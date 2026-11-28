/**
 * 广播增强接口：自定义台 / 收藏分组 / 收听历史 / 偏好。
 *
 * 内置台仍由前端 entertainment.ts 提供（公开清单，改地址直接改文件 + 构建）。
 * 这里只存"用户自己的"东西：按 Bearer token 隔离，换设备登录就同步。
 */
import { db, nowIso } from '../db.mjs'
import { badRequest, HttpError } from '../http.mjs'

const KEY_RE = /^[a-zA-Z0-9-]{1,64}$/
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const QUALITIES = new Set(['auto', 'high', 'standard', 'low'])

function requireUser(user) {
  if (!user) throw new HttpError(401, 'UNAUTHORIZED', '登录后才能同步电台设置')
  return user
}
function checkKey(key) {
  if (!KEY_RE.test(String(key ?? ''))) throw badRequest('电台标识不对')
  return String(key)
}

export const RADIO_SETTINGS_DEFAULT = Object.freeze({
  bufferSeconds: 6,
  quality: 'auto',
  normalize: false,
  eq: 'flat',
  trafficLimitMb: 0,
  alarm: '',
})

function settingsRow(userId) {
  const row = db.prepare('SELECT * FROM radio_settings WHERE user_id = ?').get(userId)
  if (!row) return { ...RADIO_SETTINGS_DEFAULT }
  return {
    bufferSeconds: Math.min(30, Math.max(2, Number(row.buffer_seconds) || 6)),
    quality: QUALITIES.has(row.quality) ? row.quality : 'auto',
    normalize: Boolean(row.normalize),
    eq: String(row.eq ?? 'flat'),
    trafficLimitMb: Math.min(20000, Math.max(0, Number(row.traffic_limit) || 0)),
    alarm: String(row.alarm ?? ''),
  }
}

export function settings({ user }) {
  if (!user) return { settings: { ...RADIO_SETTINGS_DEFAULT } }
  return { settings: settingsRow(user.id) }
}

export function updateSettings({ user, body }) {
  const u = requireUser(user)
  const prev = settingsRow(u.id)
  const next = { ...prev }
  if (Number.isFinite(body?.bufferSeconds))
    next.bufferSeconds = Math.min(30, Math.max(2, Math.round(Number(body.bufferSeconds))))
  if (QUALITIES.has(body?.quality)) next.quality = body.quality
  if (typeof body?.normalize === 'boolean') next.normalize = body.normalize
  if (typeof body?.eq === 'string' && body.eq.length <= 32) next.eq = body.eq
  if (Number.isFinite(body?.trafficLimitMb))
    next.trafficLimitMb = Math.min(20000, Math.max(0, Math.round(Number(body.trafficLimitMb))))
  if (typeof body?.alarm === 'string' && body.alarm.length <= 500) next.alarm = body.alarm
  db.prepare(
    `INSERT INTO radio_settings (user_id, buffer_seconds, quality, normalize, eq, traffic_limit, alarm, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET buffer_seconds=excluded.buffer_seconds, quality=excluded.quality,
       normalize=excluded.normalize, eq=excluded.eq, traffic_limit=excluded.traffic_limit,
       alarm=excluded.alarm, updated_at=excluded.updated_at`
  ).run(
    u.id,
    next.bufferSeconds,
    next.quality,
    next.normalize ? 1 : 0,
    next.eq,
    next.trafficLimitMb,
    next.alarm,
    nowIso()
  )
  return { settings: next }
}

function toStation(row) {
  return {
    id: row.id,
    key: row.station_key,
    name: row.name,
    mn: row.mn ?? '',
    stream: row.stream,
    backupStream: row.backup_stream ?? '',
    region: row.region ?? '',
    lang: row.lang ?? '',
    genre: row.genre ?? '',
  }
}

export function state({ user }) {
  const uid = user?.id ?? null
  if (!uid) return { loggedIn: false, customs: [], favorites: [], history: [], settings: settingsRow(0) }
  return {
    loggedIn: true,
    customs: db
      .prepare('SELECT * FROM radio_custom_stations WHERE user_id=? ORDER BY id DESC')
      .all(uid)
      .map(toStation),
    favorites: db
      .prepare('SELECT station_key, group_name, sort_order, created_at FROM radio_favorites WHERE user_id=? ORDER BY group_name, sort_order, created_at')
      .all(uid)
      .map((r) => ({ key: r.station_key, group: r.group_name, order: r.sort_order, createdAt: r.created_at })),
    history: db
      .prepare('SELECT station_key, seconds, last_at FROM radio_history WHERE user_id=? ORDER BY last_at DESC LIMIT 50')
      .all(uid)
      .map((r) => ({ key: r.station_key, seconds: r.seconds, lastAt: r.last_at })),
    settings: settingsRow(uid),
  }
}

export function addStation({ user, body }) {
  const u = requireUser(user)
  const name = text(body.name, 80)
  const stream = text(body.stream, 1000)
  if (!name || !/^https:\/\//i.test(stream)) throw badRequest('台名和 https 流地址都要填')
  const id = `custom-${Date.now().toString(36)}`
  db.prepare(
    `INSERT INTO radio_custom_stations (user_id, station_key, name, mn, stream, backup_stream, region, lang, genre, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    u.id,
    id,
    name,
    text(body.mn, 120),
    stream,
    text(body.backupStream, 1000),
    text(body.region, 40) || '自定义',
    text(body.lang, 40) || '蒙语',
    text(body.genre, 40) || '其他',
    nowIso()
  )
  return { station: toStation(db.prepare('SELECT * FROM radio_custom_stations WHERE station_key=?').get(id)) }
}

export function updateStation({ user, body, params }) {
  const u = requireUser(user)
  const id = Number(params.id)
  const row = db.prepare('SELECT * FROM radio_custom_stations WHERE id=? AND user_id=?').get(id, u.id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '没有这个自定义电台')
  const name = text(body.name, 80) || row.name
  const stream = text(body.stream, 1000) || row.stream
  if (!/^https:\/\//i.test(stream)) throw badRequest('流地址要用 https')
  db.prepare(
    `UPDATE radio_custom_stations SET name=?, mn=?, stream=?, backup_stream=?, region=?, lang=?, genre=? WHERE id=?`
  ).run(
    name,
    text(body.mn, 120) || row.mn,
    stream,
    text(body.backupStream, 1000) || row.backup_stream,
    text(body.region, 40) || row.region,
    text(body.lang, 40) || row.lang,
    text(body.genre, 40) || row.genre,
    id
  )
  return { station: toStation(db.prepare('SELECT * FROM radio_custom_stations WHERE id=?').get(id)) }
}

export function deleteStation({ user, params }) {
  const u = requireUser(user)
  const id = Number(params.id)
  const row = db.prepare('SELECT station_key FROM radio_custom_stations WHERE id=? AND user_id=?').get(id, u.id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '没有这个自定义电台')
  db.prepare('DELETE FROM radio_custom_stations WHERE id=?').run(id)
  db.prepare('DELETE FROM radio_favorites WHERE user_id=? AND station_key=?').run(u.id, row.station_key)
  db.prepare('DELETE FROM radio_history WHERE user_id=? AND station_key=?').run(u.id, row.station_key)
  return { status: 204 }
}

export function favorite({ user, body }) {
  const u = requireUser(user)
  const key = checkKey(body.stationKey)
  const group = text(body.group, 40) || '默认'
  db.prepare(
    `INSERT INTO radio_favorites (user_id, station_key, group_name, sort_order, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, station_key) DO UPDATE SET group_name=excluded.group_name, sort_order=excluded.sort_order`
  ).run(u.id, key, group, Math.max(0, Math.round(Number(body.order) || 0)), nowIso())
  return { favorite: true }
}

export function unfavorite({ user, body }) {
  const u = requireUser(user)
  db.prepare('DELETE FROM radio_favorites WHERE user_id=? AND station_key=?').run(u.id, checkKey(body.stationKey))
  return { favorite: false }
}

export function reorderFavorites({ user, body }) {
  const u = requireUser(user)
  const items = Array.isArray(body.items) ? body.items.slice(0, 200) : []
  const stmt = db.prepare('UPDATE radio_favorites SET sort_order=?, group_name=? WHERE user_id=? AND station_key=?')
  db.exec('BEGIN')
  try {
    for (const [i, item] of items.entries()) {
      stmt.run(i, text(item.group, 40) || '默认', u.id, checkKey(item.key))
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return { ok: true }
}

/** 单次最多记 30 秒（和直播时长上报同一套防刷策略） */
export function reportHistory({ user, body }) {
  const u = requireUser(user)
  const key = checkKey(body.stationKey)
  const seconds = Math.min(30, Math.max(0, Math.round(Number(body.seconds) || 0)))
  const last = String(body.lastAt ?? nowIso()).slice(0, 40)
  if (!seconds) throw badRequest('参数不对')
  db.prepare(
    `INSERT INTO radio_history (user_id, station_key, seconds, last_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, station_key) DO UPDATE SET seconds=radio_history.seconds+excluded.seconds,
       last_at=excluded.last_at`
  ).run(u.id, key, seconds, last)
  return { ok: true }
}

export function clearHistory({ user }) {
  const u = requireUser(user)
  db.prepare('DELETE FROM radio_history WHERE user_id=?').run(u.id)
  return { status: 204 }
}
