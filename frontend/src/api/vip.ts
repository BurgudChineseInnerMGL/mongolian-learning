/**
 * 会员 / 精细记忆曲线的接口封装（P4.20）。
 */
import { request } from './client'
import type { AuthUser, SrsParams, SrsState, VipStatus } from '@/types'

/** 会员状态 + 权益表 + 我的流水 */
export function fetchVip() {
  return request<VipStatus>('/vip')
}

/** 兑换码开通：后端会顺手把用户资料一起回来（vipUntil / isVip） */
export function redeemVipCode(code: string) {
  return request<VipStatus & { user: AuthUser; addedDays: number }>('/vip/redeem', {
    method: 'POST',
    body: JSON.stringify({ code }),
  })
}

/** 曲线状态：非会员也能读（只是 params 是默认值、custom=false） */
export function fetchSrs() {
  return request<SrsState>('/study/srs')
}

/** 提交整套参数（前端每次提交的都是完整表单，后端不做局部合并） */
export function saveSrs(payload: { params?: Partial<SrsParams>; preset?: string }) {
  return request<SrsState & { user: AuthUser }>('/study/srs', {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}

export function resetSrs() {
  return request<SrsState & { user: AuthUser }>('/study/srs', { method: 'DELETE' })
}

/* ── 站主：兑换码与赠送 ─────────────────────────────────────── */

export interface VipCodeRow {
  code: string
  display: string
  days: number
  maxUses: number
  usedCount: number
  redeems: number
  note: string
  disabled: boolean
  createdAt: string
  expiresAt: string | null
}

export function listVipCodes() {
  return request<{ codes: VipCodeRow[]; activeVips: number }>('/admin/vip/codes')
}

export function createVipCodes(body: { days: number; count: number; maxUses?: number; note?: string }) {
  return request<{ codes: string[]; days: number; maxUses: number }>('/admin/vip/codes', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function disableVipCode(code: string) {
  return request<{ ok: boolean }>('/admin/vip/codes/disable', {
    method: 'POST',
    body: JSON.stringify({ code }),
  })
}

export function grantVip(username: string, days: number) {
  return request<{ user: AuthUser }>('/admin/vip/grant', {
    method: 'POST',
    body: JSON.stringify({ username, days }),
  })
}

/** 按用户 ID 授权：名册里「一键授权」用这个 —— 不用手打用户名，也不会因为重名点错人 */
export function grantVipTo(userId: number, days: number) {
  return request<{ user: AuthUser }>('/admin/vip/grant', {
    method: 'POST',
    body: JSON.stringify({ userId, days }),
  })
}

/* ── 站主：会员名册（P4.26）────────────────────────────────── */

export interface VipUserRow {
  id: number
  username: string
  displayName: string
  avatar: string
  active: boolean
  vipUntil: string | null
  daysLeft: number
  source: string
  logCount: number
  createdAt: string
}

export interface VipRosterStats {
  /** 现在有效 */
  active: number
  /** 7 天内到期 */
  expiring: number
  /** 到期了没续 */
  expired: number
  /** 从没开通过 */
  free: number
  /** 没作废、没用完的码 */
  activeCodes: number
  /** 这些码还剩多少次可用 */
  unusedCodeUses: number
}

/** 会员名册：q 搜用户名/昵称，state 三选一（不传=全部） */
export function listVipUsers(params: { q?: string; state?: '' | 'active' | 'expired' | 'free'; limit?: number } = {}) {
  const sp = new URLSearchParams()
  if (params.q) sp.set('q', params.q)
  if (params.state) sp.set('state', params.state)
  if (params.limit) sp.set('limit', String(params.limit))
  const suffix = sp.toString()
  return request<{ items: VipUserRow[]; stats: VipRosterStats }>(`/admin/vip/users${suffix ? `?${suffix}` : ''}`)
}

/** 收回会员：清空到期时间，流水记 -N 天 */
export function revokeVip(userId: number, note?: string) {
  return request<{ user: AuthUser; removedDays: number }>('/admin/vip/revoke', {
    method: 'POST',
    body: JSON.stringify({ userId, note }),
  })
}
