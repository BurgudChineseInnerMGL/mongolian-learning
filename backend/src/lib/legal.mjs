/**
 * 法律文本的版本标识。
 *
 * 为什么要有版本：用户同意的是「某一版的条款」，不是「条款」这个概念。
 * 条款改了却不改版本号，数据库里那条同意记录就变成了假的 ——
 * 事后无法证明他到底同意了哪一版。
 *
 * **改这两个 md 的任何实质内容，就必须同步改这里。**
 *   docs/legal/privacy.md  隐私政策
 *   docs/legal/terms.md    用户协议
 *
 * 版本号用生效日期，便于和文首的「生效日期」对照。
 */
export const LEGAL_VERSION = '2026-11-29'

/** 注册时必须逐项同意的文档。id 同时是数据库 consents.doc 的取值 */
export const LEGAL_DOCS = [
  { id: 'terms', title: '用户协议' },
  { id: 'privacy', title: '隐私政策' },
]

export const LEGAL_DOC_IDS = LEGAL_DOCS.map((d) => d.id)

/**
 * 校验客户端提交的同意声明。
 *
 * 期望的请求体形状（body.consent）：
 *   { terms: true, privacy: true }
 * 少一项、值为假、类型不对，一律拒绝 —— 注册流程里「没勾也能注」是最常见的漏洞，
 * 前端 disabled 只是体验，真正的门在这里。
 */
export function assertConsent(consent) {
  const c = consent && typeof consent === 'object' ? consent : {}
  const missing = LEGAL_DOC_IDS.filter((id) => c[id] !== true)
  return { ok: missing.length === 0, missing }
}
