/**
 * 直播互动的实时通道（P6）：零依赖 WebSocket + 本站在线人数。
 *
 * 设计上的三条底线：
 *   1. **只统计本站**：频道里的 online 是"此刻本站开着这个频道的人数"，
 *      和电视台的收视人数没有任何关系，界面上也必须这么写。
 *   2. **隐藏在线状态是真的**：勾选后不进房间计数，也不对外广播名字；
 *      但发弹幕仍带用户 id（匿名只是不显示名字），举报还能查到人。
 *   3. **WS 用一次性票据**：浏览器不能给 WebSocket 设 Authorization 头，
 *      所以先用登录态换一张 60 秒、一次性的 ticket，绝不明文把长期 token 放 URL 里。
 *
 * 单进程内存态：重启后在线人数归零（本来就是实时量），弹幕/评论等落 SQLite。
 */
import { createHash, randomBytes } from 'node:crypto'
import { db, nowIso } from './db.mjs'

const WS_PATH = '/api/live/ws'
const CHANNEL_RE = /^[a-z0-9-]{1,48}$/
const TICKET_MS = 60_000
const DM_MAX = 120
const DM_RATE_WINDOW = 5000
const DM_RATE_MAX = 3

const tickets = new Map() // ticket -> { userId, expires }
const rooms = new Map() // channel -> Set(client)
const sentAt = new Map() // userId -> number[]

export const LIVE_SETTINGS_DEFAULTS = Object.freeze({
  hideOnline: false,
  hideLocation: true,
  dmKeywords: [],
  dmMinLevel: 1,
  dmHideAnonymous: false,
  quality: 'auto',
})

export function validChannel(channel) {
  return typeof channel === 'string' && CHANNEL_RE.test(channel)
}

export function levelOf(userId) {
  const row = db
    .prepare(
      `SELECT u.role, u.vip_until,
              (SELECT COALESCE(SUM(new_count + review_count), 0) FROM study_records WHERE user_id = u.id) AS learned
         FROM users u WHERE u.id = ?`
    )
    .get(userId)
  if (!row) return 1
  if (row.role === 'admin') return 9
  let level = 1 + Math.min(6, Math.floor(Number(row.learned ?? 0) / 200))
  if (row.vip_until && Date.parse(String(row.vip_until)) > Date.now()) level += 2
  return Math.min(9, level)
}

export function settingsFor(userId) {
  if (!userId) return { ...LIVE_SETTINGS_DEFAULTS }
  const row = db.prepare('SELECT * FROM live_settings WHERE user_id = ?').get(userId)
  if (!row) return { ...LIVE_SETTINGS_DEFAULTS }
  let keywords = []
  try {
    const parsed = JSON.parse(String(row.dm_keywords ?? '[]'))
    if (Array.isArray(parsed)) keywords = parsed.filter((s) => typeof s === 'string').slice(0, 40)
  } catch {
    /* 坏数据退回空 */
  }
  return {
    hideOnline: Boolean(row.hide_online),
    hideLocation: Boolean(row.hide_location),
    dmKeywords: keywords,
    dmMinLevel: Math.min(9, Math.max(1, Number(row.dm_min_level) || 1)),
    dmHideAnonymous: Boolean(row.dm_hide_anon),
    quality: ['auto', 'low', 'mid', 'high'].includes(row.quality) ? row.quality : 'auto',
  }
}

export function saveSettings(userId, incoming) {
  const prev = settingsFor(userId)
  const next = { ...prev }
  if (typeof incoming?.hideOnline === 'boolean') next.hideOnline = incoming.hideOnline
  if (typeof incoming?.hideLocation === 'boolean') next.hideLocation = incoming.hideLocation
  if (typeof incoming?.dmHideAnonymous === 'boolean') next.dmHideAnonymous = incoming.dmHideAnonymous
  if (Number.isFinite(incoming?.dmMinLevel))
    next.dmMinLevel = Math.min(9, Math.max(1, Math.round(Number(incoming.dmMinLevel))))
  if (Array.isArray(incoming?.dmKeywords))
    next.dmKeywords = incoming.dmKeywords
      .filter((s) => typeof s === 'string')
      .map((s) => s.trim().slice(0, 20))
      .filter(Boolean)
      .slice(0, 40)
  if (['auto', 'low', 'mid', 'high'].includes(incoming?.quality)) next.quality = incoming.quality
  db.prepare(
    `INSERT INTO live_settings (user_id, hide_online, hide_location, dm_keywords, dm_min_level, dm_hide_anon, quality, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET hide_online=excluded.hide_online, hide_location=excluded.hide_location,
       dm_keywords=excluded.dm_keywords, dm_min_level=excluded.dm_min_level, dm_hide_anon=excluded.dm_hide_anon,
       quality=excluded.quality, updated_at=excluded.updated_at`
  ).run(
    userId,
    next.hideOnline ? 1 : 0,
    next.hideLocation ? 1 : 0,
    JSON.stringify(next.dmKeywords),
    next.dmMinLevel,
    next.dmHideAnonymous ? 1 : 0,
    next.quality,
    nowIso()
  )
  return next
}

export function issueTicket(userId) {
  const ticket = randomBytes(18).toString('hex')
  tickets.set(ticket, { userId, expires: Date.now() + TICKET_MS })
  /* 顺手清掉过期的，避免长跑站点内存里堆垃圾 */
  for (const [key, value] of tickets) if (value.expires < Date.now()) tickets.delete(key)
  return ticket
}

function consumeTicket(ticket) {
  const entry = tickets.get(String(ticket ?? ''))
  if (!entry) return null
  tickets.delete(ticket)
  return entry.expires > Date.now() ? entry.userId : null
}

export function onlineCount(channel) {
  return [...(rooms.get(channel) ?? [])].filter((c) => c.visible).length
}

