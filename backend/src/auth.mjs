/**
 * 认证相关：口令哈希 + 会话 token。
 * 全部用 Node 内置 crypto，不引第三方库（bcrypt/jsonwebtoken 在这台机器上装不了）。
 *
 * 口令：scrypt（自带加盐），比对用 timingSafeEqual，避免时序侧信道。
 * 会话：不透明随机 token 存库（不是 JWT）—— 好处是能随时作废、不用管签名密钥。
 */
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { db, nowIso } from './db.mjs'

const SESSION_DAYS = 30
const KEY_LEN = 64

export function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return { salt, hash: scryptSync(password, salt, KEY_LEN).toString('hex') }
}

export function verifyPassword(password, salt, expectedHex) {
  const actual = scryptSync(password, salt, KEY_LEN)
  const expected = Buffer.from(expectedHex, 'hex')
  if (actual.length !== expected.length) return false
  return timingSafeEqual(actual, expected)
}

export function createSession(userId) {
  const token = randomBytes(32).toString('hex')
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString()
  db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
    token,
    userId,
    nowIso(),
    expiresAt
  )
  return { token, expiresAt }
}

/** token → 用户行；过期则顺手删掉 */
export function userFromToken(token) {
  if (!token) return null
  const row = db
    .prepare(
      `SELECT u.*, s.expires_at AS session_expires_at
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token = ?`
    )
    .get(token)
  if (!row) return null
  if (row.session_expires_at < nowIso()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token)
    return null
  }
  return row
}

export function destroySession(token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token)
}

/** 顺手清掉所有过期会话（每次启动跑一次就够） */
export function purgeExpiredSessions() {
  const res = db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso())
  return res.changes ?? 0
}

/**
 * 注册 IP 的保留期。
 *
 * 这张表只为一件事存在：「同一个网络每周最多注册 3 个账号」。配额按周算，
 * 留 90 天已经有十几周的余量，再久就是纯粹的个人信息囤积 ——
 * 《个人信息保护法》要求的是「实现处理目的所必要的最短时间」，不是「反正存着也不占地方」。
 * 删掉的只是过期的计额依据，不影响任何在有效期内的配额判断。
 */
export const REGISTER_IP_RETAIN_DAYS = Math.max(
  7,
  Number(process.env.REGISTER_IP_RETAIN_DAYS) || 90
)

/** 清掉超过保留期的注册 IP 记录（每次启动跑一次） */
export function purgeOldRegisterIps() {
  const cutoff = new Date(Date.now() - REGISTER_IP_RETAIN_DAYS * 86400_000).toISOString()
  const res = db.prepare('DELETE FROM register_ips WHERE created_at < ?').run(cutoff)
  return res.changes ?? 0
}
