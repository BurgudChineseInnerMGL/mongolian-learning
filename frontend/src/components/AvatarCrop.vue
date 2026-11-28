<script setup lang="ts">
/**
 * 头像裁剪。
 *
 * 交互：方块窗口固定，图片在下面**拖动 + 缩放**（像大多数 App 的头像裁剪）。
 * 确认时把窗口对应的源区域画进 256×256 的 canvas，输出 PNG/JPEG 的 data URL。
 *
 * 为什么在客户端裁：服务端只有 1MB 的请求体上限（base64 还要膨胀 1.37 倍），
 * 先裁成正方形再压到 256px，传上去的一定是又小又方正的一张图。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
const { t } = useI18nStore()

const props = defineProps<{ file: File }>()
const emit = defineEmits<{ (e: 'done', dataUrl: string): void; (e: 'cancel'): void }>()

/** 窗口边长（正方形裁剪） */
const VIEW = 260
/** 输出边长 */
const OUT = 256

const imgEl = ref<HTMLImageElement | null>(null)
const objectUrl = ref('')
const natural = ref({ w: 0, h: 0 })
const zoom = ref(1)
const offset = ref({ x: 0, y: 0 })
const failed = ref('')

/** 图片按 cover 铺满窗口的基础倍率 */
const baseScale = computed(() => {
  const { w, h } = natural.value
  if (!w || !h) return 1
  return Math.max(VIEW / w, VIEW / h)
})

/** 当前实际倍率 */
const scale = computed(() => baseScale.value * zoom.value)

/** 把位移限制在"图片始终盖满窗口"的范围内 */
function clampOffset() {
  const { w, h } = natural.value
  const s = scale.value
  const minX = VIEW - w * s
  const minY = VIEW - h * s
  offset.value = {
    x: Math.min(0, Math.max(minX, offset.value.x)),
    y: Math.min(0, Math.max(minY, offset.value.y)),
  }
}

function reset() {
  const { w, h } = natural.value
  if (!w || !h) return
  const s = scale.value
  // 居中：让图片中心对准窗口中心
  offset.value = { x: (VIEW - w * s) / 2, y: (VIEW - h * s) / 2 }
  clampOffset()
}

/* ── 实时预览 ───────────────────────────────────
   之前用 background-position: center 是**假的**：不管拖到哪、缩到多少，
   它永远显示图片正中 ✗ —— 完全预判不了裁出来是什么。
   现在用 canvas 画"窗口对应的那块区域"，和最终输出同一套坐标。 */
const previewEl = ref<HTMLCanvasElement | null>(null)

function drawPreview() {
  const img = imgEl.value
  const canvas = previewEl.value
  if (!img || !canvas || !natural.value.w) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const s = scale.value
  const sx = -offset.value.x / s
  const sy = -offset.value.y / s
  const sSize = VIEW / s
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, sx, sy, sSize, sSize, 0, 0, canvas.width, canvas.height)
}

// 位移 / 缩放 / 图片加载完成 → 重画预览（放到下一帧，等样式生效）
watch([offset, zoom, () => natural.value.w], () => {
  requestAnimationFrame(() => drawPreview())
})

/* ── 拖动 ─────────────────────────────────────── */
let dragging = false
let start = { x: 0, y: 0 }
let startOffset = { x: 0, y: 0 }

function onDown(e: PointerEvent) {
  dragging = true
  start = { x: e.clientX, y: e.clientY }
  startOffset = { ...offset.value }
  ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
}

function onMove(e: PointerEvent) {
  if (!dragging) return
  offset.value = {
    x: startOffset.x + (e.clientX - start.x),
    y: startOffset.y + (e.clientY - start.y),
  }
  clampOffset()
}

function onUp(e: PointerEvent) {
  dragging = false
  ;(e.target as HTMLElement).releasePointerCapture?.(e.pointerId)
}

function onZoom(value: number) {
  const { w, h } = natural.value
  // 以窗口中心为锚点缩放，手感更像原生裁剪
  const cx = (VIEW / 2 - offset.value.x) / scale.value
  const cy = (VIEW / 2 - offset.value.y) / scale.value
  zoom.value = value
  const s = scale.value
  offset.value = { x: VIEW / 2 - cx * s, y: VIEW / 2 - cy * s }
  clampOffset()
  void w
  void h
}

/* ── 确认：把窗口区域画出来 ───────────────────── */
function confirm() {
  const img = imgEl.value
  if (!img) return
  const s = scale.value
  const sx = -offset.value.x / s
  const sy = -offset.value.y / s
  const sSize = VIEW / s

  const canvas = document.createElement('canvas')
  canvas.width = OUT
  canvas.height = OUT
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    failed.value = '浏览器不支持 canvas'
    return
  }
  ctx.drawImage(img, sx, sy, sSize, sSize, 0, 0, OUT, OUT)
  // 有透明通道的保留 PNG，其余转 JPEG（体积小很多）
  const keepAlpha = /png|webp|gif/.test(props.file.type)
  emit('done', canvas.toDataURL(keepAlpha ? 'image/png' : 'image/jpeg', 0.88))
}

onMounted(() => {
  objectUrl.value = URL.createObjectURL(props.file)
})
onBeforeUnmount(() => {
  if (objectUrl.value) URL.revokeObjectURL(objectUrl.value)
})

function onImgLoad(e: Event) {
  const el = e.target as HTMLImageElement
  natural.value = { w: el.naturalWidth, h: el.naturalHeight }
  reset()
}
</script>

