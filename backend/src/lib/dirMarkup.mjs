/**
 * 横竖方向标记（P4.20）—— 笔记本正文里的内联指令。
 *
 * 写法：
 *   @//heng/#:  从这里开始，后面的内容**横排**
 *   @//shu/#    从这里开始，后面的内容**竖排**
 *
 * 允许的变体（都认，避免用户打错一个冒号就失效）：
 *   @//heng/#  @//heng/#：  @//heng#  @//HENG/#:  @//横/#:
 *   @//shu/#:  @//shu/#：   @//shu#   @//竖/#
 *
 * 语义：
 *   · 一段文字里可以有多个标记，标记本身不显示；
 *   · 标记之前的内容用块自己的方向（默认横排）；
 *   · 标记之后一直生效，直到下一个标记；
 *   · 标记后面紧跟的一个换行会被吃掉（用户通常是把标记单独写一行的）。
 *
 * 为什么用这种"行内指令"而不是给每个块设方向：一段笔记里常常"中文说明横排、
 * 蒙文例句竖排"，按块只能整块一个方向。这个语法让方向精确到**句子**，
 * 而且纯文本导出（Markdown）时标记会变成 HTML span，读起来也不突兀。
 *
 * ⚠️ 前端 `front/index/src/utils/dirMarkup.ts` 是同一套规则的实现，
 *    两边必须一致（单测在 .verify/p420-dir.mjs 里对拍）。
 */

const MARKER = /@\/\/\s*(heng|shu|horizontal|vertical|横|竖)\s*\/?#?\s*[:：]?/gi

const VERTICAL_WORDS = new Set(['shu', 'vertical', '竖'])

/** 规范化一个标记词 → 'h' | 'v' */
function dirOf(word) {
  return VERTICAL_WORDS.has(String(word).toLowerCase()) ? 'v' : 'h'
}

/**
 * 切段：返回 [{ dir: 'h'|'v', text }]，空段会被丢掉。
 * 没有任何标记时返回 [{ dir: fallback, text: 原文 }]（fallback 也参与 trim 规则）。
 */
export function splitDirMarkup(input, fallback = 'h') {
  const text = String(input ?? '')
  if (!text) return []
  const out = []
  let last = 0
  let dir = fallback === 'v' ? 'v' : 'h'
  MARKER.lastIndex = 0
  let m
  while ((m = MARKER.exec(text))) {
    const piece = text.slice(last, m.index)
    if (piece) out.push({ dir, text: piece })
    dir = dirOf(m[1])
    last = m.index + m[0].length
    // 标记独占一行时，把它后面的换行吃掉，否则段首会多一个空行
    const rest = text.slice(last)
    const lead = /^[ \t]*\r?\n?/.exec(rest)
    if (lead && lead[0]) last += lead[0].length
  }
  const tail = text.slice(last)
  if (tail) out.push({ dir, text: tail })
  return out.filter((seg) => seg.text.length > 0)
}

/** 纯文本版（去掉标记，方向信息丢掉）—— 搜索、摘要、导出文件名用 */
export function stripDirMarkup(input) {
  return splitDirMarkup(input)
    .map((seg) => seg.text)
    .join('')
}

export const DIR_MARKER_HELP = '用 @//heng/# 开始横排、@//shu/# 开始竖排（标记本身不显示）'
