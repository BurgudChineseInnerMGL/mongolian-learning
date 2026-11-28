/**
 * 粒子文字场景 —— 由 `reference/粒子特效`（Kenneth Cachia 的 Shape Shifter）移植。
 *
 * 原效果：把文字画到离屏 canvas 上按网格采样出"有墨"的格子，每格一个圆点粒子；
 * 切换形状（switchShape）时粒子带缓动飞向新位置，多出来的点飞散淡出、
 * 不够的点在中心新生 —— 这套形变动画就是本文件的核心。
 *
 * 本文件在移植基础上解决了两件事：
 *  1. **竖排蒙文的光栅化**：蒙文字形是按竖排设计的，浏览器在横排文本里会把整串
 *     字形顺时针转 90°，所以只要 `rotate(Math.PI / 2)` 再 `fillText` 就是标准竖排
 *     （与 writing-mode: vertical-lr 的渲染一致，已实测比对）。
 *  2. **多列排版 —— 规则和查词页完全同源**（`utils/mongolian.ts` + `styles/mongolian.css`）：
 *     · 词切分走 `mnLayoutWords()`：标点跟在词尾、NNBSP+ZWJ 的后缀不拆词；
 *     · 词距 = **NNBSP 自己的宽度**（CSS 的 word-spacing 不作用于 U+202F，
 *       只有 U+0020 才吃它），所以绝不能在这个宽度上再叠 0.3em；
 *     · **一列画一次 fillText**，不能逐词画：NNBSP 是"后缀连接"信号，
 *       拆成多段会让后缀（ᠤ / ᠪᠠᠷ / ᠶᠢ …）丢掉词中形；
 *     · 列距 = `line-height`(1.4em)，不是随便给的 1.5；
 *     · 断列只发生在词边界，且标点（U+1800–U+180E 等 CL 类）不许落在列首；
 *     · 字号不是"能撑多大撑多大"：一句短问候语在查词页里是一行连续竖排，
 *       这里也一样 —— 只有拆列能让字号至少翻一倍时才拆，否则保持单列。
 *
 * 之前这里自己写了一套规则（按普通空格切词、列距 1.5、字撑满整个盒子），
 * 结果同一句「ᠰᠠᠢᠨ ᠦᠦ᠃」在查词页是一行、在首屏被拆成两列 200px 的大字，
 * 两个词中间隔了半屏 —— 这就是"规则错了"。
 */

import { MN_LINE_HEIGHT, MN_WORD_SPACING, mnLayoutWords } from '@/utils/mongolian'

const TAU = Math.PI * 2

interface Cell {
  x: number
  y: number
}

interface Shape {
  text: string
  cells: Cell[]
  /** 采样网格间距，决定这组粒子的大小 */
  gap: number
}

interface Dot {
  x: number
  y: number
  tx: number
  ty: number
  z: number
  tz: number
  a: number
  ta: number
  e: number
  phase: number
  /** 目标是否有效（false = 这个点要去画布外淡出） */
  live: boolean
}

export interface ParticleSceneSize {
  width: number
  height: number
  dots: number
}

export interface ParticleTextOptions {
  /** 多个形状，按顺序 switchTo */
  shapes: string[]
  fontFamily?: string
  /** 采样间距 = 目标高度 / 该值，越大越稀 */
  densityDivisor?: number
  maxDots?: number
  dprCap?: number
  /** 竖排的列间距（相对字号）；不传就读 CSS 的 --mn-col */
  lineHeight?: number
  /** 词距（相对字号）；不传就读 CSS 的 --mn-word */
  wordSpacing?: number
}

