/**
 * 由参考模板 template/full.css 生成 src/styles/mongol-ui.css。
 *
 * 为什么要生成：用户要求「蒙古文界面看起来和 full.html 一模一样」，
 * 样式必须逐字来自 full.css，不做人工抄写。生成脚本只做机械变换：
 *   1. 字体路径 → 本站 src/assets/fonts/（字节相同的字体文件）；
 *   2. 每条选择器加 html[data-locale='mn'] 前缀，每条声明加 !important
 *      —— 站点原有 readability.css / 组件 scoped 样式里已有大量 !important，
 *         不加前缀+important 模板规则会被压掉（实测面板圆角变 22px 而非 24px）；
 *   3. :root / html / body 特判，避免生成 html[data-locale] html 这种无效选择器。
 *
 * 文件末尾的兼容层只撤掉会破坏交互的几何规则（.track 的 padding/gap/snap），
 * 并恢复本站「固定左侧栏 + 固定右备案条」的结构 —— 视觉仍照模板。
 *
 * 分辨率自适应（⑦）：生成时把模板/兼容层里所有 px 常量按 16px 基准换成 rem，
 * 再让 html 的 font-size 随视口宽高连续变化 —— 于是每个模块的宽、高、间距、
 * 字号、圆角一起等比缩放，1500×950（用户确认的基准）仍是 16px、外观不变。
 *
 * 用法：node scripts/build-mongol-ui-css.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'

const root = new URL('../', import.meta.url)
const src = 'C:/Users/Administrator/Desktop/mongol-ui-template/template/full.css'
const out = new URL('src/styles/mongol-ui.css', root)

const raw = readFileSync(src, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/url\("assets\/fonts\/MongolianBaiti\.ttf"\)/g, 'url("../assets/fonts/MongolianBaiti.ttf")')
  .replace(/url\("assets\/fonts\/MongolianWhite\.woff"\)/g, 'url("../assets/fonts/MongolianWhite.woff")')

/** 给声明块里的每条声明补 !important（按分号切分，尊重括号/引号）。 */
function addImportant(body) {
  const parts = []
  let cur = '', depth = 0, quote = null
  for (const ch of body) {
    if (quote) { cur += ch; if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue }
    if (ch === '(') depth++
    else if (ch === ')') depth--
    if (ch === ';' && depth === 0) { parts.push(cur); cur = ''; continue }
    cur += ch
  }
  if (cur.trim()) parts.push(cur)
  return parts.map(p => {
    const t = p.trim()
    if (!t) return ''
    if (/!\s*important$/i.test(t)) return t + ';'
    const i = t.indexOf(':')
    if (i < 0) return t + ';'
    return `${t.slice(0, i)}:${t.slice(i + 1).trim()} !important;`
  }).join('\n')
}

/** 选择器加 MN 前缀；复制首个 class 提高优先级（压过 .panel.panel.panel 等 !important）。 */
function dupFirstClass(s) {
  const m = s.match(/\.([A-Za-z_][\w-]*)/)
  return m ? s.replace(m[0], `${m[0]}.${m[1]}`) : s
}
function scopeSelector(sel) {
  return sel.split(',').map(part => {
    const s = part.trim()
    if (!s) return s
    if (/^:root\b/.test(s)) return "html[data-locale='mn']"
    if (/^html\s+body\b/.test(s)) return "html[data-locale='mn'] body"
    if (/^html\b/.test(s)) return "html[data-locale='mn']"
    if (/^body\b/.test(s)) return "html[data-locale='mn'] body"
    return `html[data-locale='mn'] ${dupFirstClass(s)}`
  }).join(', ')
}

/** 扫描顶层规则块；@font-face 原样，@media 递归。 */
function transform(css) {
  let out = '', i = 0, buf = ''
  while (i < css.length) {
    const ch = css[i]
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      if (end < 0) { buf += css.slice(i); break }
      buf += css.slice(i, end + 2); i = end + 2; continue
    }
    if (ch === '{') {
      const sel = buf.trim()
      const start = i + 1
      let depth = 1, j = start
      while (j < css.length && depth > 0) {
        if (css[j] === '{') depth++
        else if (css[j] === '}') depth--
        j++
      }
      const body = css.slice(start, j - 1)
      if (/^@font-face\b/.test(sel)) out += `${sel} {${body}}\n`
      else if (/^@media\b/.test(sel)) out += `${sel} {\n${transform(body)}\n}\n`
      else if (/^@/.test(sel)) out += `${sel} {${body}}\n`
      else out += `${scopeSelector(sel)} {${addImportant(body)}}\n`
      buf = ''; i = j; continue
    }
    buf += ch; i++
  }
  return out + buf
}

/**
 * 分辨率自适应第一步：把生成结果里所有 px 常量换成 rem（设计基准 16px）。
 * 16px 时 Npx === (N/16)rem，所以基准分辨率下视觉逐像素不变；
 * 之后 ⑦ 让 html 的 font-size 随视口变化，所有模块就一起等比缩放。
 *
 * 两处必须原样保留：
 *   · @media 的条件（media query 里的 rem 按初始 16px 算，换了反而会改断点）；
 *   · 注释（只是别把说明文字里的 "24px" 改掉）。
 */
const DESIGN_FS = 16
function scaleLine(s) {
  return s.replace(/(-?\d*\.?\d+)px\b/g, (_, n) => `${Number(n) / DESIGN_FS}rem`)
}
function scalePx(css) {
  let inComment = false
  return css.split('\n').map(line => {
    if (/^\s*@media\b/.test(line)) return line
    if (inComment) {
      const end = line.indexOf('*/')
      if (end < 0) return line
      inComment = false
      return line.slice(0, end + 2) + scaleLine(line.slice(end + 2))
    }
    let result = '', rest = line
    while (rest) {
      const start = rest.indexOf('/*')
      if (start < 0) return result + scaleLine(rest)
      result += scaleLine(rest.slice(0, start))
      const end = rest.indexOf('*/', start + 2)
      if (end < 0) { inComment = true; return result + rest.slice(start) }
      result += rest.slice(start, end + 2)
      rest = rest.slice(end + 2)
    }
    return result
  }).join('\n')
}

const header = `/**
 * mongol-ui.css —— 由 scripts/build-mongol-ui-css.mjs 从参考模板 full.css 自动生成。
 * !!! 请勿手改：改模板后重新运行生成脚本 !!!
 *
 * 视觉 1:1 对齐 mongol-ui-template/template/full.html：
 *   · 所有声明值与模板 full.css 逐字一致，只改字体路径（同字节字体）。
 *   · 每条规则加 html[data-locale='mn'] 前缀 + !important —— 只在蒙古文界面生效，
 *     中文 / 英文界面、原有交互与业务数据完全不受影响。
 */

/* ═══════════ 基底：先抹掉本站排版层 / 皮肤层漏进来的字重与行高 ══════════
   模板只声明了它自己要的字体（font 简写），其余靠浏览器默认（400 / normal）。
   但本站 typography.css 给 body 设了字重与行高、i18n.css 给若干骨架类加了字距，
   这些会从模板没写到的地方漏出来 —— 实测整页比模板"重"一号（500/800、行高 24px）。
   这里把模板未声明的容器类按模板的实际取值（400 / normal）压回去；
   模板自己声明过的值在文件后面，同样 !important 且选择器权重更高，仍然赢。 */
html[data-locale='mn'] .panel,
html[data-locale='mn'] .panel__head,
html[data-locale='mn'] .panel__body,
html[data-locale='mn'] .panel__cols,
html[data-locale='mn'] .panel__col,
html[data-locale='mn'] .panel__lead,
html[data-locale='mn'] .panel__note,
html[data-locale='mn'] .hr,
html[data-locale='mn'] .hr__item,
html[data-locale='mn'] .hr__name,
html[data-locale='mn'] .hr__meta,
html[data-locale='mn'] .stats,
html[data-locale='mn'] .stat,
html[data-locale='mn'] .side-nav,
html[data-locale='mn'] .side-nav__item,
html[data-locale='mn'] .content,
html[data-locale='mn'] .track,
html[data-locale='mn'] .m-bar {
  font-weight: 400 !important;
  line-height: normal !important;
  letter-spacing: normal !important;
}

/* 标题与按钮：模板只写了字号/配色，字重靠元素默认值（h2 = 700、button = 400）。 */
html[data-locale='mn'] .panel__title { font-weight: 700 !important; letter-spacing: normal !important; }
html[data-locale='mn'] .panel__fs { font-weight: 400 !important; letter-spacing: normal !important; }

/* 今日任务三张卡：模板里数字直接落在卡片上（无白色胶囊底、无描边阴影），
   本站 readability.css 给数值加了圆角白底，这里按模板去掉。 */
html[data-locale='mn'] .stats {
  background: transparent !important;
  border: 0 !important;
  border-radius: 0 !important;
  box-shadow: none !important;
}
html[data-locale='mn'] .stat { box-shadow: none !important; }
html[data-locale='mn'] .stat__num {
  background: transparent !important;
  border: 0 !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  letter-spacing: normal !important;
  line-height: normal !important;
}
html[data-locale='mn'] .stat__key { letter-spacing: normal !important; }

/* 资源卡里的标签/名字：模板没有描边，按钮留浏览器默认内边距。 */
html[data-locale='mn'] .hr__tag { border: 0 !important; }
html[data-locale='mn'] .hr__name { padding: 6px 1px !important; }

`

