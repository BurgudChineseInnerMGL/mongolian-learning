/**
 * 极简 Markdown 解析 —— 只服务 docs/legal/*.md 这两份文档。
 *
 * 为什么不引 markdown-it：
 *   1. 项目约定后端零依赖、前端不引 UI 库，为两份静态文档加一个解析器不划算；
 *   2. 引了之后为了防 XSS 还得再引一个 sanitizer，链条更长；
 *   3. 我们只需要一个很小的子集：标题 / 段落 / 列表 / 表格 / 粗体 / 行内代码 / 链接。
 *
 * 为什么不用 v-html：全站没有一处 v-html（见 LessonVideo.vue 的说明），
 * 这里把内容解析成 token 再用 <strong>/<code>/<a> 渲染，
 * 即使将来有人往 md 里塞 `<img onerror=...>`，它也只会被当成字符串显示出来。
 */

export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'strong'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; href: string }

export type Block =
  | { type: 'h1' | 'h2' | 'h3' | 'p'; tokens: InlineToken[] }
  | { type: 'ul' | 'ol'; items: InlineToken[][] }
  | { type: 'table'; head: InlineToken[][]; rows: InlineToken[][][] }
  | { type: 'hr' }

/**
 * 站内相对链接改写。
 * md 里写的是给人看的相对路径（privacy.md、../../LICENSE），
 * 在站点里要变成路由或仓库地址，否则点了就是 404。
 */
export function resolveHref(href: string): { href: string; external: boolean } {
  const h = href.trim()
  if (/^(https?:|mailto:)/.test(h)) return { href: h, external: true }
  // 文档之间互链 → 站内路由
  const doc = h.replace(/^\.\//, '').replace(/\.md$/, '')
  if (doc === 'privacy' || doc === 'terms') return { href: `/${doc}`, external: false }
  // 指回仓库的（../../LICENSE 之类）→ GitHub 上的文件页
  if (h.startsWith('../../')) {
    return {
      href: `https://github.com/BurgudChineseInnerMGL/mongolian-learning/blob/main/${h.slice(6)}`,
      external: true,
    }
  }
  return { href: h, external: /^https?:/.test(h) }
}

/** 行内：**粗体** / `代码` / [文字](链接) */
export function parseInline(src: string): InlineToken[] {
  const out: InlineToken[] = []
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    if (m.index > last) out.push({ type: 'text', text: src.slice(last, m.index) })
    if (m[1] !== undefined) out.push({ type: 'strong', text: m[1] })
    else if (m[2] !== undefined) out.push({ type: 'code', text: m[2] })
    else if (m[3] !== undefined) out.push({ type: 'link', text: m[3], href: m[4] ?? '' })
    last = m.index + m[0].length
  }
  if (last < src.length) out.push({ type: 'text', text: src.slice(last) })
  return out.length ? out : [{ type: 'text', text: '' }]
}

/** 表格分隔行：|---|---| */
const isTableSep = (line: string) => /^\|[\s:|-]+\|$/.test(line.trim()) && line.includes('-')

const splitRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim())

export function parseMarkdown(src: string): Block[] {
  /* 去掉 HTML 注释：docs/legal/*.md 顶部有「维护者注」，
     那是给改文件的人看的，不该出现在用户读的条款里。 */
  const text = src.replace(/<!--[\s\S]*?-->/g, '')
  const lines = text.split(/\r?\n/)
  /* tsconfig 开了 noUncheckedIndexedAccess，lines[i] 的类型是 string | undefined。
     逐处写 ?? '' 会把逻辑打散，统一用这个访问器。 */
  const at = (n: number): string => lines[n] ?? ''
  const blocks: Block[] = []
  let i = 0

  const isBlockStart = (line: string): boolean =>
    /^\s*$/.test(line) ||
    /^#{1,3}\s/.test(line) ||
    /^[-*]\s/.test(line) ||
    /^\d+\.\s/.test(line) ||
    /^\|/.test(line) ||
    /^---+$/.test(line.trim())

  while (i < lines.length) {
    const line = at(i)

    if (/^\s*$/.test(line)) {
      i++
      continue
    }

    // 标题
    const h = /^(#{1,3})\s+(.*)$/.exec(line)
    if (h) {
      const level = (h[1] ?? '').length
      const title = h[2] ?? ''
      blocks.push({
        type: level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3',
        tokens: parseInline(title.trim()),
      })
      i++
      continue
    }

    // 分隔线
    if (/^---+$/.test(line.trim())) {
      blocks.push({ type: 'hr' })
      i++
      continue
    }

    // 表格
    if (/^\|/.test(line) && isTableSep(at(i + 1))) {
      const head = splitRow(line).map((c) => parseInline(c))
      i += 2
      const rows: InlineToken[][][] = []
      while (i < lines.length && /^\|/.test(at(i))) {
        rows.push(splitRow(at(i)).map((c) => parseInline(c)))
        i++
      }
      blocks.push({ type: 'table', head, rows })
      continue
    }

    // 列表（无序 / 有序）
    const isUl = /^[-*]\s+/.test(line)
    const isOl = /^\d+\.\s+/.test(line)
    if (isUl || isOl) {
      const items: InlineToken[][] = []
      const re = isUl ? /^[-*]\s+/ : /^\d+\.\s+/
      while (i < lines.length && re.test(at(i))) {
        items.push(parseInline(at(i).replace(re, '').trim()))
        i++
      }
      blocks.push({ type: isUl ? 'ul' : 'ol', items })
      continue
    }

    // 段落：连续非空行合并（中文换行不该被当成空格）
    const buf: string[] = []
    while (i < lines.length && !isBlockStart(at(i))) {
      buf.push(at(i).trim())
      i++
    }
    if (buf.length) blocks.push({ type: 'p', tokens: parseInline(buf.join('')) })
  }

  return blocks
}
