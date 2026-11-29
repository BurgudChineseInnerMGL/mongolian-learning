/**
 * 用户相关接口 —— 对应 backend/src/routes.mjs
 */
import { request } from './client'
import type { AuthUser, SecurityQuestionMeta } from '@/types'

export interface AuthSuccess {
  token: string
  expiresAt: string
  user: AuthUser
}

/** 注册时可选填的密保（不填就之后再设，见 setSecurity） */
export interface RegisterSecurity {
  secQuestionId: string
  secQuestionCustom?: string
  secAnswer: string
}

/** 注册时必须逐项同意的文档（后端会校验，少一项返回 400 CONSENT_REQUIRED） */
export interface RegisterConsent {
  terms: true
  privacy: true
}

/** 注册（用户名 3–20 位字母数字下划线，密码至少 6 位）
 *  同一 IP 每周最多 3 个账号：超了后端会返回 429 REGISTER_IP_LIMIT
 *  consent 是必填参数而不是可选：漏传的后果是后端直接拒，
 *  放在类型上强制，比在调用处靠自觉可靠。 */
export function register(
  username: string,
  password: string,
  displayName: string | undefined,
  security: RegisterSecurity | null | undefined,
  consent: RegisterConsent
) {
  return request<AuthSuccess & { registerQuotaLeft: number | null }>('/auth/register', {
    method: 'POST',
    auth: false,
    body: JSON.stringify({ username, password, displayName, ...(security ?? {}), consent }),
  })
}

/** 当前生效的法律文本版本（公开接口，注册页用来显示版本号） */
export function legalInfo() {
  return request<{ version: string; docs: { id: string; title: string; path: string }[] }>('/legal', {
    auth: false,
  })
}

export function login(username: string, password: string) {
  return request<AuthSuccess>('/auth/login', {
    method: 'POST',
    auth: false,
    body: JSON.stringify({ username, password }),
  })
}

/** 只作废当前这个 token，其它设备不受影响 */
export function logout() {
  return request<void>('/auth/logout', { method: 'POST' })
}

export function fetchMe() {
  return request<{ user: AuthUser }>('/auth/me')
}

/** 上传头像文件（base64 data URL）。服务端同样受"每分钟一次"的冷却限制 */
export function uploadAvatar(dataUrl: string) {
  return request<{ user: AuthUser; url: string }>('/users/me/avatar', {
    method: 'POST',
    body: JSON.stringify({ dataUrl }),
  })
}

/** 上传个人页横幅（和头像同一套上传/冷却逻辑） */
export function uploadBanner(dataUrl: string) {
  return request<{ user: AuthUser; url: string }>('/users/me/banner', {
    method: 'POST',
    body: JSON.stringify({ dataUrl }),
  })
}

/** 上传整屏页面背景（10MB 上限，无冷却） */
export function uploadBackground(dataUrl: string) {
  return request<{ user: AuthUser; url: string }>('/users/me/background', {
    method: 'POST',
    body: JSON.stringify({ dataUrl }),
  })
}

/** 改详细资料 / 每日任务量 / 界面设置（云同步） */
export function updateMe(
  patch: Partial<
    Pick<
      AuthUser,
      | 'displayName'
      | 'email'
      | 'bio'
      | 'avatar'
      | 'background'
      | 'dailyNew'
      | 'dailyReview'
      | 'reviewLimit'
      | 'orderMode'
      | 'modes'
      | 'mixMastered'
      | 'recycleWrong'
      | 'settings'
    >
  >
) {
  return request<{ user: AuthUser }>('/users/me', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

/* ══════════════════════════════════════════════════════════════
   账号密保（P4.12）
   ══════════════════════════════════════════════════════════════ */

/** 读自己的密保（问题文本 + 设置时间 + 可选问题清单） */
export function fetchSecurity() {
  return request<{ question: string; updatedAt: string | null; questions: SecurityQuestionMeta[] }>(
    '/auth/security'
  )
}

/** 设置 / 修改密保：要输当前密码 —— 拿到没锁屏的设备也改不了密保 */
export function setSecurity(input: {
  password: string
  secQuestionId: string
  secQuestionCustom?: string
  secAnswer: string
}) {
  return request<{ user: AuthUser }>('/auth/security', { method: 'PUT', body: JSON.stringify(input) })
}

/** 清除密保（同样要密码） */
export function clearSecurity(password: string) {
  return request<{ user: AuthUser }>('/auth/security', {
    method: 'DELETE',
    body: JSON.stringify({ password }),
  })
}

/** 改密码：成功后所有旧会话作废，返回新 token */
export function changePassword(currentPassword: string, newPassword: string) {
  return request<AuthSuccess>('/auth/password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  })
}

/** 找回第一步：用户名 → 密保问题 */
export function recoverQuestion(username: string) {
  return request<{ username: string; question: string }>('/auth/recover', {
    method: 'POST',
    auth: false,
    body: JSON.stringify({ username }),
  })
}

/** 找回第二步：答案 + 新密码 → 直接登录 */
export function resetPassword(username: string, secAnswer: string, newPassword: string) {
  return request<AuthSuccess>('/auth/reset-password', {
    method: 'POST',
    auth: false,
    body: JSON.stringify({ username, secAnswer, newPassword }),
  })
}

/** 密保问题清单（注册页 / 设置页用；不登录也能取） */
export function securityQuestions() {
  return request<{ items: SecurityQuestionMeta[] }>('/auth/security-questions', { auth: false })
}