<template>
  <div class="crop-mask" @click.self="emit('cancel')">
    <section class="crop" role="dialog" aria-modal="true">
      <header class="crop__head">
        <span class="crop__title"><T>裁剪头像</T></span>
        <span class="crop__hint"><T>拖动图片位置 · 滑杆缩放</T></span>
        <button type="button" class="crop__x" :title="t('取消')" @click="emit('cancel')">✕</button>
      </header>

      <div class="crop__body">
        <div
          class="crop__view"
          :style="{ width: VIEW + 'px', height: VIEW + 'px' }"
          @pointerdown="onDown"
          @pointermove="onMove"
          @pointerup="onUp"
          @pointercancel="onUp"
        >
          <img
            ref="imgEl"
            class="crop__img"
            :src="objectUrl"
            :alt="t('待裁剪的图片')"
            draggable="false"
            :style="{
              width: natural.w ? natural.w * scale + 'px' : '100%',
              height: natural.h ? natural.h * scale + 'px' : '100%',
              transform: `translate(${offset.x}px, ${offset.y}px)`,
            }"
            @load="onImgLoad"
          />
          <!-- 九宫格参考线 -->
          <span class="crop__grid" aria-hidden="true"></span>
        </div>

        <div class="crop__side">
          <span class="crop__preview-label"><T>裁完是这样</T></span>
          <canvas ref="previewEl" class="crop__preview" width="96" height="96"></canvas>
          <label class="crop__zoom">
            <T>缩放</T>
            <input
              type="range"
              min="1"
              max="3"
              step="0.01"
              :value="zoom"
              @input="onZoom(Number(($event.target as HTMLInputElement).value))"
            />
          </label>
          <p v-if="failed" class="crop__err">{{ failed }}</p>
          <div class="crop__actions">
            <button type="button" class="crop-btn crop-btn--primary" @click="confirm"><T>用这张</T></button>
            <button type="button" class="crop-btn" @click="reset"><T>重置</T></button>
            <button type="button" class="crop-btn" @click="emit('cancel')"><T>取消</T></button>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.crop-mask {
  position: fixed;
  inset: 0;
  z-index: 95;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2vh 1rem;
  background: rgb(60 60 60 / 0.45);
}
.crop {
  width: min(40rem, 100%);
  background: #fff;
  border-radius: 16px;
  box-shadow: 0 24px 60px rgb(0 0 0 / 0.24);
  overflow: hidden;
}
.crop__head {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  padding: 0.8rem 1rem;
  border-bottom: 1px solid #f0f0f0;
}
.crop__title {
  font-size: 1rem;
  font-weight: 700;
  color: #3c3c3c;
}
.crop__hint {
  font-size: 0.75rem;
  color: #afafaf;
}
.crop__x {
  margin-left: auto;
  width: 1.9rem;
  height: 1.9rem;
  border: 2px solid #e5e5e5;
  border-radius: 10px;
  background: #fff;
  color: #777;
  cursor: pointer;
}
.crop__body {
  display: flex;
  gap: 1.2rem;
  padding: 1.1rem;
  flex-wrap: wrap;
}
.crop__view {
  position: relative;
  flex: none;
  overflow: hidden;
  border-radius: 12px;
  background: #f7f7f7;
  cursor: grab;
  touch-action: none;
}
.crop__view:active {
  cursor: grabbing;
}
.crop__img {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: 0 0;
  user-select: none;
  pointer-events: none;
}
.crop__grid {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background:
    linear-gradient(to right, transparent 33.33%, rgb(255 255 255 / 0.6) 33.33% calc(33.33% + 1px), transparent calc(33.33% + 1px)),
    linear-gradient(to right, transparent 66.66%, rgb(255 255 255 / 0.6) 66.66% calc(66.66% + 1px), transparent calc(66.66% + 1px)),
    linear-gradient(to bottom, transparent 33.33%, rgb(255 255 255 / 0.6) 33.33% calc(33.33% + 1px), transparent calc(33.33% + 1px)),
    linear-gradient(to bottom, transparent 66.66%, rgb(255 255 255 / 0.6) 66.66% calc(66.66% + 1px), transparent calc(66.66% + 1px));
}
.crop__side {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  min-width: 9rem;
}
/* 圆形预览：让用户先看到裁完长什么样 */
.crop__preview {
  width: 84px;
  height: 84px;
  border-radius: 50%;
  border: 2px solid #e5e5e5;
  background-size: cover;
  background-position: center;
}
.crop__zoom {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  font-size: 0.78rem;
  color: #777;
}
.crop__err {
  margin: 0;
  font-size: 0.78rem;
  color: #ea2b2b;
}
.crop__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin-top: auto;
}
.crop-btn {
  padding: 0.4rem 0.85rem;
  font-size: 0.8rem;
  font-weight: 700;
  color: #58cc02;
  background: #fff;
  border: 2px solid #a5ed6e;
  border-radius: 10px;
  cursor: pointer;
  box-shadow: 0 2px 0 #d7d7d7;
}
.crop-btn:active {
  transform: translateY(2px);
  box-shadow: none;
}
.crop-btn--primary {
  color: #fff;
  background: #58cc02;
  border-color: #58cc02;
  box-shadow: 0 2px 0 #46a302;
}

/* 预览改成 canvas，画的是"窗口对应的那块区域"（和输出同一套坐标） */
.crop__preview {
  width: 96px;
  height: 96px;
  border-radius: 50%;
  border: 2px solid #e5e5e5;
  background: #f7f7f7;
  display: block;
}
.crop__preview-label {
  font-size: 0.72rem;
  color: #afafaf;
}

/* Tailwind 的 preflight 会给 img 加 max-width:100% + height:auto，
   把内联的缩放尺寸压回去 —— 结果图片盖不满裁剪窗、右侧留白（踩过的坑）。
   这里必须显式解除。 */
.crop__img {
  max-width: none !important;
  max-height: none !important;
}
</style>