/** 隐私开关是账号级的：改一次，这个用户在所有房间的连接立刻一起生效 */
export function setUserPresence(userId, visible) {
  for (const [channel, clients] of rooms) {
    let changed = false
    for (const client of clients) {
      if (client.userId === userId && client.visible !== visible) {
        client.visible = visible
        changed = true
      }
    }
    if (changed) broadcastPresence(channel)
  }
}

export function publish(channel, payload, except = null) {
  const text = JSON.stringify(payload)
  for (const client of rooms.get(channel) ?? []) {
    if (client === except || client.socket.destroyed || !client.socket.writable) continue
    try {
      client.socket.write(encodeFrame(text))
    } catch {
      /* 一条连接写失败不影响其他人 */
    }
  }
}

function broadcastPresence(channel) {
  publish(channel, { type: 'presence', channel, online: onlineCount(channel) })
}

function allowDanmaku(userId) {
  const now = Date.now()
  const hits = (sentAt.get(userId) ?? []).filter((t) => now - t < DM_RATE_WINDOW)
  if (hits.length >= DM_RATE_MAX) return false
  hits.push(now)
  sentAt.set(userId, hits)
  return true
}

/** 服务器只做最基本的入库校验；关键词/等级/匿名过滤在**每个观众自己**的客户端做 */
export function createDanmaku(userId, channel, body, anonymous) {
  const clean = String(body ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, DM_MAX)
  if (!clean) return null
  if (!allowDanmaku(userId)) return null
  const item = {
    id: 0,
    channel,
    userId,
    body: clean,
    anonymous: Boolean(anonymous),
    level: levelOf(userId),
    createdAt: nowIso(),
  }
  const result = db
    .prepare(
      'INSERT INTO live_danmaku (channel, user_id, body, anonymous, level, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(channel, userId, clean, item.anonymous ? 1 : 0, item.level, item.createdAt)
  item.id = Number(result.lastInsertRowid)
  const row = db.prepare('SELECT display_name, username FROM users WHERE id = ?').get(userId)
  item.name = item.anonymous ? '匿名' : String(row?.display_name || row?.username || '观众')
  publish(channel, { type: 'danmaku', item })
  return item
}

function WebSocketKey(key) {
  return createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64')
}

/** 极简 WS 帧编解码：只处理文本帧（我们的协议全是 JSON） */
function encodeFrame(text) {
  const payload = Buffer.from(text)
  const len = payload.length
  let header
  if (len < 126) {
    header = Buffer.from([0x81, len])
  } else if (len < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x81
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, payload])
}

function decodeFrames(buffer) {
  const out = []
  let offset = 0
  while (buffer.length - offset >= 2) {
    const opcode = buffer[offset] & 0x0f
    let len = buffer[offset + 1] & 0x7f
    let head = 2
    if (len === 126) {
      if (buffer.length - offset < 4) break
      len = buffer.readUInt16BE(offset + 2)
      head = 4
    } else if (len === 127) {
      if (buffer.length - offset < 10) break
      len = Number(buffer.readBigUInt64BE(offset + 2))
      head = 10
    }
    if (buffer.length - offset < head + len) break
    const payload = buffer.subarray(offset + head, offset + head + len)
    offset += head + len
    if (opcode === 1) out.push(payload.toString('utf8'))
    if (opcode === 8) out.push(null) // close
  }
  return { messages: out, rest: buffer.subarray(offset) }
}

export function attachLiveServer(server) {
  server.on('upgrade', (req, socket) => {
    let url
    try {
      url = new URL(req.url || '/', 'http://localhost')
    } catch {
      socket.destroy()
      return
    }
    if (url.pathname !== WS_PATH) {
      socket.destroy()
      return
    }
    const channel = url.searchParams.get('channel') ?? ''
    const userId = consumeTicket(url.searchParams.get('ticket'))
    if (!validChannel(channel) || !userId) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      return
    }
    const row = db.prepare('SELECT display_name, username FROM users WHERE id = ?').get(userId)
    if (!row) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      return
    }
    const key = req.headers['sec-websocket-key']
    if (!key) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
      return
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${WebSocketKey(String(key))}\r\n\r\n`
    )

    const client = {
      socket,
      channel,
      userId,
      name: String(row.display_name || row.username || '观众'),
      visible: !settingsFor(userId).hideOnline,
    }
    if (!rooms.has(channel)) rooms.set(channel, new Set())
    rooms.get(channel).add(client)
    broadcastPresence(channel)

    let buffer = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length > 64 * 1024) {
        socket.destroy()
        return
      }
      const { messages, rest } = decodeFrames(buffer)
      buffer = rest
      for (const message of messages) {
        if (message === null) {
          socket.end(encodeFrame(''))
          return
        }
        let data
        try {
          data = JSON.parse(message)
        } catch {
          continue
        }
        if (data?.type === 'ping') {
          if (!socket.destroyed) socket.write(encodeFrame(JSON.stringify({ type: 'pong' })))
        } else if (data?.type === 'danmaku') {
          createDanmaku(userId, channel, data.body, data.anonymous)
        } else if (data?.type === 'presence') {
          const next = data.visible !== false
          if (next !== client.visible) {
            client.visible = next
            broadcastPresence(channel)
          }
        }
      }
    })
    const leave = () => {
      if (!rooms.get(channel)?.delete(client)) return
      if (rooms.get(channel)?.size === 0) rooms.delete(channel)
      broadcastPresence(channel)
    }
    socket.on('close', leave)
    socket.on('error', leave)
  })

  /* 每小时清一次限流记录，避免长期在线的用户名越堆越多 */
  const timer = setInterval(() => {
    if (sentAt.size > 5000) sentAt.clear()
  }, 3600_000)
  timer.unref()
}
