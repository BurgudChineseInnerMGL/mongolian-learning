<script setup lang="ts">
/**
 * 手写画布（P4.20）—— 支持 Apple Pencil / 手写笔 / 鼠标 / 手指。
 *
 * 几个必须做对的细节：
 *   · **压感**：`PointerEvent.pressure` 在笔上有效（0–1），鼠标恒为 0.5。
 *     笔宽 = 基准 × (0.45 + 0.55×压感)，下笔轻的地方细，符合写字习惯。
 *   · **高采样**：Apple Pencil 一帧会攒好几个点，用 `getCoalescedEvents()`
 *     全部取出来，否则快速划动会变成折线。
 *   · **防误触**：手写时手掌会先落下。规则是「用笔之后 1.5 秒内不认手指」，
 *     并且可以整体设成"只认笔"（平板写字时最省心）。
 *   · **坐标**：笔画存**逻辑坐标**（0–width / 0–height），画布 CSS 宽度变化
 *     只改缩放，不改数据 —— 换个屏幕宽度笔记不会变形，导出的 SVG/PNG 也不会。
 *   · `touch-action: none`：不加的话在平板上写字会变成滚页面。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { HandStroke } from '@/types'

const props = withDefaults(
  defineProps<{
    strokes: HandStroke[]
    width?: number
    height?: number
    color?: string
    size?: number
    tool?: 'pen' | 'eraser'
    bg?: 'plain' | 'grid' | 'line'
    readOnly?: boolean
    /** 只认笔（手指不画，只能滚动） */
    penOnly?: boolean
  }>(),
  {
    width: 1000,
    height: 620,
    color: '#22303c',
    size: 4,
    tool: 'pen',
    bg: 'plain',
    readOnly: false,
    penOnly: false,
  }
)

const emit = defineEmits<{
  (e: 'update:strokes', value: HandStroke[]): void
  (e: 'change'): void
}>()

const canvasEl = ref<HTMLCanvasElement | null>(null)
const wrapEl = ref<HTMLDivElement | null>(null)
const drawing = ref(false)

let ctx: CanvasRenderingContext2D | null = null
/** 画布缩放：逻辑坐标 → 设备像素 */
let scale = 1
let dpr = 1
let current: HandStroke | null = null
let lastPenAt = 0
let resizeObs: ResizeObserver | null = null

const local = ref<HandStroke[]>([...props.strokes])
watch(
  () => props.strokes,
  (next) => {
    local.value = [...(next ?? [])]
    redraw()
  },
  { deep: false }
)

function strokePath(c: CanvasRenderingContext2D, s: HandStroke) {
  const pts = s.pts
  if (!pts.length) return
  c.lineCap = 'round'
  c.lineJoin = 'round'
  const first = pts[0]
  if (!first) return
  if (pts.length === 1) {
    c.beginPath()
    c.arc(first[0] * scale, first[1] * scale, Math.max(0.6, (s.w * scale) / 2), 0, Math.PI * 2)
    c.fillStyle = s.c
    c.fill()
    return
  }
  // 用二次曲线在相邻点之间取中点，线条不会在采样点处出现硬折角
  for (let i = 1; i < pts.length; i++) {
    // noUncheckedIndexedAccess 下 pts[i] 是 `[...] | undefined`：长度已经卡过，
    // 这里只是让类型收窄，continue 实际上不会发生
    const cur = pts[i]
    const before = pts[i - 1]
    if (!cur || !before) continue
    const [x0, y0, p0] = before
    const [x1, y1, p1] = cur
    const mx = ((x0 + x1) / 2) * scale
    const my = ((y0 + y1) / 2) * scale
    c.beginPath()
    c.strokeStyle = s.c
    c.lineWidth = Math.max(0.4, s.w * (0.45 + 0.55 * (p0 + p1) / 2) * scale)
    if (i === 1) {
      c.moveTo(x0 * scale, y0 * scale)
    } else {
      const older = pts[i - 2]
      const px = older ? older[0] : x0
      const py = older ? older[1] : y0
      c.moveTo(((px + x0) / 2) * scale, ((py + y0) / 2) * scale)
    }
    c.quadraticCurveTo(x0 * scale, y0 * scale, mx, my)
    c.stroke()
    void p1
  }
}

function redraw() {
  const canvas = canvasEl.value
  if (!canvas || !ctx) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  for (const s of local.value) strokePath(ctx, s)
}

function resize() {
  const canvas = canvasEl.value
  const wrap = wrapEl.value
  if (!canvas || !wrap) return
  dpr = Math.min(2.5, window.devicePixelRatio || 1)
  const cssW = wrap.clientWidth || 1
  const cssH = (cssW * props.height) / props.width
  canvas.style.height = `${cssH}px`
  canvas.width = Math.round(cssW * dpr)
  canvas.height = Math.round(cssH * dpr)
  ctx = canvas.getContext('2d')
  scale = (cssW * dpr) / props.width
  redraw()
}

