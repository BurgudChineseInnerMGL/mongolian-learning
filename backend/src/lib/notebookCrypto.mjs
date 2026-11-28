/**
 * 笔记本的加密（P4.20）。
 *
 * 目标不是"防住服务端"，而是三件具体的事：
 *   ① 数据库文件被别人拿走（备份、误传、旧硬盘）时，私密笔记是密文；
 *   ② 站主在后台也读不到内容 —— 密钥由用户密码派生，服务端不存密码、不存密钥；
 *   ③ 分享出去时，拿到链接的人没有密码也打不开。
 *
 * 做法：scrypt(密码, salt) → 32 字节密钥 → AES-256-GCM。
 * 用 GCM 是因为它同时给机密性和完整性（改一个字节就解不开，而不是解出乱码）。
 *
 * **代价要说清楚**：忘记密码 = 内容不可恢复。没有"找回密码"的入口，
 * 也没有后门 —— 有后门的加密不叫加密。界面上必须写明这一点。
 *
 * 解锁后密钥存在**内存**里 60 分钟（滑动过期），进程重启就没了：
 * 这样既不用把密钥写盘，也不用每读一次都让用户重输密码。
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

const KEY_LEN = 32
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
/** 解锁有效期（滑动）：一次解锁够看完、改完，但不会一直挂着 */
const UNLOCK_TTL = 60 * 60 * 1000

/** 口令校验值：和加密密钥**分开派生**（不同的 info 后缀），避免校验值泄漏密钥 */
function derive(password, salt, info) {
  return scryptSync(String(password), `${salt}|${info}`, KEY_LEN, SCRYPT_OPTS)
}

export function makeLock(password) {
  const salt = randomBytes(16).toString('hex')
  return {
    salt,
    verifier: derive(password, salt, 'verify').toString('hex'),
    key: derive(password, salt, 'enc'),
  }
}

/** 校验密码并返回密钥；不对就返回 null（不要抛错，调用方要区分"密码错"和"内部错"） */
export function openLock(password, salt, verifier) {
  if (!salt || !verifier) return null
  const expected = Buffer.from(String(verifier), 'hex')
  const actual = derive(password, salt, 'verify')
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null
  return derive(password, salt, 'enc')
}

/** 加密任意 JSON 值 → 信封对象（存进 notebook_pages.blocks 的字符串） */
export function encryptJson(key, value) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return {
    v: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  }
}

export function decryptJson(key, env) {
  if (!env || env.v !== 1) return null
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(env.iv, 'base64'))
    decipher.setAuthTag(Buffer.from(env.tag, 'base64'))
    const out = Buffer.concat([decipher.update(Buffer.from(env.data, 'base64')), decipher.final()])
    return JSON.parse(out.toString('utf8'))
  } catch {
    // 密码对但数据被改过（或换了 salt）会走到这里
    return null
  }
}

/* ── 解锁令牌（内存）────────────────────────────────────────────
   只在本进程有效。token 是 32 字节随机串，绑死 notebookId + userId，
   所以偷到 token 也只能看那一本。 */
const unlocks = new Map()

export function issueUnlock(notebookId, userId, key) {
  const token = randomBytes(32).toString('hex')
  unlocks.set(token, { notebookId: Number(notebookId), userId: Number(userId), key, expires: Date.now() + UNLOCK_TTL })
  return { token, expiresAt: new Date(Date.now() + UNLOCK_TTL).toISOString() }
}

/** 取密钥（顺便续期）；token 不属于这本 / 已过期 → null */
export function readUnlock(token, notebookId, userId = 0) {
  if (!token) return null
  const hit = unlocks.get(String(token))
  if (!hit) return null
  if (hit.expires < Date.now()) {
    unlocks.delete(String(token))
    return null
  }
  if (hit.notebookId !== Number(notebookId)) return null
  // 公开分享走 userId=0（未登录），本人的 unlock 不能拿去公开页用，反过来也一样
  if (Number(userId) !== hit.userId) return null
  hit.expires = Date.now() + UNLOCK_TTL
  return hit.key
}

export function dropUnlock(token) {
  if (token) unlocks.delete(String(token))
}

/** 关掉加密 / 换密码时清掉这本书所有令牌（旧密钥已经解不开新数据了） */
export function dropNotebookUnlocks(notebookId) {
  for (const [token, hit] of unlocks) {
    if (hit.notebookId === Number(notebookId)) unlocks.delete(token)
  }
}
