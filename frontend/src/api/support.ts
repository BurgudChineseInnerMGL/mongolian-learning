/** 支持页（原「赞助专区」）—— 对应 backend/src/routes/support.mjs（P4.12） */
import { request } from './client'
import type { Sponsor, SupportInfo, SupportPayload } from '@/types'

/** 公开读：文案 + 收款码 + 鸣谢名单 */
export function fetchSupport() {
  return request<SupportPayload>('/support', { auth: false })
}

/** 站主：改文案 / 收款码（只传要改的字段） */
export function updateSupport(patch: Partial<SupportInfo>) {
  return request<{ info: SupportInfo }>('/support', { method: 'PATCH', body: JSON.stringify(patch) })
}

export function addThanks(input: { name: string; amount?: string; note?: string }) {
  return request<{ item: Sponsor }>('/support/thanks', { method: 'POST', body: JSON.stringify(input) })
}

export function updateThanks(
  id: number,
  patch: { name?: string; amount?: string; note?: string; visible?: boolean }
) {
  return request<{ item: Sponsor }>(`/support/thanks/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
}

export function deleteThanks(id: number) {
  return request<void>(`/support/thanks/${id}`, { method: 'DELETE' })
}