/** 读 :root 上的数值型自定义属性（--mn-word / --mn-col 之类） */
function readCssNumber(name: string, fallback: number): number {
  if (typeof document === 'undefined') return fallback
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  const n = Number.parseFloat(raw)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export class ParticleTextScene {
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  /** 原始文案（setTexts 会换掉它，所以不能 readonly） */
  private texts: string[]
  private readonly fontFamily: string
  private readonly densityDivisor: number
  private readonly maxDots: number
  private readonly dprCap: number
  private readonly lineHeight: number
  private readonly wordSpacing: number
  private readonly fontWeight: number

  private shapes: Shape[] = []
  private dots: Dot[] = []
  private current = 0

  private cssWidth = 1
  private cssHeight = 1
  private raf = 0
  private running = false
  private disposed = false
  private settleOnly = false

  constructor(canvas: HTMLCanvasElement, options: ParticleTextOptions) {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D 不可用')
    this.canvas = canvas
    this.ctx = ctx
    this.texts = [...options.shapes]
    // 字体跟全站统一走 --font-mn：用户在「文字格式」里换了蒙文字体，
    // 粒子文字（首屏）也要跟着换，不能写死白体。
    const cssMnFont =
      typeof document === 'undefined'
        ? ''
        : getComputedStyle(document.documentElement).getPropertyValue('--font-mn').trim()
    this.fontFamily = options.fontFamily || cssMnFont || '"Noto Sans Mongolian", "Mongolian Baiti", "Segoe UI", sans-serif'
    this.densityDivisor = options.densityDivisor ?? 150
    this.maxDots = options.maxDots ?? 6000
    this.dprCap = options.dprCap ?? 2
    // 列距 / 词距跟全站蒙文同一套参数：用户在「文字格式」里调了，粒子文字也跟着变
    this.lineHeight =
      options.lineHeight && options.lineHeight > 0
        ? options.lineHeight
        : readCssNumber('--mn-col', MN_LINE_HEIGHT)
    this.wordSpacing =
      options.wordSpacing && options.wordSpacing >= 0
        ? options.wordSpacing
        : readCssNumber('--mn-word', MN_WORD_SPACING)
    // 字重也跟 --mn-weight（「文字格式」里的蒙文粗细）；字距恒为 normal —— 蒙文连写不能拉字距
    this.fontWeight = readCssNumber('--mn-weight', 400)
  }

  /** 和 CSS 里同一个字体串：字重 + 字号 + 字体栈（量宽和绘制必须一致） */
  private fontSpec(fontPx: number): string {
    return `${this.fontWeight} ${fontPx}px ${this.fontFamily}`
  }

  setSettleOnly(value: boolean) {
    this.settleOnly = value
    if (value) this.settle()
  }

  /**
   * 换文案（P4.29：首屏大字可以在 /copy 里改，改完文案会异步回来）。
   *
   * 和 switchTo 的区别：switchTo 是"同一批文字换形状"（播形变动画），
   * 这里是**文字内容本身变了**，形变没有意义 —— 直接按新文字重采样、落到当前形状。
   * 画布还没尺寸（字体未就绪）时只记下文案，等 resize() 时一起采样。
   */
  setTexts(texts: string[]) {
    if (this.disposed) return
    const same = texts.length === this.texts.length && texts.every((t, i) => t === this.texts[i])
    if (same) return
    this.texts = texts
    if (this.cssWidth > 1 && this.cssHeight > 1) {
      this.resize(this.cssWidth, this.cssHeight, this.current)
    }
  }

  /** 按画布尺寸重新采样所有形状，并直接切到 index（不播动画） */
  resize(cssWidth: number, cssHeight: number, index = this.current): ParticleSceneSize {
    this.cssWidth = Math.max(1, Math.round(cssWidth))
    this.cssHeight = Math.max(1, Math.round(cssHeight))

    const dpr = Math.min(window.devicePixelRatio || 1, this.dprCap)
    this.canvas.width = Math.round(this.cssWidth * dpr)
    this.canvas.height = Math.round(this.cssHeight * dpr)
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    this.shapes = this.texts.map((text) => this.sampleShape(text))
    this.dots = []
    this.current = index
    this.spawnShape(index)
    this.render(performance.now())
    return { width: this.cssWidth, height: this.cssHeight, dots: this.dots.length }
  }

  /** 切到第 index 个形状，带形变动画 */
  switchTo(index: number) {
    if (this.disposed || index === this.current) return
    const shape = this.shapes[index]
    if (!shape) return
    this.current = index
    this.morphTo(shape)
  }

  /* ────────────────────────── 采样 ────────────────────────── */

  private measureCtx(): CanvasRenderingContext2D | null {
    const c = document.createElement('canvas')
    return c.getContext('2d')
  }

  /**
   * 把一段文字排成竖排（必要时多列）并采样成粒子（坐标为画布内、已居中）。
   *
   * 排版的每一条都对齐 `styles/mongolian.css`：
   *   词距 = NNBSP 自身宽度（word-spacing 不作用于 U+202F）；列距 = line-height(1.4em)；
   *   断列只在词边界，标点不落列首；文本短到能一行放下时就是一行。
   */
  private sampleShape(text: string): Shape {
    const empty: Shape = { text, cells: [], gap: 6 }
    const ctx = this.measureCtx()
    if (!ctx || !text.trim() || this.cssWidth <= 0 || this.cssHeight <= 0) return empty

    // 词切分/标点归位全走全站同一套规则，不再自己 split(' ')
    const words = mnLayoutWords(text)
    if (words.length === 0) return empty

    const boxW = this.cssWidth
    const boxH = this.cssHeight
    // 留 2px 余量：measureText 取整、亚像素累积都可能刚好溢出 1px
    const maxLen = Math.max(8, boxH - 2)
    const maxWidth = Math.max(8, boxW - 2)

    /* 度量：先在 100px 下量好，二分搜字号时按比例缩放就够精确；
       定稿后再按真实字号量一次，避免一列里几十个词累加出偏差。 */
    ctx.font = this.fontSpec(100)
    const emAdv = words.map((w) => ctx.measureText(w.text).width / 100)
    /* 词距 = 分隔符自身的宽度 + word-spacing，但 **word-spacing 只作用于 U+0020**。
       实测（Edge/Chrome）：
         · `ᠪᠦᠬᠦᠠ<U+202F>ᠤ` 的宽度，word-spacing 0 → 0.3em 一点没变；
         · 换成普通空格 U+0020，加 0.3em 就正好宽出 0.3em × 空格个数。
       也就是说蒙文词距**就是 NNBSP 自己的宽度**（100px 下 16.26），
       再叠 0.3em 会把词缝拉到查词页的三倍宽 —— 这正是之前"看着还是不对"的原因。
       只有中蒙/英蒙交界那种真正的空格才吃 word-spacing。 */
    const emSep = words.map((w) => (w.gap ? ctx.measureText(w.gap).width / 100 : 0))
    const emGap = words.map(
      (w, i) => emSep[i]! + this.wordSpacing * (w.gap.match(/ /g)?.length ?? 0)
    )
    const emCol = this.lineHeight

    /**
     * 给定每个词的宽度和每个词前的词距，按词断列。
     * 返回每列的词下标；任一列超过列长、或总宽超出画布时返回 null。
     */
    const wrap = (adv: number[], gapPx: number[], fontPx: number): number[][] | null => {
      const cols: number[][] = []
      let cur: number[] = []
      let len = 0
      for (let i = 0; i < adv.length; i++) {
        const a = adv[i]!
        const add = cur.length ? gapPx[i]! + a : a
        // 标点（glueBefore）绝不放到新列首 —— 宁可让这一列多挤一点点
        if (cur.length && len + add > maxLen && !words[i]!.glueBefore) {
          cols.push(cur)
          cur = [i]
          len = a
        } else {
          cur.push(i)
          len += add
        }
      }
      if (cur.length) cols.push(cur)

      for (const col of cols) {
        let l = 0
        for (let k = 0; k < col.length; k++) l += (k ? gapPx[col[k]!]! : 0) + adv[col[k]!]!
        if (l > maxLen) return null // 单个词就比一列长 → 这个字号放不下
      }
      if (cols.length * emCol * fontPx > maxWidth) return null
      return cols
    }

    const wrapAt = (fontPx: number) =>
      wrap(
        emAdv.map((a) => a * fontPx),
        emGap.map((g) => g * fontPx),
        fontPx
      )

    // ① 放得下的最大字号（能拆几列就拆几列）
    let lo = 6
    let hi = Math.max(24, boxH)
    if (!wrapAt(lo)) return empty
    let fMax = lo
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2
      if (wrapAt(mid)) {
        fMax = mid
        lo = mid
      } else {
        hi = mid
      }
    }

    // ② 仍然单列的最大字号
    let a1 = 6
    let b1 = fMax
    let fOne = 0
    for (let i = 0; i < 20; i++) {
      const mid = (a1 + b1) / 2
      const cols = wrapAt(mid)
      if (cols && cols.length === 1) {
        fOne = mid
        a1 = mid
      } else {
        b1 = mid
      }
    }

    /* 拆列的判定：只有"拆了能让字号至少大一倍"才拆。
       否则两个词的问候语会被拆成两列、中间隔出半屏空白，
       而它在查词页里明明是一行连续的竖排。 */
    const fontPx = fOne >= fMax * 0.5 ? fOne : fMax
    if (!(fontPx > 0)) return empty

    // 定稿字号下的精确度量（画和断列都用它，保证不错位）
    ctx.font = this.fontSpec(fontPx)
    const adv = words.map((w) => ctx.measureText(w.text).width)
    const gapPx = words.map((w) =>
      w.gap
        ? ctx.measureText(w.gap).width + this.wordSpacing * fontPx * (w.gap.match(/ /g)?.length ?? 0)
        : 0
    )
    const cols = wrap(adv, gapPx, fontPx) ?? wrapAt(fontPx)
    if (!cols) return empty

    // 光栅化：每列单独画（rotate 90° 后沿 +x 推进就是自上而下）
    const colW = emCol * fontPx
    const offW = Math.ceil(cols.length * colW + fontPx)
    const offH = Math.ceil(boxH + fontPx)
    const off = document.createElement('canvas')
    off.width = offW
    off.height = offH
    const octx = off.getContext('2d', { willReadFrequently: true })
    if (!octx) return empty
    octx.fillStyle = '#fff'
    octx.font = this.fontSpec(fontPx)
    octx.textAlign = 'left'
    // 基线固定在列中线上（middle 用的是字体固定的 ascent/descent，不会逐词跳动）
    octx.textBaseline = 'middle'
    /* 中蒙/英蒙交界那种真正的 U+0020 才吃 word-spacing（NNBSP 不吃）。
       注意 measureText() 不认 ctx.wordSpacing，只有绘制认 ——
       所以排版时按"空格个数 × wordSpacing"自己加，绘制时再把同一个值交给 ctx，
       两边才对得上。 */
    ;(octx as CanvasRenderingContext2D & { wordSpacing?: string }).wordSpacing =
      `${this.wordSpacing * fontPx}px`
    for (let c = 0; c < cols.length; c++) {
      const col = cols[c]!
      /* 整列**一次** fillText —— 绝不能逐词画。
         NNBSP 不只是"窄空格"，它是"后缀连接"信号：整形引擎靠它把后缀
         （ᠤ / ᠪᠠᠷ / ᠶᠢ …）接到前一个词的词干上，取**词中形**。
         逐词 fillText 等于每词都另起一段，后缀退回独立形 ——
         实测「ᠪᠦᠬᠦᠠ<NNBSP>ᠤ」的 ᠤ 会从"碗形"变成一个带点的竖笔，
         和查词页（整串一个 text node）明显不一样。 */
      const colText = col.map((wi, k) => (k ? words[wi]!.gap : '') + words[wi]!.text).join('')
      octx.save()
      octx.translate(c * colW + colW / 2, fontPx * 0.5)
      octx.rotate(Math.PI / 2)
      octx.fillText(colText, 0, 0)
      octx.restore()
    }

    const pixels = octx.getImageData(0, 0, offW, offH).data
    let gap = Math.max(2, Math.round(boxH / this.densityDivisor))
    let cells: Cell[] = []
    for (let attempt = 0; attempt < 4; attempt++) {
      cells = []
      for (let gy = 0; gy < offH; gy += gap) {
        const yEnd = Math.min(gy + gap, offH)
        for (let gx = 0; gx < offW; gx += gap) {
          const xEnd = Math.min(gx + gap, offW)
          let ink = false
          for (let y = gy; y < yEnd && !ink; y++) {
            const row = y * offW
            for (let x = gx; x < xEnd; x++) {
              const alpha = pixels[(row + x) * 4 + 3]
              if (alpha !== undefined && alpha > 120) {
                ink = true
                break
              }
            }
          }
          if (ink) cells.push({ x: gx + gap / 2, y: gy + gap / 2 })
        }
      }
      if (cells.length === 0 || cells.length <= this.maxDots) break
      gap = Math.round(gap * Math.sqrt(cells.length / this.maxDots)) + 1
    }
    if (cells.length === 0) return empty

    // 居中到画布
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const c of cells) {
      if (c.x < minX) minX = c.x
      if (c.y < minY) minY = c.y
      if (c.x > maxX) maxX = c.x
      if (c.y > maxY) maxY = c.y
    }
    const offX = (this.cssWidth - (maxX - minX + gap)) / 2
    const offY = (this.cssHeight - (maxY - minY + gap)) / 2
    const centered = cells.map((c) => ({
      x: c.x - minX + offX,
      y: c.y - minY + offY,
    }))
    return { text, cells: centered, gap }
  }

  /* ────────────────────────── 粒子 ────────────────────────── */

  private makeDot(x: number, y: number, gap: number): Dot {
    return {
      x,
      y,
      tx: x,
      ty: y,
      z: gap * 0.5,
      tz: gap * 0.45,
      a: 0,
      ta: 0.5,
      e: 0.09,
      phase: Math.random() * TAU,
      live: true,
    }
  }

  /** 首次成形：所有粒子从画面中心"炸开"到目标位置（和原来的绕圈飞入不一样） */
  private spawnShape(index: number) {
    const shape = this.shapes[index]
    if (!shape) return
    const cx = this.cssWidth / 2
    const cy = this.cssHeight / 2
    const n = shape.cells.length
    this.dots = []
    for (let i = 0; i < n; i++) {
      const cell = shape.cells[i]!
      const dot = this.makeDot(cx + (Math.random() - 0.5) * 24, cy + (Math.random() - 0.5) * 24, shape.gap)
      dot.tx = cell.x
      dot.ty = cell.y
      dot.tz = shape.gap * 0.45 * (0.75 + Math.random() * 0.5)
      dot.ta = 0.55 + Math.random() * 0.45
      dot.e = 0.055 + Math.random() * 0.055
      this.dots.push(dot)
    }
    if (this.settleOnly) this.settle()
  }

  /** 形变：粒子飞向新形状；多的点飞散淡出，少的点在中心新生 */
  private morphTo(shape: Shape) {
    const targets = shape.cells
    const cx = this.cssWidth / 2
    const cy = this.cssHeight / 2
    const n = targets.length

    // 目标顺序打乱，形变看起来更自然（原实现也是随机取）
    const order = targets.map((_, i) => i)
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[order[i], order[j]] = [order[j]!, order[i]!]
    }

    for (let i = 0; i < n; i++) {
      const cell = targets[order[i]!]!
      const dot = this.dots[i] ?? this.makeDot(cx, cy, shape.gap)
      if (!this.dots[i]) this.dots.push(dot)
      dot.tx = cell.x
      dot.ty = cell.y
      dot.tz = shape.gap * 0.45 * (0.75 + Math.random() * 0.5)
      dot.ta = 0.55 + Math.random() * 0.45
      dot.e = 0.075 + Math.random() * 0.06
      dot.live = true
      // 形变时先"鼓"一下再收回来，看起来像有弹性
      if (dot.a > 0.05) dot.z = Math.max(dot.z, dot.tz * 2.1)
    }

    // 多出来的点：甩到画面外并淡出
    for (let i = n; i < this.dots.length; i++) {
      const dot = this.dots[i]!
      if (!dot.live) continue
      dot.tx = cx + (Math.random() - 0.5) * this.cssWidth * 1.8
      dot.ty = cy + (Math.random() - 0.5) * this.cssHeight * 1.8
      dot.ta = 0
      dot.tz = shape.gap * 0.25
      dot.e = 0.05
      dot.live = false
    }
  }

  settle() {
    for (const d of this.dots) {
      d.x = d.tx
      d.y = d.ty
      d.z = d.tz
      d.a = d.ta
    }
  }

  /* ────────────────────────── 渲染 ────────────────────────── */

  private draw(time: number) {
    const ctx = this.ctx
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight)
    // 用普通混合（不用 lighter）：参考本身就是白点在浅色渐变上，叠加混合会直接糊成白块
    ctx.globalCompositeOperation = 'source-over'
    // 站点整体换成浅色「纸墨」主题了 —— 原来的暖奶白在纸色底上等于隐形，
    // 改用深青（和强调色同族），在米白纸上清晰可读。
    ctx.fillStyle = '#58cc02'

    for (const d of this.dots) {
      if (d.a < 0.01 && d.ta < 0.01) continue

      const dx = d.tx - d.x
      const dy = d.ty - d.y
      const dist = Math.sqrt(dx * dx + dy * dy)
      if (dist > 0.4) {
        const step = d.e * dist
        d.x += (dx / dist) * step
        d.y += (dy / dist) * step
      } else {
        d.x = d.tx
        d.y = d.ty
      }
      d.z += (d.tz - d.z) * 0.08
      d.a += (d.ta - d.a) * 0.07

      // 到位后极轻微地浮动，避免完全静止像一张图
      const arrived = d.live && dist < 1.6
      const wobX = arrived ? Math.sin(time * 0.0011 + d.phase) * 1.1 : 0
      const wobY = arrived ? Math.cos(time * 0.0014 + d.phase * 1.6) * 1.1 : 0

      ctx.globalAlpha = d.a
      ctx.beginPath()
      ctx.arc(d.x + wobX, d.y + wobY, d.z, 0, TAU)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }

  render(time: number) {
    if (this.disposed) return
    this.draw(time)
  }

  start() {
    if (this.running || this.disposed || this.settleOnly) return
    this.running = true
    const loop = (t: number) => {
      if (!this.running) return
      this.raf = requestAnimationFrame(loop)
      this.draw(t)
    }
    this.raf = requestAnimationFrame(loop)
  }

  stop() {
    this.running = false
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  dispose() {
    this.stop()
    this.disposed = true
    this.dots = []
    this.shapes = []
    this.ctx.setTransform(1, 0, 0, 1, 0, 0)
    this.canvas.width = 1
    this.canvas.height = 1
  }
}
