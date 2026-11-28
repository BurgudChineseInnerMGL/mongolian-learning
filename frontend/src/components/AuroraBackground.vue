<script setup lang="ts">
/**
 * 全屏极光森林背景（装饰层，不拦截鼠标事件）。
 *
 * 用法：放在页面最外层容器里，内容层用 `relative z-10` 盖在它上面。
 *   <AuroraBackground />
 *
 * WebGL2 不可用时自动降级为静态渐变，不会白屏、也不会抛错影响页面。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { AuroraScene } from '@/webgl/auroraScene'

const props = withDefaults(
  defineProps<{
    /** 动画速度倍率；0 = 只画一帧静止画面 */
    speed?: number
    /** 压暗遮罩浓度 0~1，越大前景文字越清楚 */
    dim?: number
    /** 设备像素比上限（初始化时生效，背景不需要满 DPR） */
    dprCap?: number
    /** 暂停动画（保留最后一帧） */
    paused?: boolean
  }>(),
  { speed: 1, dim: 0.25, dprCap: 1.5, paused: false }
)

const canvas = ref<HTMLCanvasElement | null>(null)
const state = ref<'pending' | 'ready' | 'unsupported'>('pending')

let scene: AuroraScene | null = null
let reduceMotion = false
let resizeRaf = 0

function resize() {
  scene?.resize(window.innerWidth, window.innerHeight)
}

function onResize() {
  if (resizeRaf) cancelAnimationFrame(resizeRaf)
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0
    resize()
  })
}

function applyPlayback() {
  if (!scene) return
  if (props.paused || reduceMotion || document.hidden) scene.stop()
  else scene.start()
}

function onVisibilityChange() {
  applyPlayback()
}

onMounted(() => {
  const el = canvas.value
  if (!el) return

  reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

  try {
    scene = new AuroraScene(el, {
      speed: reduceMotion ? 0 : props.speed,
      dprCap: props.dprCap,
    })
    state.value = 'ready'
  } catch (err) {
    console.warn('[AuroraBackground] WebGL 初始化失败，改用静态渐变背景：', err)
    state.value = 'unsupported'
    scene = null
    return
  }

  resize()
  applyPlayback()
  window.addEventListener('resize', onResize)
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (resizeRaf) cancelAnimationFrame(resizeRaf)
  resizeRaf = 0
  scene?.dispose()
  scene = null
})

watch(
  () => props.speed,
  (value) => scene?.setSpeed(reduceMotion ? 0 : value)
)
watch(() => props.paused, applyPlayback)
</script>

<template>
  <div class="aurora-root" :data-aurora="state" aria-hidden="true">
    <!-- WebGL 未就绪 / 不支持时的兜底：与 shader 同色的静态渐变 -->
    <div class="aurora-fallback" />
    <canvas ref="canvas" class="aurora-canvas" />
    <div class="aurora-dim" :style="{ opacity: dim }" />
  </div>
</template>

<style scoped>
.aurora-root {
  position: fixed;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
}

.aurora-fallback {
  position: absolute;
  inset: 0;
  background: radial-gradient(120% 90% at 50% 30%, #0f694b 0%, #1b0a2b 65%, #37002c 100%);
}

.aurora-canvas {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  opacity: 0;
  transition: opacity 0.6s ease;
}

.aurora-root[data-aurora='ready'] .aurora-canvas {
  opacity: 1;
}

/* 压暗层：让前景文字在亮色极光上依然可读 */
.aurora-dim {
  position: absolute;
  inset: 0;
  background: #030712;
}
</style>
