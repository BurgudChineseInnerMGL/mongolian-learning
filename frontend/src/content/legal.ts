/**
 * 法律文本的正文来源。
 *
 * 直接 import 仓库里的 docs/legal/*.md（?raw 拿到纯文本），
 * **不在这里维护第二份副本** —— 条款改一次要改两处的项目，
 * 最后一定是网页上那份和仓库里那份对不上，而用户同意的是网页那份。
 */
import privacyMd from '../../../docs/legal/privacy.md?raw'
import termsMd from '../../../docs/legal/terms.md?raw'

export type LegalDocId = 'privacy' | 'terms'

export const LEGAL_TEXTS: Record<LegalDocId, string> = {
  privacy: privacyMd,
  terms: termsMd,
}

export const LEGAL_TITLES: Record<LegalDocId, string> = {
  privacy: '隐私政策',
  terms: '用户协议',
}
