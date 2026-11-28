/**
 * 横竖方向标记 —— 前端实现（规则与 backend/src/lib/dirMarkup.mjs 一致）。
 *
 *   @//heng/#:  从这里开始横排
 *   @//shu/#    从这里开始竖排
 *
 * 认这些变体：@//shu#  @//shu/#：  @//竖/#  @//HENG/#:
 * 标记本身不显示；标记后面紧跟的换行会被吃掉（用户常把标记单独写一行）。
 *
 * 为什么前后端各写一份：后端导出（Markdown / Word）也要按同一套规则切段，
 * 不能依赖浏览器。两份实现有单测对拍（.verify/p420-api.mjs 第 0 节）。
 */

const MARKER = /@\/\/\s*(heng|shu|horizontal|vertical|横|竖)\s*\/?#?\s*[:：]?/gi
const VERTICAL_WORDS = new Set(['shu', 'vertical', '竖'])

export interface DirSegment {
  dir: 'h' | 'v'
  text: string
}

/** 把一段正文切成 [{ dir, text }]；没有标记时整体用 fallback */
export function splitDirMarkup(input: string | null | undefined, fallback: 'h' | 'v' = 'h'): DirSegment[] {
  const text = String(input ?? '')
  if (!text) return []
  const out: DirSegment[] = []
  let last = 0
  let dir: 'h' | 'v' = fallback === 'v' ? 'v' : 'h'
  MARKER.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = MARKER.exec(text))) {
    const piece = text.slice(last, m.index)
    if (piece) out.push({ dir, text: piece })
    dir = VERTICAL_WORDS.has(String(m[1]).toLowerCase()) ? 'v' : 'h'
    last = m.index + m[0].length
    const lead = /^[ \t]*\r?\n?/.exec(text.slice(last))
    if (lead && lead[0]) last += lead[0].length
  }
  const tail = text.slice(last)
  if (tail) out.push({ dir, text: tail })
  return out.filter((seg) => seg.text.length > 0)
}

/** 去掉标记的纯文本（摘要 / 搜索 / 标题用） */
export function stripDirMarkup(input: string | null | undefined): string {
  return splitDirMarkup(input)
    .map((seg) => seg.text)
    .join('')
}

/** 这段文字里有没有方向标记（编辑器用来显示提示） */
export function hasDirMarkup(input: string | null | undefined): boolean {
  const text = String(input ?? '')
  MARKER.lastIndex = 0
  return MARKER.test(text)
}

export const DIR_MARKUP_HINT = '@//heng/# 横排 · @//shu/# 竖排'