const footer = `

/* ═══════════ 兼容层：保留本站交互依赖的几何结构 ══════════════════
   模板原文改了 .track 的 padding/gap/snap 与 .appfoot 的定位方式；
   本站 scrollToPanel() 用 panel.offsetLeft 定位、onScroll() 用
   scrollLeft / clientWidth 算页号，备案条也必须是 fixed 才不挤压正文。
   下面恢复这些几何值，其余视觉（配色/玻璃/圆角/字色/卡片）照模板。 */
html[data-locale='mn'] .track.track {
  padding: 0 !important;
  gap: 0 !important;
  scroll-snap-type: none !important;
  scroll-padding-left: 0 !important;
}
html[data-locale='mn'] .track > * { scroll-snap-align: none !important; }
html[data-locale='mn'] .track::-webkit-scrollbar { display: block !important; height: 10px !important; }
html[data-locale='mn'] .track::-webkit-scrollbar-track { background: #dce6f1 !important; border-radius: 6px !important; }
html[data-locale='mn'] .track::-webkit-scrollbar-thumb { background: #9fb6cc !important; border-radius: 6px !important; }

/* 备案条：模板是 fixed 竖条；本站备案条在 flex 流里，不 fixed 会把 main
   挤成 228px（实测）。强制 fixed 并恢复 40px 竖条 + 链接可点。 */
html[data-locale='mn'] .appfoot.appfoot {
  position: fixed !important;
  right: 8px !important;
  top: 50% !important;
  bottom: auto !important;
  transform: translateY(-50%) !important;
  flex-direction: column !important;
  flex-wrap: nowrap !important;
  align-items: center !important;
  justify-content: flex-start !important;
  gap: 8px !important;
  max-width: 40px !important;
  pointer-events: none !important;
  padding: 10px 6px !important;
}
html[data-locale='mn'] .appfoot__link {
  writing-mode: vertical-rl !important;
  text-orientation: mixed !important;
  -webkit-text-orientation: mixed !important;
  display: inline !important;
  padding: 0 !important;
  border: 0 !important;
  background: transparent !important;
  color: var(--ink-faint) !important;
  opacity: 1 !important;
  font-size: 0.66rem !important;
  line-height: 1.25 !important;
  pointer-events: auto !important;
}
html[data-locale='mn'] .appfoot__link--tool {
  color: var(--green-ink) !important;
  font-weight: 700 !important;
}
html[data-locale='mn'] .appfoot__link .mn-run {
  writing-mode: vertical-rl !important;
  font-size: 0.66rem !important;
  max-height: none !important;
}
html[data-locale='mn'] .appfoot__icon { margin: 0 !important; }

/* 左侧栏：本站是 position:fixed + --nav-gap-x 让位；模板是 grid 单元格。
   保留 fixed 定位（否则整页布局错位），其余视觉照模板。 */
html[data-locale='mn'] .side-nav.side-nav.side-nav {
  position: fixed !important;
  left: 0 !important;
  top: 0 !important;
  bottom: 0 !important;
  grid-column: auto !important;
  grid-row: auto !important;
}
html[data-locale='mn'] .main-page { --nav-gap-x: 11.25rem !important; }
html[data-locale='mn'] .side-nav__list.side-nav__list {
  display: grid !important;
  grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
  columns: auto !important;
}
html[data-locale='mn'] .side-nav__item.side-nav__item {
  display: block !important;
  writing-mode: vertical-lr !important;
  white-space: nowrap !important;
  min-height: 0 !important;
  gap: 0 !important;
  line-height: 1.2 !important;
}
html[data-locale='mn'] .side-nav__item.side-nav__item.is-active {
  border: 2px solid #a9e07a !important;
  box-shadow: none !important;
}
html[data-locale='mn'] .side-nav__no {
  writing-mode: horizontal-tb !important;
  display: inline-block !important;
  margin: 0 0 5px !important;
}
html[data-locale='mn'] .side-nav__label {
  font-size: 1rem !important;
  letter-spacing: 0 !important;
}
html[data-locale='mn'] .side-nav__en { display: none !important; }
html[data-locale='mn'] .side-nav__user-name {
  writing-mode: vertical-rl !important;
  max-height: 5rem !important;
  white-space: normal !important;
  overflow: visible !important;
  text-overflow: clip !important;
}
html[data-locale='mn'] .side-nav__tool--logout,
html[data-locale='mn'] .side-nav__code,
html[data-locale='mn'] .side-nav__back,
html[data-locale='mn'] .side-nav__hint,
html[data-locale='mn'] .side-nav .langsw__btn {
  writing-mode: vertical-rl !important;
}
html[data-locale='mn'] .side-nav__code,
html[data-locale='mn'] .side-nav__back,
html[data-locale='mn'] .side-nav .langsw__btn {
  writing-mode: vertical-lr !important;
}
html[data-locale='mn'] .side-nav .langsw {
  flex-direction: column !important;
  align-self: flex-start !important;
}
html[data-locale='mn'] .side-nav .langsw__btn { min-width: 0 !important; }

/* 本站统计 / 记录块是横排（数据可读）；模板原文把它们整块改竖排，
   这里只保留模板配色，方向维持横排。 */
html[data-locale='mn'] .stats,
html[data-locale='mn'] .lines,
html[data-locale='mn'] .stat,
html[data-locale='mn'] .line,
html[data-locale='mn'] .line__val { writing-mode: horizontal-tb !important; }

/* 窄屏：本站 <640 时侧栏走抽屉（.is-mobile-open），备案条隐藏 */
@media (max-width: 640px) {
  html[data-locale='mn'] .side-nav.is-mobile-open { display: flex !important; }
  html[data-locale='mn'] .appfoot.appfoot { display: none !important; }
}

/* ── 今日记录：四个数据（新词 / 复习 / 时长 / 备注）拆成四列并排、顶对齐 ──
   模板原文给 .record-body .lines 设了 writing-mode: vertical-lr，
   竖排下 flex 主轴变成上下方向，四项于是竖着叠成一列。
    这里把容器掰回横排，每项自己变成一张竖排小卡（标签竖排在上、数值在下），
   四项等宽并排、卡片顶端对齐 —— 与「个人记录」那排卡的观感一致。
   选择器写 .record-body.record-body 是故意的：上面兼容层用了同名重复类提权（0,4,1），
   这里必须同权重、靠"写在后面"才压得住。 */
html[data-locale='mn'] .record-body.record-body .lines {
  display: flex !important;
  flex-direction: row !important;
  flex-wrap: nowrap !important;
  align-items: flex-start !important;
  justify-content: flex-start !important;
  gap: 8px !important;
  width: auto !important;
  writing-mode: horizontal-tb !important;
}
html[data-locale='mn'] .record-body.record-body .line {
  flex: 1 1 0 !important;
  min-width: 0 !important;
  display: flex !important;
  flex-direction: column !important;
  align-items: center !important;
  justify-content: flex-start !important;
  gap: 8px !important;
  padding: 10px 6px !important;
  border: 1px solid #58cc0238 !important;
  border-radius: 12px !important;
  background: rgb(88 204 2 / .06) !important;
  writing-mode: horizontal-tb !important;
}
/* 键名（新词 / 复习 / 时长 / 备注）竖排，和条目标签一个观感 */
html[data-locale='mn'] .record-body.record-body .line > span:first-child {
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  font-size: .78rem !important;
  line-height: 1.2 !important;
  color: var(--ink-soft) !important;
  max-height: 6rem !important;
  margin: 0 auto !important;
}
/* 数值横排居中；「1 小时」这类长值允许在卡内换行，不撑破卡片 */
html[data-locale='mn'] .record-body.record-body .line > span:last-child {
  writing-mode: horizontal-tb !important;
  display: flex !important;
  flex-wrap: wrap !important;
  align-items: center !important;
  justify-content: center !important;
  gap: 2px !important;
  max-width: 100% !important;
  max-height: 5.5rem !important;
  overflow: hidden !important;
  font-size: 1rem !important;
  font-weight: 700 !important;
  line-height: 1.2 !important;
  text-align: center !important;
  overflow-wrap: anywhere !important;
  color: var(--ink) !important;
  margin: 0 !important;
}

/* ══════════════════════════════════════════════════════════════════════
   ⑥ 组件修正：模板里长得对的区块，真实组件的 DOM 不一样，
      模板那套规则压不住，这里按区块单独补（每条都带语言前缀）。
   ══════════════════════════════════════════════════════════════════════ */

/* 6-0 公共资源整块：内容贴顶。
       模板 .hr 是 align-items:center，竖排下整块被垂直居中，上面空出两百多像素。 */
html[data-locale='mn'] .hr.hr {
  align-items: flex-start !important;
  align-content: flex-start !important;
  justify-content: flex-start !important;
}

/* 6-1 公共资源：报数胶囊和条目内容全部顶端对齐。
       原来 align-items:center —— 三个胶囊高度不同就被垂直居中，看着像错位。 */
html[data-locale='mn'] .hr__side.hr__side { align-items: flex-start !important; }
html[data-locale='mn'] .hr__counts.hr__counts { align-items: flex-start !important; }
html[data-locale='mn'] .hr__counts.hr__counts > * { align-self: flex-start !important; }
html[data-locale='mn'] .hr__item.hr__item { align-items: flex-start !important; }

/* 6-2 侧栏头部：工具栏 / 退出 / 头像 / 名字 排成一条横线并顶端对齐
       （= 模板 .side-nav__head 的样子。真实 DOM 里多包了一层 .side-nav__head，
        见 MainView.vue；模板的 pair/logout 结构和 app 的不一样，这里按 app 的写） */
html[data-locale='mn'] .side-nav__head.side-nav__head {
  display: flex !important;
  flex-direction: row !important;
  align-items: flex-start !important;
  gap: 8px !important;
  width: 100% !important;
}
html[data-locale='mn'] .side-nav__head.side-nav__head .side-nav__tools {
  flex: 0 0 auto !important;
  display: flex !important;
  flex-direction: column !important;
  align-items: stretch !important;
  width: auto !important;
  gap: 4px !important;
}
html[data-locale='mn'] .side-nav__head.side-nav__head .side-nav__tool {
  width: 28px !important;
  height: 34px !important;
  padding: 0 !important;
}
html[data-locale='mn'] .side-nav__head.side-nav__head .side-nav__user {
  flex: 1 1 auto !important;
  min-width: 0 !important;
  display: flex !important;
  flex-direction: row !important;
  align-items: flex-start !important;
  justify-content: flex-start !important;
  height: auto !important;
  gap: 6px !important;
  padding-bottom: 0 !important;
  margin-bottom: 0 !important;
  border-bottom: 0 !important;
}
html[data-locale='mn'] .side-nav__head.side-nav__head .side-nav__user-row {
  flex-direction: row !important;
  align-items: flex-start !important;
  gap: 6px !important;
}
html[data-locale='mn'] .side-nav__head.side-nav__head .side-nav__user-name {
  max-height: 8.5rem !important;
}
/* 退出登录：排到头像左边，做成模板那颗浅绿竖胶囊 */
html[data-locale='mn'] .side-nav__head.side-nav__head .side-nav__logout {
  order: -1 !important;
  align-self: flex-start !important;
  margin: 0 !important;
  width: 30px !important;
  height: 34px !important;
  padding: 2px !important;
  display: grid !important;
  place-items: center !important;
  writing-mode: vertical-rl !important;
  text-orientation: mixed !important;
  font-size: .62rem !important;
  border: 1px solid #b6ea86 !important;
  border-radius: 8px !important;
  background: #f0fbe4 !important;
  color: var(--green-ink) !important;
}

/* 6-3 记忆曲线：整块回横排（模板是「标题 | 说明 | 间隔 | 横向条形图」一行），
       只有文字保持竖排。原来整卡继承竖排，flex row 被翻成上下，柱子全挤成 6×11。 */
html[data-locale='mn'] .srs {
  writing-mode: horizontal-tb !important;
  display: flex !important;
  flex-direction: row !important;
  align-items: flex-start !important;
  gap: 14px !important;
  padding: 14px 16px !important;
  border-radius: 16px !important;
}
html[data-locale='mn'] .srs__head {
  flex: 0 0 auto !important;
  display: flex !important;
  flex-direction: row !important;
  align-items: flex-start !important;
  gap: 10px !important;
}
html[data-locale='mn'] .srs__title,
html[data-locale='mn'] .srs__sub,
html[data-locale='mn'] .srs__line {
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  margin: 0 !important;
}
html[data-locale='mn'] .srs__title { font-size: .92rem !important; }
html[data-locale='mn'] .srs__sub { max-height: 8rem !important; font-size: .7rem !important; }
html[data-locale='mn'] .srs__line {
  flex: 0 0 auto !important;
  max-height: 12rem !important;
  font-size: .74rem !important;
  align-items: center !important;
  gap: 4px !important;
}
html[data-locale='mn'] .srs__presets {
  flex: 0 0 auto !important;
  flex-direction: column !important;
  align-items: flex-start !important;
  gap: 4px !important;
}
html[data-locale='mn'] .srs-chip { writing-mode: vertical-lr !important; padding: 5px 2px !important; }
html[data-locale='mn'] .srs__chart {
  writing-mode: horizontal-tb !important;
  flex: 1 1 auto !important;
  display: flex !important;
  flex-direction: column !important;
  align-items: flex-start !important;
  height: auto !important;
  min-width: 0 !important;
  gap: 6px !important;
  padding: 0 24px 0 0 !important;
  border-bottom: 0 !important;
}
html[data-locale='mn'] .srs__bar {
  width: var(--h, 6%) !important;
  min-width: 6px !important;
  height: 11px !important;
  flex: 0 0 auto !important;
  border-radius: 0 5px 5px 0 !important;
  background: linear-gradient(90deg, #8ee05a, var(--green)) !important;
}
html[data-locale='mn'] .srs__bar span {
  writing-mode: horizontal-tb !important;
  position: absolute !important;
  left: 100% !important;
  top: 50% !important;
  bottom: auto !important;
  transform: translateY(-50%) !important;
  margin: 0 0 0 5px !important;
  font-size: .62rem !important;
  color: var(--ink-faint) !important;
  white-space: nowrap !important;
}
html[data-locale='mn'] .srs__grid {
  flex: 0 0 auto !important;
  display: grid !important;
  grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr)) !important;
  gap: 6px 12px !important;
  margin-top: 0 !important;
  min-width: 12rem !important;
}
html[data-locale='mn'] .srs__field {
  display: grid !important;
  grid-template-columns: 1fr auto !important;
  align-items: center !important;
  gap: 2px 8px !important;
}
html[data-locale='mn'] .srs__actions { display: flex !important; gap: 6px !important; flex: 0 0 auto !important; }
html[data-locale='mn'] .srs__more { align-self: flex-start !important; }

/* 6-3b 会员态（按用户三张截图的要求）：
       ① 第一行 = 标题/预设（截图②）在左，间隔说明 + 条形图（截图①）紧挨其右，
          三者同一行、顶端对齐；
       ② 第二行 = 截图③ 的四组滑杆 + 「全部参数」+ 按钮，全部改成纯竖排
          （writing-mode:vertical-lr，range 滑杆也随之竖起来），
          一行排开、每个元素顶端对齐。
       用 CSS grid 直接摆放 .srs 的孩子（.srs__grid 用 display:contents 把四个
       .srs__field 放出来），不依赖额外 DOM 包裹 —— zh/en 与未来重新打包后的 DOM
       完全一致。第 3 列是 1fr，专门给图表留宽度；第 2 行的元素避开这一列。
       .srs__grid--all 独占第三行并限高滚动，不冲散「一行」。
       非会员态完全不触发，仍是模板那一行的样子。 */
html[data-locale='mn'] .srs.srs--vip.srs--vip {
  display: grid !important;
  /* 2026-11-25 重排：所有「标签+滑块」组合连续排成一行（每行最多 4 个，
     放不下折到下一行）、顶端对齐；按钮统一放在组合区右侧、垂直居中。
     第一行标题/说明/图表很宽（竖排说明约 130px），若和字段共用列会把列
     撑爆。解法：第一行三项各占一整行（第 1/2/3 行，grid-column:1/-1），
     字段从第 4 行起用固定 4 列；每列 max-content 由字段决定，不再溢出。
     字段行号用 nth-child 显式写出（共 11 项：主 4 + 全部 7）。 */
  grid-template-columns: repeat(4, max-content) max-content max-content !important;
  grid-auto-rows: auto !important;
  align-items: start !important;
  justify-content: start !important;
  gap: 6px 5px !important;
  width: 100% !important;
  min-width: 0 !important;
  overflow: visible !important;
}
/* ① 2026-11-25：head 与「接下来…间隔说明」同一行，说明在 head 右侧。
       标题块内部顺序：标题 | 说明文字 | 预设按钮（说明夹在两者之间）。 */
html[data-locale='mn'] .srs--vip.srs--vip .srs__head {
  grid-column: 1 / 4 !important;
  grid-row: 1 !important;
  width: auto !important;
  flex: 0 0 auto !important;
  flex-direction: row !important;
  align-items: flex-start !important;
  justify-content: flex-start !important;
  gap: 8px !important;
}
/* head 里包着标题+说明的那个 <div>：摊平后二者成为 head 的直接 flex 项，
   DOM 顺序正好是 标题 → 说明 → 预设按钮。
   必须排除 .srs__presets —— 它自己也是 div，一旦被 contents 摊平，
   它的 flex-direction:column 就失效，四个 chip 会横排成一行而不是竖排一列。 */
html[data-locale='mn'] .srs--vip.srs--vip .srs__head > div:not(.srs__presets) { display: contents !important; }
html[data-locale='mn'] .srs--vip.srs--vip .srs__title,
html[data-locale='mn'] .srs--vip.srs--vip .srs__sub {
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  -webkit-text-orientation: mixed !important;
  white-space: nowrap !important;
  flex: 0 0 auto !important;
  margin: 0 !important;
}
html[data-locale='mn'] .srs--vip.srs--vip .srs__presets {
  flex: 0 0 auto !important;
  /* 四个预设按钮竖排成一列（用户要求「像之前一样竖起来」） */
  display: flex !important;
  flex-direction: column !important;
  align-items: flex-start !important;
  gap: 4px !important;
}
html[data-locale='mn'] .srs--vip.srs--vip .srs__line {
  grid-column: 4 / 7 !important;
  grid-row: 1 !important;
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  max-height: 12rem !important;
  flex: 0 0 auto !important;
  width: auto !important;
  margin: 0 !important;
  align-items: flex-start !important;
  gap: 4px !important;
}
html[data-locale='mn'] .srs--vip.srs--vip .srs__chart {
  grid-column: 1 / -1 !important;
  grid-row: 2 !important;
  width: auto !important;
  min-width: 0 !important;
  height: auto !important;
  padding: 0 3rem 0 0 !important;
  gap: 6px !important;
}
html[data-locale='mn'] .srs--vip.srs--vip .srs__bar { max-width: 100% !important; }
/* ② 编辑区：两组字段都用 contents 摊平，11 个字段按 4 列一行、从第 4 行起排
   （第 1 行 = 标题+间隔说明，第 2 行 = 图表，第 3 行留空作间隔） */
html[data-locale='mn'] .srs--vip.srs--vip .srs__grid,
html[data-locale='mn'] .srs--vip.srs--vip .srs__grid--all { display: contents !important; }
/* 主 4 项：第 4 行 1..4 列 */
html[data-locale='mn'] .srs--vip.srs--vip .srs__grid:not(.srs__grid--all) > .srs__field:nth-child(1) { grid-column: 1 !important; grid-row: 4 !important; }
html[data-locale='mn'] .srs--vip.srs--vip .srs__grid:not(.srs__grid--all) > .srs__field:nth-child(2) { grid-column: 2 !important; grid-row: 4 !important; }
html[data-locale='mn'] .srs--vip.srs--vip .srs__grid:not(.srs__grid--all) > .srs__field:nth-child(3) { grid-column: 3 !important; grid-row: 4 !important; }
html[data-locale='mn'] .srs--vip.srs--vip .srs__grid:not(.srs__grid--all) > .srs__field:nth-child(4) { grid-column: 4 !important; grid-row: 4 !important; }
/* 全部参数 7 项：第 5 行 1..4 列、第 6 行 1..3 列 */
html[data-locale='mn'] .srs--vip.srs--vip .srs__grid--all > .srs__field:nth-child(1) { grid-column: 1 !important; grid-row: 5 !important; }
html[data-locale='mn'] .srs--vip.srs--vip .srs__grid--all > .srs__field:nth-child(2) { grid-column: 2 !important; grid-row: 5 !important; }
html[data-locale='mn'] .srs--vip.srs--vip .srs__grid--all > .srs__field:nth-child(3) { grid-column: 3 !important; grid-row: 5 !important; }
html[data-locale='mn'] .srs--vip.srs--vip .srs__grid--all > .srs__field:nth-child(4) { grid-column: 4 !important; grid-row: 5 !important; }
html[data-locale='mn'] .srs--vip.srs--vip .srs__grid--all > .srs__field:nth-child(5) { grid-column: 1 !important; grid-row: 6 !important; }
html[data-locale='mn'] .srs--vip.srs--vip .srs__grid--all > .srs__field:nth-child(6) { grid-column: 2 !important; grid-row: 6 !important; }
html[data-locale='mn'] .srs--vip.srs--vip .srs__grid--all > .srs__field:nth-child(7) { grid-column: 3 !important; grid-row: 6 !important; }
/* 按钮：字段区右侧（第 5/6 列），跨第 4..6 行垂直居中 */
html[data-locale='mn'] .srs--vip.srs--vip .srs__more { grid-column: 5 !important; grid-row: 4 / 7 !important; align-self: center !important; }
html[data-locale='mn'] .srs--vip.srs--vip .srs__actions { grid-column: 6 !important; grid-row: 4 / 7 !important; align-self: center !important; }
html[data-locale='mn'] .srs--vip.srs--vip .srs__field {
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  -webkit-text-orientation: mixed !important;
  display: flex !important;
  flex-direction: row !important;
  align-items: flex-start !important;
  justify-content: flex-start !important;
  flex: 0 0 auto !important;
  width: auto !important;
  /* 给一竖列文字留够宽度（标签/滑块/数值是竖着叠的一列，宽约一字幅），
     13px 时竖排文字会互相压字。 */
  min-width: 2.4rem !important;
  max-height: 13rem !important;
  gap: 4px !important;
  font-size: .7rem !important;
}
html[data-locale='mn'] .srs--vip.srs--vip .srs__label,
html[data-locale='mn'] .srs--vip.srs--vip .srs__val {
  white-space: nowrap !important;
  font-size: .7rem !important;
  line-height: 1.15 !important;
}
/* 竖排滑杆：Chromium 下 writing-mode:vertical-lr + direction:rtl 把轨道转成竖向 */
html[data-locale='mn'] .srs--vip.srs--vip .srs__field input[type='range'] {
  writing-mode: vertical-lr !important;
  direction: rtl !important;
  width: 1rem !important;
  height: 6rem !important;
  min-width: 0 !important;
  flex: 0 0 auto !important;
  accent-color: #58cc02 !important;
  margin: 0 !important;
}
html[data-locale='mn'] .srs--vip.srs--vip .srs__more,
html[data-locale='mn'] .srs--vip.srs--vip .srs-btn {
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  -webkit-text-orientation: mixed !important;
  white-space: nowrap !important;
  font-size: .66rem !important;
  padding: 5px 3px !important;
  line-height: 1.2 !important;
  height: auto !important;
}
html[data-locale='mn'] .srs--vip.srs--vip .srs__more {
  /* 与保存/恢复默认按钮一起，在字段区右侧垂直居中（旧值 start 会把它顶到最上面） */
  align-self: center !important;
  background: transparent !important;
  border: 0 !important;
  /* 「全部参数（11 项）」是虚线文字按钮：竖排后下划线跑到左侧，和字之间有
     一段空隙、上下也各留了内边距，看起来松松垮垮。收紧字号 / 行距 / 内边距，
     并让虚线下划贴近文字。 */
  font-size: .6rem !important;
  line-height: 1 !important;
  padding: 0 !important;
  margin: 0 !important;
  letter-spacing: 0 !important;
  /* 竖排文字的「下划线」落在字列左侧：offset 归零、厚度压到 1px，
     虚线就贴着字，不再像截图里那样隔开一截。 */
  text-underline-offset: 0 !important;
  text-decoration-thickness: 1px !important;
}
html[data-locale='mn'] .srs--vip.srs--vip .srs__actions {
  display: flex !important;
  flex-direction: row !important;
  align-items: flex-start !important;
  gap: 6px !important;
  flex: 0 0 auto !important;
}
/* grid--all 已改为 contents：原来「独占第 3 行 + 限高滚动 + 虚线分隔」是截图里
   下方那组滑块和上面断开、中间空一大截的原因，这里全部取消。 */
html[data-locale='mn'] .srs--vip.srs--vip .srs__grid--all {
  border-top: 0 !important;
  margin-top: 0 !important;
  padding-top: 0 !important;
  max-height: none !important;
  overflow: visible !important;
}
/* 说明文字独占字段区最后一行，不挤进「一行组合」里 */
html[data-locale='mn'] .srs--vip.srs--vip .srs__note {
  /* 说明文字原本横排、横跨多列，min-content 会把列撑到 141px，
     连带字段区整行溢出卡片。改成竖排窄列（限高折行）就不撑列宽了。 */
  grid-column: 1 / 5 !important;
  grid-row: 7 !important;
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  max-height: 10rem !important;
  width: auto !important;
  font-size: .62rem !important;
  line-height: 1.4 !important;
}

/* 6-4b 错词本卡片：内容别顶出卡边。
       注意：模板里这些类都是「双类名 + !important」（.weak-card.weak-card），
       这里必须同样写双类，单类压不过它。
       竖排下两个按钮并排会横向吃掉一截宽度，卡片撑不住就溢到边框外面，
       这里把按钮改成上下两颗，卡片按列宽收进去。 */
html[data-locale='mn'] .weak-card.weak-card {
  width: 100% !important;
  box-sizing: border-box !important;
  min-width: 0 !important;
  justify-content: flex-start !important;
  align-content: flex-start !important;
  flex-wrap: wrap !important;
  gap: 8px !important;
}
html[data-locale='mn'] .weak-card__num.weak-card__num { font-size: 1.3rem !important; }
html[data-locale='mn'] .weak-card__key.weak-card__key { font-size: .66rem !important; }
html[data-locale='mn'] .weak-card__note.weak-card__note {
  font-size: .62rem !important;
  line-height: 1.5 !important;
  margin: 0 !important;
}
html[data-locale='mn'] .weak-card__btns.weak-card__btns > .mini-btn {
  font-size: .58rem !important;
  padding: 3px 2px !important;
  line-height: 1.2 !important;
}
html[data-locale='mn'] .weak-card__btns.weak-card__btns {
  writing-mode: horizontal-tb !important;
  display: flex !important;
  flex-direction: column !important;
  align-items: flex-start !important;
  gap: 4px !important;
}
html[data-locale='mn'] .weak-card__btns.weak-card__btns > .mini-btn {
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
}

/* 6-4c 背单词（.study-line）：模板没有这个区块，真实 DOM 是
         [小标题] [说明] [按钮] 三块各自占满列宽、竖着叠，
         按钮本身还是横条（宽 50×高 24，里面塞竖排白字，很挤）。
         按截图要求改成一条横线、顶端对齐：
           · 小标题（背单词）在最左，说明紧跟其右；
           · 按钮竖起来（writing-mode: vertical-lr，盒子随文字变窄变高），
             贴在说明右侧。
         视图窄时说明会自己往右折列，不会把按钮挤出去。
         只加语言前缀，中文 / EN 完全不受影响。 */
html[data-locale='mn'] .study-line {
  writing-mode: horizontal-tb !important;
  display: flex !important;
  flex-direction: row !important;
  align-items: flex-start !important;
  justify-content: flex-start !important;
  gap: 12px !important;
  /* 与上面「今日单词卡」拉开一点距离：原来两块几乎贴在一起，
     说明文字最长的那一列还会顶到卡片下边缘里。 */
  margin-top: .75rem !important;
  padding-top: .25rem !important;
}
/* 竖排 inline-block 在行内按 vertical-align:middle 对齐时，个子高的那列会被
   往上顶出行盒（截图里有一列戳进上面的卡片）。改 top 后所有列都从行顶起。 */
html[data-locale='mn'] .study-line .mn-run {
  vertical-align: top !important;
}
html[data-locale='mn'] .study-line > .panel__lead,
html[data-locale='mn'] .study-line > .panel__note {
  flex: 0 0 auto !important;
  width: auto !important;
  max-width: none !important;
  margin: 0 !important;
  padding: 0 !important;
}
/* 按钮：竖排窄胶囊。panel__fs 原样式带 margin-left:auto（本意是顶到面板右上角），
   在横排里会把它甩到最右，这里归零；宽度交给文字撑。 */
html[data-locale='mn'] .study-line > .panel__fs {
  flex: 0 0 auto !important;
  margin: 0 !important;
  width: auto !important;
  height: auto !important;
  display: inline-block !important;
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  -webkit-text-orientation: mixed !important;
  white-space: nowrap !important;
  padding: 6px 4px !important;
  border-radius: 8px !important;
  font-size: .66rem !important;
  line-height: 1.2 !important;
  letter-spacing: normal !important;
  align-self: flex-start !important;
}

/* 6-5 学习面板：三列各自流式竖排（2026-11-25 重写）。
   以前是第 1/3 列 display:contents 摊平成网格项，再把「背单词」「个人记录」
   「错词本」用 grid-row 硬塞进第 2 列。网格行是跨列共享的 —— 第 1 列那张很高的
   单词卡会把整行撑高，于是「背单词」压在「今日记录」上、「错词本」被顶到几百 px
   之外，看起来就是三块挤在一起、下面还空一大片。
   现在「背单词」直接写进第 2 列的 DOM（MainView.vue），三列各是一个 flex 列，
   块与块在同一列里自然向下排、间距统一：
     第 1 列 今天的任务 / 今日单词卡
     第 2 列 今日记录 / 背单词 / 个人记录 / 错词本
     第 3 列 记忆曲线
   不再有跨列摆放，也就不可能互相压住。 */
html[data-locale='mn'] .panel__body > .panel__cols {
  display: grid !important;
  grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
  grid-auto-rows: auto !important;
  align-items: start !important;
  gap: 14px !important;
}
html[data-locale='mn'] .panel__body > .panel__cols > .panel__col {
  display: flex !important;
  flex-direction: column !important;
  align-items: stretch !important;
  justify-content: flex-start !important;
  gap: 12px !important;
  min-width: 0 !important;
  height: auto !important;
}
/* 一列里的每一块：不放大、不缩、不自己加外边距，间距只由上面那条 gap 决定 */
html[data-locale='mn'] .panel__body > .panel__cols > .panel__col > .task-line,
html[data-locale='mn'] .panel__body > .panel__cols > .panel__col > .wordcard-line,
html[data-locale='mn'] .panel__body > .panel__cols > .panel__col > .record-line,
html[data-locale='mn'] .panel__body > .panel__cols > .panel__col > .study-line,
html[data-locale='mn'] .panel__body > .panel__cols > .panel__col > .personal-line,
html[data-locale='mn'] .panel__body > .panel__cols > .panel__col > .weakcard-line {
  margin: 0 !important;
  flex: 0 0 auto !important;
  align-self: stretch !important;
  justify-content: flex-start !important;
}
/* 小节标题的 margin-top（1.2rem / 1.6rem）会叠在列间距上，块和块之间就一宽一窄；
   三块现在靠列间距对齐，标题的上边距一律归零。 */
html[data-locale='mn'] .panel__body > .panel__cols > .panel__col .panel__lead {
  margin-top: 0 !important;
}
html[data-locale='mn'] .panel__body > .panel__cols > .panel__col > .study-srs {
  margin-top: 0 !important;
  align-self: stretch !important;
}

/* 6-4a 个人记录这一列现在多挂了「错词本」，不能再让它 stretch 撑满
       （撑满会把错词本推到列底，中间空一大块） */
html[data-locale='mn'] .panel__body > .panel__cols > .panel__col > .personal-line,
html[data-locale='mn'] .panel__body > .panel__cols > .panel__col > .weakcard-line {
  flex: 0 0 auto !important;
}

/* 6-4 个人记录：数值（11天 / 1小时5分钟）必须是一根竖线到底，
       不能被拆成「11 | 天」两列。标签也一样，不再半路折到第二列。 */
html[data-locale='mn'] .personal-lines { align-items: flex-start !important; }
html[data-locale='mn'] .personal-lines .line { align-items: center !important; justify-content: flex-start !important; }
/* 模板给标签和数值都限了高（.line__key 6rem / .line__key .mn-run 6rem /
   .line__val height 1.5rem）。竖排下"高度"就是"这一列能有多长"，
   限高 = 写满就被折到右边另起一列 —— 于是「累计打卡」变两列、
   「1 小时 9 分钟」拆成 1 和 9 两根。
   这里把高度限制全部撤掉，让每个标签真的是一竖到底（卡片跟着变高，
   和「今日记录」那四张卡的观感一致）。 */
html[data-locale='mn'] .personal-lines .line__key,
html[data-locale='mn'] .personal-lines .line__key .mn-run {
  max-height: none !important;
  height: auto !important;
}
html[data-locale='mn'] .personal-lines .line__val {
  height: auto !important;
  max-height: none !important;
}
/* 时长那种「1 小时 9 分钟」是多段拼的，每段一个 .mn-run；竖排下会被
   当成并列的两列。这里让它们退回行内，顺着同一列往下写。 */
html[data-locale='mn'] .personal-lines .line__val .mn-run,
html[data-locale='mn'] .personal-lines .line__val > span {
  display: inline !important;
  writing-mode: vertical-lr !important;
}
html[data-locale='mn'] .personal-lines .line__key {
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  white-space: nowrap !important;
  display: block !important;
}
html[data-locale='mn'] .personal-lines .line__val {
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  white-space: nowrap !important;
  display: block !important;
  font-size: 1rem !important;
  font-weight: 700 !important;
  line-height: 1.1 !important;
  color: var(--ink) !important;
}

/* 6-4d 个人记录：整张卡改成一根竖线（对齐「今日记录」参考图）。
   6-4 那组选择器写的是 .personal-lines .line__val（两个类），压不过模板的
   .personal-lines.personal-lines .line__val（三个类）+ !important —— 所以模板的
   height:1.5rem / display:flex / writing-mode:horizontal-tb 一直在生效：
   数字横排、单位 .mn-run 竖排，就成了截图里「11 | 天」「1 | 9 | 小时」拆列。
   这里类名全部加倍，真正覆盖；再把 .line 本身改成竖排 flex row ——
   writing-mode 会把 flex 主轴转成从上往下，标签、数字、单位顺着同一列写到底。 */
html[data-locale='mn'] .personal-lines.personal-lines .line {
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  display: flex !important;
  flex-direction: row !important;
  align-items: flex-start !important;
  justify-content: flex-start !important;
  flex: 0 0 auto !important;
  gap: .35rem !important;
  width: auto !important;
  min-width: 0 !important;
  padding: .625rem .375rem !important;
}
html[data-locale='mn'] .personal-lines.personal-lines .line__key.line__key,
html[data-locale='mn'] .personal-lines.personal-lines .line__val.line__val {
  display: block !important;
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  -webkit-text-orientation: mixed !important;
  white-space: nowrap !important;
  height: auto !important;
  max-height: none !important;
  width: auto !important;
  flex: 0 0 auto !important;
  vertical-align: top !important;
}
/* 数值里的数字是裸文本、单位是 .mn-run；全改成行内并继承竖排，
   它们才会排在同一列（时长那种多段也是一样）。 */
html[data-locale='mn'] .personal-lines.personal-lines .line__val.line__val .mn-run,
html[data-locale='mn'] .personal-lines.personal-lines .line__val.line__val > span,
html[data-locale='mn'] .personal-lines.personal-lines .line__val--dur.line__val--dur > * {
  display: inline !important;
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  vertical-align: baseline !important;
}

/* 6-6 查词结果（2026-11-25）：词典释义竖起来、放到词头右侧。
   模板把 .entry__meaning 强制 horizontal-tb（中文释义须可读），
   但用户要求蒙文界面下释义竖排，和词头并排（词头左、释义右）。
   只作用于标准词典的 .entry--dict；自己的词库条目不动。 */
html[data-locale='mn'] .entry--dict.entry--dict {
  display: grid !important;
  grid-template-columns: max-content minmax(0, 1fr) !important;
  align-items: start !important;
  gap: 10px !important;
}
html[data-locale='mn'] .entry--dict.entry--dict > .entry__top {
  grid-column: 1 !important;
  grid-row: 1 !important;
  display: flex !important;
  flex-direction: column !important;
  align-items: flex-start !important;
  gap: 4px !important;
  min-width: 0 !important;
}
html[data-locale='mn'] .entry--dict.entry--dict > .entry__meaning--runs {
  grid-column: 2 !important;
  grid-row: 1 !important;
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  -webkit-text-orientation: mixed !important;
  max-height: 14rem !important;
  min-width: 0 !important;
  margin: 0 !important;
  line-height: 1.6 !important;
}

/* 6-7 主题互通（2026-11-25）：让蒙文界面的文字/强调色/边框/背景跟着
   「界面风格」皮肤走，和中文/英文界面用同一套主题。
   模板把 --ink / --green-ink / --line 等钉成固定值，所以切皮肤时蒙文界面
   文字颜色不变、看着像"主题失效"。这里在非 Aero 皮肤下把这些变量改指向
   skins.css 的令牌（--brand-accent-* 是 skins 专门留的接口）。
   Aero 不触发 —— 保持原来的样子一行不改。 */
html[data-locale='mn'][data-skin]:not([data-skin='aero']) {
  --green: var(--brand-accent, #58cc02) !important;
  --green-deep: var(--brand-accent-ink, #46a302) !important;
  --green-ink: var(--brand-accent-ink, #3f8f02) !important;
  --ink: var(--read-fg, #24313f) !important;
  --ink-soft: var(--read-fg-2, #5a6b7d) !important;
  --ink-faint: var(--read-fg-3, #8a97a5) !important;
  --line: var(--sk-card-border-color, #e3eaf2) !important;
}
/* 蒙文界面里的蓝绿竖线、选中态等写死的绿色，也换成当前主题强调色 */
html[data-locale='mn'][data-skin]:not([data-skin='aero']) .side-nav__item.side-nav__item.is-active {
  color: var(--brand-accent-ink, #35780a) !important;
}
html[data-locale='mn'][data-skin]:not([data-skin='aero']) .mn-run.mn-run {
  background: var(--sk-mn-bg, transparent) !important;
  border-left-color: var(--brand-accent-line, var(--sk-mn-border, transparent)) !important;
}
/* 背景：蒙文界面的页面底跟随皮肤（body 的 --sk-page-bg 规则在 skins.css，
   这里补一条更高优先级，确保蒙文层的 body 规则不盖掉它）。 */
html[data-locale='mn'][data-skin]:not([data-skin='aero']) body {
  background-color: var(--sk-page-bg) !important;
  background-image: var(--sk-page-image) !important;
  background-attachment: fixed !important;
}

/* 6-8 今日单词卡的控制条（2026-11-25）：竖起来，放到单词卡右侧。
   模板把 .wcard 排成「卡片在上、← 1/8 → 翻面 一排按钮在下」。
   这里把 .wcard 变成一行：卡片 flex:1 在左，控制条在右；控制条自身
   flex-column，按钮文字也转竖排 —— 竖排里 ← 会转成 ↑、→ 转成 ↓，
   正好对上「上一张 / 下一张」在竖排界面里的方向。 */
html[data-locale='mn'] .wcard {
  display: flex !important;
  flex-direction: row !important;
  align-items: stretch !important;
  gap: .6rem !important;
}
html[data-locale='mn'] .wcard__stage {
  flex: 1 1 auto !important;
  min-width: 0 !important;
}
html[data-locale='mn'] .wcard__nav {
  flex: 0 0 auto !important;
  display: flex !important;
  flex-direction: column !important;
  align-items: center !important;
  justify-content: center !important;
  gap: .4rem !important;
}
html[data-locale='mn'] .wcard__nav .wcard__btn,
html[data-locale='mn'] .wcard__nav .wcard__pos {
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  -webkit-text-orientation: mixed !important;
  white-space: nowrap !important;
  line-height: 1.1 !important;
  letter-spacing: .05em !important;
}
html[data-locale='mn'] .wcard__nav .wcard__btn {
  width: auto !important;
  min-width: 0 !important;
  padding: .4rem .3rem !important;
}

/* 6-9 面板标题栏的「全屏」按钮（2026-11-25）：文字竖排。
   .panel__head 是横排 flex（面板号 / 标题 / 全屏），全屏按钮靠 margin-left:auto
   顶到最右；它里面的文字原来还是横排，放在整套竖排界面里就显得突兀。
   这里把按钮自己转成竖排窄胶囊：宽度交给文字撑、高度随字数；标题栏改成垂直居中，
   否则 baseline 对齐碰上竖排文字会把按钮顶到标题下方。 */
html[data-locale='mn'] .panel__head {
  align-items: center !important;
}
/* 皮肤层给标题栏按钮写了 padding/font-size（带 !important，权重 0,5,1），
   所以这里再补一条带 [data-skin] 的规则（0,6,1）专管尺寸，否则竖排胶囊仍被撑宽。 */
html[data-locale='mn'][data-skin] .panel__head.panel__head > .panel__fs.panel__fs,
html[data-locale='mn'] .panel__head > .panel__fs.panel__fs {
  flex: 0 0 auto !important;
  margin-left: auto !important;
  width: auto !important;
  height: auto !important;
  display: inline-block !important;
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  -webkit-text-orientation: mixed !important;
  white-space: nowrap !important;
  padding: .5rem .3rem !important;
  border-radius: .5rem !important;
  font-size: .68rem !important;
  line-height: 1.2 !important;
  letter-spacing: normal !important;
}

/* 6-10 「输入分享码」弹窗（2026-11-25）：横排表单改成竖排一列一列。
   原来弹窗是竖向堆叠的窄卡片（标题 / 副标题 / 横长的码牌 / 提示 / 按钮），
   在竖排界面里整块还是横着长的。现在改成一张横向卡片，从左到右按阅读顺序
   排成若干竖列：
     标题 | 副标题 | 竖起来的码牌 | 提示 | 取消·打开
   标题和副标题并排（副标题在右）；码牌转 90°（writing-mode: vertical-lr）变成
   窄高的竖条，ABCD-EFGH 自上而下；按钮列在码牌右侧。关闭按钮脱离文档流钉在右上角，
   否则它会跟着标题列一起被推来推去。 */
html[data-locale='mn'] .scd.scd {
  width: auto !important;
  max-width: 92vw !important;
  flex-direction: row !important;
  flex-wrap: wrap !important;
  align-items: flex-start !important;
  gap: 1.1rem !important;
  position: relative !important;
}
/* 标题 + 副标题：两列并排，副标题在右 */
html[data-locale='mn'] .scd-head.scd-head {
  flex: 0 0 auto !important;
  display: block !important;
  padding: 0 1.6rem 0 0 !important;
}
html[data-locale='mn'] .scd-head > div {
  display: flex !important;
  flex-direction: row !important;
  align-items: flex-start !important;
  gap: .8rem !important;
}
html[data-locale='mn'] .scd-title.scd-title,
html[data-locale='mn'] .scd-sub.scd-sub {
  margin: 0 !important;
  flex: 0 0 auto !important;
}
html[data-locale='mn'] .scd-close.scd-close {
  position: absolute !important;
  top: .9rem !important;
  right: .9rem !important;
  margin: 0 !important;
}
/* 码牌：竖起来 —— 窄高、虚线、等宽字自上而下 */
html[data-locale='mn'] .scd-input.scd-input {
  flex: 0 0 auto !important;
  width: 3.2rem !important;
  height: 13rem !important;
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  -webkit-text-orientation: mixed !important;
  padding: .6rem .5rem !important;
  font-size: 1.1rem !important;
  letter-spacing: .14em !important;
  text-align: center !important;
}
html[data-locale='mn'] .scd-hint.scd-hint {
  flex: 0 0 auto !important;
  margin: 0 !important;
}
/* 按钮列：原来的顶部分隔线在横排里会变成一道竖线压在最上面，去掉 */
html[data-locale='mn'] .scd-actions.scd-actions {
  flex: 0 0 auto !important;
  border-top: 0 !important;
  padding-top: 0 !important;
  align-self: center !important;
}

/* 6-11 操作提示浮层 .toast（2026-11-25）：横长条改成竖排窄条。
   .toast 在 MainView.vue 里是 scoped 样式：固定在底部居中、padding .6/1.1rem、
   max-width 28rem 的一条横消息。在整页竖排的界面里它仍然横着读，很突兀。
   这里只覆盖排版，位置（left 50% / bottom 2rem / translateX(-50%) / toast-in 动画）
   全部沿用组件里的，不另写：
     - writing-mode: vertical-rl —— 中文竖排习惯，万一要换行，第一列在最右；
     - 尺寸由高度决定：去掉 max-width，改 max-height（视口不足时自动换列，不会顶出屏幕）；
     - padding 上下多、左右少：竖排里上下是行的两端；
     - 字号略放大、加字距，单列窄条才不会糊成一条。
   注：不要加 text-combine-upright —— 实测会把整串挤成一个直立方块，高度直接塌掉。 */
html[data-locale='mn'] .toast.toast {
  writing-mode: vertical-rl !important;
  text-orientation: mixed !important;
  -webkit-text-orientation: mixed !important;
  max-width: none !important;
  max-height: min(70vh, 26rem) !important;
  padding: 1.1rem .62rem !important;
  font-size: .9rem !important;
  line-height: 1.45 !important;
  letter-spacing: .08em !important;
  border-radius: .6rem !important;
  overflow: hidden !important;
}
/* 6-12 页面蒙文校对（CopyView / .cv-*，2026-11-25）：底部动作条挪到右侧，
   变成一整列竖按钮。
   组件原本是竖向三段：头 / 中间（左区域 + 右清单）/ 底部窄条 .cv-bar。
   这里把 .cv 改成两列网格：左列装头 + 中间，右列（跨满两行）就是动作条，
   按钮各自 writing-mode: vertical-lr，从上往下排、整列垂直居中。
   右侧留 2.8rem 的 padding：mn 界面里 .appfoot 变成 fixed 的竖排脚注，
   钉在视口右边（约 34px 宽），不留位置动作条会被它压住。

   顺带修掉一个必现的塌陷：头部说明 .cv-head__sub 是两句长蒙文，竖排后
   变成一根 600+px 的长柱，把 .cv-body 挤成 0 高（清单整块看不见）。
   现在说明改成横排 flex、每个 .mn-run 限高 6rem（自动折成几列短柱），
   头部从 677px 收到 138px，清单能正常显示、内部自己滚动。 */
html[data-locale='mn'] .cv {
  padding-right: 2.8rem !important;
  display: grid !important;
  grid-template-columns: minmax(0, 1fr) auto !important;
  grid-template-rows: auto minmax(0, 1fr) !important;
  column-gap: .7rem !important;
  row-gap: .6rem !important;
}
html[data-locale='mn'] .cv-head { grid-column: 1 !important; grid-row: 1 !important; }
html[data-locale='mn'] .cv-body { grid-column: 1 !important; grid-row: 2 !important; }

/* 动作条 → 右侧竖导轨 */
html[data-locale='mn'] .cv-bar.cv-bar {
  grid-column: 2 !important;
  grid-row: 1 / -1 !important;
  display: flex !important;
  flex-direction: column !important;
  flex-wrap: nowrap !important;
  align-items: center !important;
  justify-content: center !important;
  gap: .55rem !important;
  padding: .5rem .35rem !important;
  max-height: 100% !important;
  overflow-y: auto !important;
}
html[data-locale='mn'] .cv-bar__acts {
  display: flex !important;
  flex-direction: column !important;
  flex-wrap: nowrap !important;
  align-items: center !important;
  gap: .35rem !important;
}
html[data-locale='mn'] .cv-bar__acts .cv-btn {
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  -webkit-text-orientation: mixed !important;
  white-space: nowrap !important;
  padding: .45rem .3rem !important;
  font-size: .72rem !important;
  line-height: 1.2 !important;
}
html[data-locale='mn'] .cv-bar__n,
html[data-locale='mn'] .cv-bar__saved {
  writing-mode: vertical-lr !important;
  text-orientation: mixed !important;
  white-space: nowrap !important;
}

/* 头部说明：别再长成一根柱子把页面挤塌 */
html[data-locale='mn'] .cv-head__sub.cv-head__sub {
  max-width: none !important;
  display: flex !important;
  flex-direction: row !important;
  align-items: flex-start !important;
  gap: .6rem !important;
}
html[data-locale='mn'] .cv-head__sub .mn-run { max-height: 6rem !important; }
`

