<script setup lang="ts">
/**
 * 录音器（P4.20）—— 录音本 / 有声笔记的最小实现。
 *
 * 只做"录、看时长、听一遍、重录"，不做剪辑：剪辑要 WebAudio 重采样、
 * 要对齐波形，投入产出比很低；笔记里的录音更像"随手记一句"。
 *
 * 编码优先 opus（webm）—— 每分钟约 180KB，10 分钟才 1.8MB，
 * 后端 12MB 的上限能放下 1 小时。Safari 不支持 webm 时退回 mp4/aac。
 */
import { computed, onBeforeUnmount, ref } from 'vue'

const props = withDefaults(defineProps<{ maxSeconds?: number }>(), { maxSeconds: 600 })
const emit = defineEmits<{
  (e: 'recorded', payload: { blob: Blob; duration: number; mime: string }): void
  (e: 'cancel'): void
}>()

type Phase = 'idle' | 'recording' | 'paused' | 'done'

const phase = ref<Phase>('idle')
const error = ref('')
const elapsed = ref(0)
const level = ref(0)
const previewUrl = ref('')
const blob = ref<Blob | null>(null)
const mime = ref('')

let recorder: MediaRecorder | null = null
let stream: MediaStream | null = null
let chunks: BlobPart[] = []
let timer: number | null = null
let startedAt = 0
let accumulated = 0
let audioCtx: AudioContext | null = null
let analyser: AnalyserNode | null = null
let raf = 0

const duration = computed(() => Math.max(0.1, elapsed.value))
const display = computed(() => {
  const total = Math.floor(elapsed.value)
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
})

function pickMime(): string {
  const cands = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
    'audio/aac',
  ]
  for (const m of cands) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(m)) return m
  }
  return ''
}

async function start() {
  error.value = ''
  if (!navigator.mediaDevices?.getUserMedia) {
    error.value = '这个浏览器不支持录音（需要 HTTPS 或 localhost）'
    return
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
  } catch (err) {
    error.value =
      err instanceof DOMException && err.name === 'NotAllowedError'
        ? '麦克风权限被拒绝了 —— 在地址栏左边的图标里允许一次'
        : '打不开麦克风'
    return
  }

  mime.value = pickMime()
  try {
    recorder = mime.value ? new MediaRecorder(stream, { mimeType: mime.value }) : new MediaRecorder(stream)
  } catch {
    error.value = '这个浏览器不支持录音格式'
    return
  }
  if (!mime.value) mime.value = recorder.mimeType || 'audio/webm'

  chunks = []
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data)
  }
  recorder.onstop = () => {
    const out = new Blob(chunks, { type: mime.value })
    blob.value = out
    if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
    previewUrl.value = URL.createObjectURL(out)
    phase.value = 'done'
    stopMeter()
    stream?.getTracks().forEach((t) => t.stop())
    stream = null
  }

  recorder.start(1000)
  phase.value = 'recording'
  startedAt = Date.now()
  accumulated = 0
  elapsed.value = 0
  tick()
  startMeter(stream)
}

function tick() {
  if (timer) window.clearInterval(timer)
  timer = window.setInterval(() => {
    if (phase.value !== 'recording') return
    elapsed.value = accumulated + (Date.now() - startedAt) / 1000
    if (elapsed.value >= props.maxSeconds) stop()
  }, 200)
}

function pauseResume() {
  if (!recorder) return
  if (phase.value === 'recording') {
    recorder.pause()
    accumulated = elapsed.value
    phase.value = 'paused'
  } else if (phase.value === 'paused') {
    recorder.resume()
    startedAt = Date.now()
    phase.value = 'recording'
  }
}

function stop() {
  if (!recorder || phase.value === 'done') return
  if (timer) window.clearInterval(timer)
  timer = null
  elapsed.value = phase.value === 'recording' ? accumulated + (Date.now() - startedAt) / 1000 : elapsed.value
  recorder.stop()
}

function reset() {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewUrl.value = ''
  blob.value = null
  elapsed.value = 0
  phase.value = 'idle'
  error.value = ''
  stopMeter()
  stream?.getTracks().forEach((t) => t.stop())
  stream = null
}

function confirm() {
  if (!blob.value) return
  emit('recorded', { blob: blob.value, duration: Math.round(duration.value * 10) / 10, mime: mime.value })
  reset()
}

/* ── 音量条：只为了"看得见麦克风在工作"，不参与任何判断 ────────── */
function startMeter(s: MediaStream) {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    audioCtx = new Ctx()
    const src = audioCtx.createMediaStreamSource(s)
    analyser = audioCtx.createAnalyser()
    analyser.fftSize = 512
    src.connect(analyser)
    const buf = new Uint8Array(analyser.frequencyBinCount)
    const loop = () => {
      if (!analyser) return
      analyser.getByteTimeDomainData(buf)
      let sum = 0
      for (let i = 0; i < buf.length; i++) {
        const v = ((buf[i] ?? 128) - 128) / 128
        sum += v * v
      }
      level.value = Math.min(1, Math.sqrt(sum / buf.length) * 4)
      raf = requestAnimationFrame(loop)
    }
    loop()
  } catch {
    /* 音量条失败不影响录音 */
  }
}

