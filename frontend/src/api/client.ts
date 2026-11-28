/**
 * 接口客户端。
 *   · 统一前缀 /api —— 开发时由 vite.config.ts 的代理转到 http://localhost:8787
 *   · 自动带上登录 token（存 localStorage，key 见 TOKEN_KEY）
 *   · 后端的错误统一是 { error: { code, message } }，这里转成 ApiError，
 *     调用方既能看到中文提示，也能按 code / status 判断（比如 401 就清登录态）
 */
const BASE = '/api'
const TOKEN_KEY = 'mw.token'

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    // 隐私模式下 localStorage 可能不可写；忽略，本次会话内存里仍有 token
  }
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

export interface RequestOptions extends RequestInit {
  /** 是否带上 Authorization 头，默认带；登录/注册设成 false */
  auth?: boolean
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { auth = true, headers, ...rest } = options
  const finalHeaders = new Headers(headers)

  const token = auth ? getToken() : null
  if (token) finalHeaders.set('Authorization', `Bearer ${token}`)
  if (rest.body !== undefined) finalHeaders.set('Content-Type', 'application/json')

  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, { ...rest, headers: finalHeaders })
  } catch {
    // fetch 只在网络层失败时 reject（后端没起、被代理挡掉）
    throw new ApiError(0, 'NETWORK_ERROR', '连不上后端服务，确认 backend 目录里 npm start 起了吗？')
  }

  if (res.status === 204) return undefined as T

  const text = await res.text()
  let payload: unknown = null
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }

  if (!res.ok) {
    const detail = (payload as { error?: { code?: string; message?: string } } | null)?.error
    throw new ApiError(
      res.status,
      detail?.code ?? `HTTP_${res.status}`,
      detail?.message ?? `请求失败（HTTP ${res.status}）`
    )
  }

  return payload as T
}