/**
 * ⑦ 分辨率自适应（放在最后，且选择器权重高于模板的 html[data-locale='mn']）。
 *
 * 设计基准 = 1500×950 / 16px。上面的 scalePx 已把所有 px 变成等价 rem，
 * 因此只要 html 的 font-size 随视口变化，侧栏、面板、卡片、间距、字号、
 * 圆角、按钮……每个模块都会一起等比缩放，不再出现
 *   · 小屏 / 低分辨率：模块顶出面板、要滚动才看得全；
 *   · 大屏 / 高 DPI：模块还是原来那么大，下半屏空一大片。
 *
 * 宽、高各算一次缩放，取较小的那个，保证两个方向都不溢出：
 *   宽度项 (100vw - 10px) * 16 / 1490  —— 10px 是轨道/面板的固定留白；
 *   高度项 (100vh - 10px) * 16 / 950   —— 950 是基准分辨率下内容的实测高度。
 * 1500×950 时结果 ≈ 15.8px（与模板 16px 差 1%，肉眼无差），
 * 1366×768 ≈ 12.8px、2560×1440 ≈ 24px，模块刚好铺满可用高。
 * --mn-fit 是断点微调（模板在 641–1150px 会多折一行，需要再收一点）。
 * 注：模板原文就有 html{font-size:16px !important}，本来就会盖掉用户在
 *   「文字格式 → 界面缩放」里设的内联根字号；这里维持同一行为，不改设置语义。
 * clamp 的 9px / 30px 是极端窗口下的可读性下限与 4K 上限。
 *
 * 只作用于 html[data-locale='mn']，中文 / 英文界面完全不受影响。
 */