function toLogical(e: PointerEvent): [number, number, number] {
  const canvas = canvasEl.value
  if (!canvas) return [0, 0, 0.5]
  const rect = canvas.getBoundingClientRect()
  const x = ((e.clientX - rect.left) / rect.width) * props.width
  const y = ((e.clientY - rect.top) / rect.height) * props.height
  // 鼠标的 pressure 在按住时是 0.5，笔才有真实值
  const p = e.pointerType === 'pen' ? Math.max(0.05, Math.min(1, e.pressure || 0.5)) : 0.5
  return [Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(p * 100) / 100]
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax
  const dy = by - ay
  const len = dx * dx + dy * dy
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/** 橡皮：整条笔画判断，比"擦掉一小段"更符合手写笔记的预期（撤销也更好理解） */
function eraseAt(x: number, y: number) {
  const threshold = Math.max(6, props.size * 2)
  const kept = local.value.filter((s) => {
    const pts = s.pts
    const first = pts[0]
    if (!first) return false
    if (pts.length === 1) return Math.hypot(first[0] - x, first[1] - y) > threshold
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]
      const b = pts[i]
      if (!a || !b) continue
      if (distToSegment(x, y, a[0], a[1], b[0], b[1]) < threshold) return false
    }
    return true
  })
  if (kept.length !== local.value.length) {
    local.value = kept
    emit('update:strokes', kept)
    emit('change')
    redraw()
  }
}

function shouldIgnore(e: PointerEvent) {
  if (props.readOnly) return true
  if (e.pointerType === 'pen') {
    lastPenAt = Date.now()
    return false
  }
  if (e.pointerType === 'touch') {
    // 用过笔之后的 1.5 秒内，手指一定是手掌
    if (props.penOnly || Date.now() - lastPenAt < 1500) return true
    return false
  }
  return e.button !== 0 // 鼠标只认左键
}

function onDown(e: PointerEvent) {
  if (shouldIgnore(e)) return
  e.preventDefault()
  const canvas = canvasEl.value
  canvas?.setPointerCapture?.(e.pointerId)
  const [x, y, p] = toLogical(e)

  if (props.tool === 'eraser') {
    drawing.value = true
    eraseAt(x, y)
    return
  }
  drawing.value = true
  current = { c: props.color, w: props.size, pts: [[x, y, p]] }
  const c = ctx
  if (c) {
    c.beginPath()
    c.arc(x * scale, y * scale, Math.max(0.6, (props.size * (0.45 + 0.55 * p) * scale) / 2), 0, Math.PI * 2)
    c.fillStyle = props.color
    c.fill()
  }
}

function onMove(e: PointerEvent) {
  if (!drawing.value) return
  const [x, y, p] = toLogical(e)
  if (props.tool === 'eraser') {
    eraseAt(x, y)
    return
  }
  if (!current) return
  const events = e.getCoalescedEvents?.() ?? []
  const points: [number, number, number][] = events.length
    ? events.map((ev) => toLogical(ev as PointerEvent))
    : [[x, y, p]]

  const c = ctx
  const pts = current.pts
  for (const point of points) {
    const prev = pts[pts.length - 1]
    pts.push(point)
    // onDown 一定先塞了一个点，所以 prev 实际不会缺；这里只为过类型
    if (!prev) continue
    if (c) {
      c.beginPath()
      c.strokeStyle = current.c
      c.lineWidth = Math.max(0.4, current.w * (0.45 + 0.55 * (prev[2] + point[2]) / 2) * scale)
      c.lineCap = 'round'
      c.lineJoin = 'round'
      c.moveTo(prev[0] * scale, prev[1] * scale)
      c.lineTo(point[0] * scale, point[1] * scale)
      c.stroke()
    }
  }
  e.preventDefault()
}

function onUp(e: PointerEvent) {
  if (!drawing.value) return
  drawing.value = false
  canvasEl.value?.releasePointerCapture?.(e.pointerId)
  if (props.tool === 'eraser' || !current) return
  if (current.pts.length > 0) {
    const next = [...local.value, current]
    local.value = next
    emit('update:strokes', next)
    emit('change')
  }
  current = null
}

onMounted(() => {
  resize()
  resizeObs = new ResizeObserver(() => resize())
  if (wrapEl.value) resizeObs.observe(wrapEl.value)
})

onBeforeUnmount(() => {
  resizeObs?.disconnect()
})

defineExpose({ redraw })
</script>

<template>
  <div ref="wrapEl" class="pen" :class="[`pen--${bg}`, { 'pen--readonly': readOnly }]">
    <canvas
      ref="canvasEl"
      class="pen__canvas"
      :style="{ aspectRatio: `${width} / ${height}` }"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @pointerleave="onUp"
      @contextmenu.prevent
    />
    <span class="pen__size">{{ width }} × {{ height }}</span>
  </div>
</template>

<style scoped>
.pen {
  position: relative;
  width: 100%;
  border-radius: 10px;
  background: #fff;
  border: 1px solid #e3e7dc;
  overflow: hidden;
}
/* 底纹画在容器上，不进 canvas —— 这样导出的手写图是干净的透明/白底 */
.pen--grid {
  background-image: linear-gradient(rgb(0 0 0 / 0.06) 1px, transparent 1px),
    linear-gradient(90deg, rgb(0 0 0 / 0.06) 1px, transparent 1px);
  background-size: 24px 24px;
}
.pen--line {
  background-image: repeating-linear-gradient(
    to bottom,
    transparent 0 27px,
    rgb(0 0 0 / 0.08) 27px 28px
  );
}
.pen__canvas {
  display: block;
  width: 100%;
  touch-action: none;
  cursor: crosshair;
}
.pen--readonly .pen__canvas {
  cursor: default;
}
.pen__size {
  position: absolute;
  right: 6px;
  bottom: 4px;
  font-size: 0.6rem;
  color: #8a8a8a;
  pointer-events: none;
}
</style>
