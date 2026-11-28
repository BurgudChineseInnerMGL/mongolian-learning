/**
 * 零依赖 PNG 编码 + 手写笔迹栅格化。
 *
 * 为什么需要它：手写笔记在前端是**矢量**（点序列），HTML / Markdown 里可以直接画成
 * SVG，但 Word 和 PDF 那条路要的是位图。装不了 canvas / sharp 这类原生模块，
 * 所以这里自己画：把线段按圆头笔刷铺到 RGBA 缓冲里，再按 PNG 规范打包。
 *
 * 只做两件事，不追求通用：
 *   · renderStrokes(strokes, w, h) → RGBA（透明底）
 *   · encodePng(w, h, rgba) → Buffer
 *
 * 抗锯齿靠"到线段的距离"算覆盖率，不是暴力超采样 —— 笔迹边缘够干净，
 * 而且耗时只和笔画面积成正比（一张 1000×600 的手写页通常在 30ms 内）。
 */
import { deflateSync } from 'node:zlib'

/* ── CRC32（PNG 与 ZIP 共用）────────────────────────────────────── */
let CRC_TABLE = null
function crcTable() {
  if (CRC_TABLE) return CRC_TABLE
  CRC_TABLE = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    CRC_TABLE[n] = c >>> 0
  }
  return CRC_TABLE
}

export function crc32(buf, seed = 0) {
  const table = crcTable()
  let c = (seed ^ 0xffffffff) >>> 0
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/* ── PNG ────────────────────────────────────────────────────────── */
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}

/** RGBA 字节 → PNG。每行前置 filter=0（不做行间预测，手写图压缩率本来就一般） */
export function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type: truecolor + alpha
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace

  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/* ── 颜色 ───────────────────────────────────────────────────────── */
const NAMED = {
  black: [17, 24, 28],
  white: [255, 255, 255],
  red: [224, 49, 49],
  blue: [30, 102, 204],
  green: [47, 158, 68],
  gray: [134, 142, 150],
}

function parseColor(value) {
  const v = String(value ?? '').trim().toLowerCase()
  if (NAMED[v]) return NAMED[v]
  let m = /^#([0-9a-f]{3})$/.exec(v)
  if (m) return [...m[1]].map((c) => parseInt(c + c, 16))
  m = /^#([0-9a-f]{6})$/.exec(v)
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16))
  return NAMED.black
}

/* ── 笔迹栅格化 ───────────────────────────────────────────────────
   strokes: [{ c: '#22303c', w: 4, pts: [[x, y, pressure], ...] }]
   坐标是**逻辑坐标**（和前端画布一致），scale 决定输出分辨率。 */
export function renderStrokes(strokes, width, height, { scale = 2, background = null } = {}) {
  const W = Math.max(1, Math.round(width * scale))
  const H = Math.max(1, Math.round(height * scale))
  const buf = Buffer.alloc(W * H * 4)
  if (background) {
    const [r, g, b] = parseColor(background)
    for (let i = 0; i < W * H; i++) {
      buf[i * 4] = r
      buf[i * 4 + 1] = g
      buf[i * 4 + 2] = b
      buf[i * 4 + 3] = 255
    }
  }

  const blend = (px, py, color, alpha) => {
    if (px < 0 || py < 0 || px >= W || py >= H || alpha <= 0) return
    const i = (py * W + px) * 4
    const a = Math.min(1, alpha)
    const dstA = buf[i + 3] / 255
    const outA = a + dstA * (1 - a)
    if (outA <= 0) return
    for (let k = 0; k < 3; k++) {
      const src = color[k]
      const dst = buf[i + k]
      buf[i + k] = Math.round((src * a + dst * dstA * (1 - a)) / outA)
    }
    buf[i + 3] = Math.round(outA * 255)
  }

  /** 在一点盖一个圆（半径 r，按距离算覆盖率） */
  const stamp = (cx, cy, r, color, alpha = 1) => {
    const rr = Math.max(0.6, r)
    const x0 = Math.max(0, Math.floor(cx - rr - 1))
    const x1 = Math.min(W - 1, Math.ceil(cx + rr + 1))
    const y0 = Math.max(0, Math.floor(cy - rr - 1))
    const y1 = Math.min(H - 1, Math.ceil(cy + rr + 1))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx
        const dy = y + 0.5 - cy
        const d = Math.sqrt(dx * dx + dy * dy)
        const cover = Math.min(1, Math.max(0, rr - d + 0.5))
        if (cover > 0) blend(x, y, color, cover * alpha)
      }
    }
  }

  for (const s of Array.isArray(strokes) ? strokes : []) {
    const pts = Array.isArray(s?.pts) ? s.pts : []
    if (pts.length === 0) continue
    const color = parseColor(s.c)
    const baseW = Math.max(0.5, Number(s.w) || 3)
    const alpha = Number.isFinite(s.o) ? Number(s.o) : 1
    const eraser = s.m === 'erase'
    const rgb = eraser ? [255, 255, 255] : color

    const at = (p) => [p[0] * scale, p[1] * scale, Number.isFinite(p[2]) ? p[2] : 1]
    if (pts.length === 1) {
      const [x, y, pr] = at(pts[0])
      stamp(x, y, (baseW * (0.45 + 0.55 * pr) * scale) / 2, rgb, alpha)
      continue
    }
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0, p0] = at(pts[i - 1])
      const [x1, y1, p1] = at(pts[i])
      const dist = Math.hypot(x1 - x0, y1 - y0)
      // 采样步长 = 半径的一半，保证相邻圆有重叠、不出现断续
      const rAvg = (baseW * scale) / 2
      const stepLen = Math.max(0.7, rAvg * 0.45)
      const steps = Math.max(1, Math.ceil(dist / stepLen))
      for (let k = 0; k <= steps; k++) {
        const t = k / steps
        const pr = p0 + (p1 - p0) * t
        const r = (baseW * (0.45 + 0.55 * pr) * scale) / 2
        stamp(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, r, rgb, alpha)
      }
    }
  }
  return buf
}

/** 手写页 → PNG。导出 DOCX / 预览用 */
export function strokesToPng(strokes, width, height, opts = {}) {
  const scale = opts.scale ?? 2
  const W = Math.max(1, Math.round(width * scale))
  const H = Math.max(1, Math.round(height * scale))
  const rgba = renderStrokes(strokes, width, height, { ...opts, scale })
  return { png: encodePng(W, H, rgba), width: W, height: H }
}