const responsive = `

/* ═══════════ ⑦ 分辨率自适应：每个模块随视口等比缩放 ══════════════════
   scalePx() 已把模板与兼容层里的 px 常量换成 16px 基准的 rem；
   这里只改根字号，所有模块（宽度/高度/间距/字号/圆角/边框）一起联动。 */
html[data-locale='mn'][data-locale='mn'] {
  --mn-fit: 1;
  font-size: clamp(9px, calc(min(calc((100vw - 10px) * 16 / 1490), calc((100vh - 10px) * 16 / 950)) * var(--mn-fit)), 30px) !important;
}

/* 641–1150px：模板自己的断点会把「公共资源」折成一整行，内容比宽屏多一行，
   等比缩放后再乘 0.93，避免底部留一截需要滚动。 */
@media (min-width: 641px) and (max-width: 1150px) {
  html[data-locale='mn'][data-locale='mn'] { --mn-fit: .93 !important; }
}

/* 超窄窗口（<=640px 走移动抽屉）：别让缩放把字号压到看不清，
   同时让内容自己纵向排，不再强行挤三列。 */
@media (max-width: 640px) {
  html[data-locale='mn'][data-locale='mn'] { font-size: 12px !important; }
  html[data-locale='mn'] .panel__body > .panel__cols.panel__cols {
    grid-template-columns: minmax(0, 1fr) !important;
    grid-template-rows: auto !important;
  }
  html[data-locale='mn'] .panel__body > .panel__cols > .panel__col.panel__col:nth-child(1),
  html[data-locale='mn'] .panel__body > .panel__cols > .panel__col.panel__col:nth-child(2),
  html[data-locale='mn'] .panel__body > .panel__cols > .panel__col:nth-child(3) > .weakcard-line.weakcard-line,
  html[data-locale='mn'] .panel__body > .panel__cols > .panel__col:nth-child(3) > .study-srs.study-srs {
    grid-column: auto !important;
    grid-row: auto !important;
  }
}

/* 矮窗口：高度项已经主导缩放，这里兜底允许面板内部纵向滚动，
   避免极端比例（如 1920×600）时内容被裁掉。 */
html[data-locale='mn'] .panel.panel { overflow-y: auto !important; }
`

writeFileSync(out, scalePx(header + transform(raw) + footer) + responsive, 'utf8')
console.log('generated', fileURLToPath(out), 'from', src)
