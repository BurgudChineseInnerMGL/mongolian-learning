/**
 * 蒙古文词间隔统一成 U+202F（窄不换行空格）—— 后端唯一出处。
 *
 * 为什么必须换掉普通空格 U+0020：
 *   传统蒙古文是**按码位连写**的。整形引擎（HarfBuzz）判断"这里是不是词界"、
 *   "后面的字母是不是后缀"，看的是码位本身，不是观感上的空白宽度。
 *   本库的规则是：词与词之间 = U+202F（NNBSP），其后若紧跟 ZWJ/ZWNJ/FVS/MVS
 *   就是"后缀连接"。一旦写成 U+0020：
 *     · 显示上：U+0020 的自然宽度比 NNBSP 大一截，排版时
 *       词距 = 空格自然宽度 + word-spacing，竖排一列会被拉得很稀；
 *     · 处理上：断行/取词/查词的"词界"判定和 NNBSP 不一致，同一句话里
 *       一半用 202F 一半用空格，就会出现"有的词能点、有的词点不开"；
 *     · 复制/导出：拿到别处（或别的编辑器）再粘回来，空格宽度与连写行为全变。
 *   所以**存进库里之前**就要换成 U+202F，让人工录入、导入的 csv/txt、
 *   后台编辑框里的普通空格，都统一成同一种码位。
 *
 * 只换"两侧都是蒙古文"的空格：
 *   蒙文与中文/英文之间的空格保持 U+0020 —— 那里是两种书写系统的交界，
 *   换成 NNBSP 会让中文那侧贴得过紧，而且不属于蒙古文词界。
 *
 * ⚠️ 前端 `front/index/src/utils/mongolian.ts` 的 `mnNormalizeSpaces` 是同一套规则，
 *    两边必须一致（单测在 .verify/mn-space-test.mjs 里对拍）。
 */

/** 蒙古文码位区 + 词间 NNBSP + 词内连接符（ZWJ/ZWNJ） + LRM */
const MN_SIDE = '\\u1800-\\u18AF\\u202F\\u200C\\u200D\\u200E'

/**
 * 把"两侧都是蒙古文"的普通空格（含 NBSP、连续多个）换成单个 U+202F。
 * 没有蒙古文的字符串原样返回（省掉一次正则扫描，i18n 整表播种时很值）。
 */
export function normalizeMnSpaces(text) {
  const s = String(text ?? '')
  if (!/[\u1800-\u18AF]/.test(s)) return s
  // 间隔字符集含 U+202F 本身：连续分隔符折叠成单个 NNBSP（国标 MGC/01-01 §2.2(1)(3)）。
  // 必须与前端 utils/mongolian.ts 的 mnNormalizeSpaces 保持一致（.verify 对拍）。
  return s.replace(new RegExp(`(?<=[${MN_SIDE}])[\\u202F \\u00A0]+(?=[${MN_SIDE}])`, 'g'), '\u202F')
}

/**
 * 递归处理对象/数组里的所有字符串。
 * 用于整块 JSON（笔记本 blocks、词条的 extras 这类"文本装在 JSON 里"的列）：
 * JSON 的语法字符全是 ASCII，不会挨着蒙古文，所以直接对整串跑正则也安全。
 *
 * `skipKeys`：这些键下的字符串**原样保留**。目前只有一个用途 ——
 * 课内代码块（`code`）：代码里的空格是语法的一部分，换成 NNBSP 看着一样、
 * 复制出去就跑不起来，属于"表面没坏、实际坏了"的那类问题。
 */
export function normalizeMnDeep(value, skipKeys) {
  if (typeof value === 'string') return normalizeMnSpaces(value)
  if (Array.isArray(value)) return value.map((v) => normalizeMnDeep(v, skipKeys))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = skipKeys?.has(k) ? v : normalizeMnDeep(v, skipKeys)
    }
    return out
  }
  return value
}