function stopMeter() {
  if (raf) cancelAnimationFrame(raf)
  raf = 0
  analyser = null
  if (audioCtx) {
    void audioCtx.close().catch(() => undefined)
    audioCtx = null
  }
  level.value = 0
}

onBeforeUnmount(() => {
  if (timer) window.clearInterval(timer)
  stopMeter()
  if (recorder && recorder.state !== 'inactive') recorder.stop()
  stream?.getTracks().forEach((t) => t.stop())
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
})
</script>

<template>
  <div class="rec">
    <div class="rec__row">
      <span class="rec__dot" :class="{ 'is-live': phase === 'recording' }" />
      <span class="rec__time">{{ display }}</span>
      <span v-if="phase === 'paused'" class="rec__tag">已暂停</span>
      <span v-if="phase === 'done'" class="rec__tag">录好了，听一遍再插入</span>
      <span class="rec__hint">最长 {{ Math.round(maxSeconds / 60) }} 分钟</span>
    </div>

    <!-- 音量：宽度跟着麦克风输入走，让人确认"确实在录" -->
    <div class="rec__meter"><span :style="{ width: `${Math.round(level * 100)}%` }" /></div>

    <p v-if="error" class="rec__err">{{ error }}</p>

    <audio v-if="previewUrl" class="rec__audio" :src="previewUrl" controls />

    <div class="rec__actions">
      <button v-if="phase === 'idle'" type="button" class="rec-btn rec-btn--primary" @click="start">开始录音</button>
      <template v-else-if="phase === 'recording' || phase === 'paused'">
        <button type="button" class="rec-btn" @click="pauseResume">
          {{ phase === 'paused' ? '继续' : '暂停' }}
        </button>
        <button type="button" class="rec-btn rec-btn--stop" @click="stop">停止</button>
      </template>
      <template v-else>
        <button type="button" class="rec-btn rec-btn--primary" @click="confirm">插入这条录音</button>
        <button type="button" class="rec-btn" @click="reset">重录</button>
      </template>
      <button type="button" class="rec-btn rec-btn--ghost" @click="emit('cancel')">取消</button>
    </div>
  </div>
</template>

<style scoped>
.rec {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding: 0.7rem 0.8rem;
  background: rgb(29 43 58 / 0.035);
  border: 1px solid rgb(88 204 2 / 0.3);
  border-radius: 10px;
}
.rec__row {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  font-size: 0.82rem;
  color: #1d2b3a;
}
.rec__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #7d8b94;
}
.rec__dot.is-live {
  background: #ff5a5a;
  box-shadow: 0 0 0 4px rgb(255 90 90 / 0.18);
  animation: recPulse 1.1s infinite;
}
@keyframes recPulse {
  50% {
    box-shadow: 0 0 0 8px rgb(255 90 90 / 0.05);
  }
}
.rec__time {
  font-family: ui-monospace, Consolas, monospace;
  font-size: 1rem;
  letter-spacing: 0.06em;
}
.rec__tag {
  font-size: 0.72rem;
  color: rgb(29 43 58 / 0.72);
}
.rec__hint {
  margin-left: auto;
  font-size: 0.7rem;
  color: rgb(29 43 58 / 0.6);
}
.rec__meter {
  height: 4px;
  background: rgb(29 43 58 / 0.12);
  border-radius: 999px;
  overflow: hidden;
}
.rec__meter span {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, #58cc02, #b7f36a);
  transition: width 0.08s linear;
}
.rec__err {
  margin: 0;
  font-size: 0.78rem;
  color: #c0392b;
}
.rec__audio {
  width: 100%;
  height: 34px;
}
.rec__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}
.rec-btn {
  font: inherit;
  font-size: 0.8rem;
  padding: 0.35rem 0.85rem;
  border-radius: 999px;
  border: 1px solid rgb(88 204 2 / 0.4);
  background: transparent;
  color: #1d2b3a;
  cursor: pointer;
}
.rec-btn:hover {
  background: rgb(88 204 2 / 0.14);
}
.rec-btn--primary {
  background: #58cc02;
  border-color: #4bb302;
  color: #06222b;
  font-weight: 600;
}
.rec-btn--stop {
  border-color: #c0392b;
  color: #c0392b;
}
.rec-btn--ghost {
  border-color: transparent;
  color: rgb(29 43 58 / 0.68);
}
</style>
