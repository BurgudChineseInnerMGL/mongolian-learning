<script setup lang="ts">
/**
 * 粒子文字组件 —— 把一组文字做成粒子形状，并在它们之间"形变"。
 *
 * - `shapes` 是形状列表，`index` 指定当前显示第几个；
 *   index 变化时粒子不是淡入淡出，而是**飞过去重组成新形状**（参考 Shape Shifter 的 switchShape），
 *   多的粒子甩出画面淡出、少的部分在中心新生。
 * - 画布尺寸跟着容器走，所有形状都居中、各自缩放到放得下。
 * - 无障碍 / 降级：canvas 挂 role="img"；采样不到粒子时退回普通文字。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ParticleTextScene } from '@/canvas/particleText'
import type { ParticleSceneSize } from '@/canvas/particleText'

const props = withDefaults(
  defineProps<{
    shapes: string[]
    /** 当前显示第几个形状 */
    index?: number
    fontFamily?: string
    /** 采样间距 = 画布高度 / 该值，越大越稀 */
    densityDivisor?: number
    /** 竖排列间距（相对字号）；0 = 用 CSS 的 --mn-col（和查词页同一套） */
    lineHeight?: number
    paused?: boolean
  }>(),
  {
    index: 0,
    /* 留空 = 用 <html> 上的 --font-mn（和全站蒙文同一个字体） */
    fontFamily: '',
    densityDivisor: 150,
    /* 0 = 不覆盖，读 CSS 变量 —— 别在这里写死数值，否则又和查词页两套规则 */
    lineHeight: 0,
    paused: false,
  }
)

const emit = defineEmits<{ sized: [size: ParticleSceneSize] }>()

const canvasEl = ref<HTMLCanvasElement | null>(null)
const failed = ref(false)
let scene: ParticleTextScene | null = null
let observer: ResizeObserver | null = null
let reduceMotion = false
let ready = false

function resize() {
  const canvas = canvasEl.value
  const host = canvas?.parentElement
  if (!scene || !canvas || !host) return
  const w = host.clientWidth
  const h = host.clientHeight
  if (w <= 0 || h <= 0) return

  const size = scene.resize(w, h, props.index)
  if (size.dots === 0) {
    failed.value = true
    emit('sized', size)
    return
  }
  failed.value = false
  canvas.style.width = `${size.width}px`
  canvas.style.height = `${size.height}px`
  emit('sized', size)
  applyPlayback()
}

function applyPlayback() {
  if (!scene || !ready) return
  if (props.paused || reduceMotion || document.hidden) scene.stop()
  else scene.start()
}

onMounted(() => {
  const canvas = canvasEl.value
  if (!canvas) return

  reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

  try {
    scene = new ParticleTextScene(canvas, {
      shapes: props.shapes,
      fontFamily: props.fontFamily,
      densityDivisor: props.densityDivisor,
      lineHeight: props.lineHeight,
    })
  } catch (err) {
    console.warn('[ParticleText] 初始化失败，改用普通文字：', err)
    failed.value = true
    scene = null
    return
  }

  if (reduceMotion) scene.setSettleOnly(true)

  // 等字体就绪再采样：蒙文字形要靠 webfont，字体没到就会采到回退字体的形状
  const fonts = (document as Document & { fonts?: FontFaceSet }).fonts
  ;(fonts?.ready ?? Promise.resolve()).then(() => {
    if (!scene) return
    ready = true
    resize()
    if (typeof ResizeObserver !== 'undefined' && canvas.parentElement) {
      observer = new ResizeObserver(resize)
      observer.observe(canvas.parentElement)
    }
    window.addEventListener('resize', resize)
    document.addEventListener('visibilitychange', applyPlayback)
    applyPlayback()
  })
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  window.removeEventListener('resize', resize)
  document.removeEventListener('visibilitychange', applyPlayback)
  scene?.dispose()
  scene = null
})

// 形状切换：带动画形变
watch(
  () => props.index,
  (value) => {
    if (!scene || !ready) return
    if (reduceMotion) {
      // 不做动画时直接重建到目标形状
      resize()
      return
    }
    scene.switchTo(value)
    applyPlayback()
  }
)
watch(() => props.paused, applyPlayback)

/* 文案换了（首屏大字可以在 /copy 里改）：内容变了就重采样，
   不播形变动画 —— 形变表达的是"同一句话换形状"，不是"换了一句话"。
   用 join 当哨兵：父组件每次重渲染都会传一个新数组，直接 watch 数组会白跑。 */
watch(
  () => props.shapes.join('\u0000'),
  () => {
    if (!scene) return
    scene.setTexts([...props.shapes])
    applyPlayback()
  }
)
</script>

<template>
  <div class="pt-host">
    <canvas v-show="!failed" ref="canvasEl" class="pt-canvas" role="img" :aria-label="shapes.join(' / ')" />
    <p v-if="failed" class="pt-fallback">{{ shapes[index] }}</p>
  </div>
</template>

<style scoped>
.pt-host {
  /* 绝对定位铺满父容器：父容器要有 position: relative。
     不用 height:100% —— 父容器高度来自 flex 撑开（不是显式高度），
     百分比会退化成一个和画布尺寸互相依赖的循环，量出来的尺寸是错的。 */
  position: absolute;
  inset: 0;
}

.pt-canvas {
  display: block;
}

/* 兜底文字（采样失败时） */
.pt-fallback {
  margin: 0;
  writing-mode: vertical-lr;
  white-space: nowrap;
  font-family: var(--font-mn);
  letter-spacing: normal;
  line-height: 1.05;
  font-weight: 400;
  color: #fff;
  font-size: clamp(1.5rem, 10vmin, 6rem);
}
</style>
