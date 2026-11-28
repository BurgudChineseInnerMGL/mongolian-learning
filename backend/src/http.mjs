/**
 * HTTP 小工具：JSON 收发、Body 解析、Bearer 解析、统一错误。
 */

export function sendJson(res, status, payload) {
  const body = payload === undefined ? '' : JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store', // 接口一律不缓存（前端那边还有 Service Worker，别让它存住）
  })
  res.end(body)
}

export function sendNoContent(res, status = 204) {
  res.writeHead(status, { 'Cache-Control': 'no-store' })
  res.end()
}

/**
 * 返回原始字节（头像图片、静态资源都走这条路）。
 *
 * headers 用来覆盖默认的缓存策略：静态模块会算出"带哈希的资源长缓存、
 * index.html 不缓存"，如果这里再写死一个 Cache-Control，那份计算就白做了
 * （之前正是因为写死 86400，发新版后浏览器可能一直用旧 HTML）。
 */
export function sendRaw(res, status, buffer, contentType, headers = {}) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': buffer.length,
    // 头像文件名带时间戳，内容不会变，可以放心缓存
    'Cache-Control': 'public, max-age=86400',
    ...headers,
  })
  res.end(buffer)
}

/** 读请求体并解析 JSON；空体返回 {}；超限或非法 JSON 抛 400 */
export async function readJson(req, limit = 1_000_000) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) {
      const err = new Error('请求体过大')
      err.status = 413
      throw err
    }
    chunks.push(chunk)
  }
  if (size === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  try {
    const parsed = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const err = new Error('请求体必须是 JSON 对象')
      err.status = 400
      throw err
    }
    return parsed
  } catch (e) {
    if (e.status) throw e
    const err = new Error('请求体不是合法 JSON')
    err.status = 400
    throw err
  }
}

export function bearerToken(req) {
  const raw = req.headers.authorization ?? ''
  return raw.startsWith('Bearer ') ? raw.slice(7).trim() : null
}

/**
 * 请求来源 IP。
 *
 * 默认只信 socket 地址 —— X-Forwarded-For 是客户端可以随便写的，直接拿来用
 * 等于把"每 IP 限流"变成"随便绕过"。
 * 部署在 nginx / Cloudflare 后面时，设 TRUST_PROXY=1，才会取 XFF 的第一跳
 * （那是代理追加的，前面的值是伪造的）。
 */
export function clientIp(req) {
  const trust = /^(1|true|yes)$/i.test(String(process.env.TRUST_PROXY ?? ''))
  if (trust) {
    const xff = String(req.headers['x-forwarded-for'] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (xff.length > 0) return normalizeIp(xff[xff.length - 1])
    const real = req.headers['x-real-ip']
    if (typeof real === 'string' && real.trim()) return normalizeIp(real.trim())
  }
  return normalizeIp(req.socket?.remoteAddress ?? '')
}

/** ::ffff:1.2.3.4 → 1.2.3.4；回环统一成 127.0.0.1，免得同一台机器两种写法各算一次 */
function normalizeIp(ip) {
  const value = String(ip).replace(/^::ffff:/i, '')
  if (value === '::1') return '127.0.0.1'
  return value || 'unknown'
}

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

export const badRequest = (message, code = 'BAD_REQUEST') => new HttpError(400, code, message)
export const unauthorized = (message = '请先登录', code = 'UNAUTHORIZED') => new HttpError(401, code, message)
export const conflict = (message, code = 'CONFLICT') => new HttpError(409, code, message)
