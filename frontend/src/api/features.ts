/** 站点功能开关 —— 对应 backend/src/routes/features.mjs */
import { request } from './client'

export interface SiteFeatures {
  /** 会员功能是否已开启。关着的时候前台不出现「支持」入口 */
  vip: boolean
}

/** 公开读：不需要登录（登录页也要知道该不该露出入口） */
export function fetchFeatures() {
  return request<SiteFeatures>('/features', { auth: false })
}

/** 站主：改开关（只传要改的那几项） */
export function updateFeatures(patch: Partial<SiteFeatures>) {
  return request<SiteFeatures>('/admin/features', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}
