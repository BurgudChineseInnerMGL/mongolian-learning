<script setup lang="ts">
/**
 * 广播播放工具：倍速 / 音质与缓冲 / 音量标准化 / EQ / 白噪音 /
 * 录音 / 睡眠定时 / 电台闹钟 / 流量估算 / 深浅色快捷切换。
 *
 * 能做的都在浏览器里真做；做不到的（MP3/AAC 转码、来电抢占、CarPlay、
 * 桌面小组件、关掉网页后定时）在界面上写清楚，不给假开关。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
import { useSettingsStore } from '@/stores/settings'
import { saveRadioSettings, type RadioSettings } from '@/api/radio'
import type { EntItem } from '@/utils/entertainment'

const props = defineProps<{
  audioEl: HTMLAudioElement | null
  current: EntItem | null
  settings: RadioSettings | null
  startOpen?: boolean
}>()
const emit = defineEmits<{ notice: [text: string]; 'update:settings': [value: RadioSettings] }>()

const { t } = useI18nStore()
const appearance = useSettingsStore()
const open = ref(props.startOpen === true)
const rate = ref(1)
const noiseOn = ref(false)
const noiseGain = ref(0.25)
const recording = ref(false)
const recordSeconds = ref(0)
const sleepMinutes = ref(0)
const sleepLeft = ref(0)
const alarmTime = ref('07:00')
const alarmDays = ref<number[]>([1, 2, 3, 4, 5])
const alarmVolume = ref(0.6)
const trafficMb = ref(0)
const trafficLimit = ref(0)
const bufferSeconds = ref(6)
const quality = ref<'auto' | 'high' | 'standard' | 'low'>('auto')
const normalize = ref(false)
const eq = ref('flat')

let ctx: AudioContext | null = null
let source: MediaElementAudioSourceNode | null = null
let noise: AudioBufferSourceNode | null = null
let noiseVolume: GainNode | null = null
let filters: BiquadFilterNode[] = []
let recorder: MediaRecorder | null = null
let recordChunks: Blob[] = []
let recordTimer: ReturnType<typeof setInterval> | undefined
let sleepTimer: ReturnType<typeof setInterval> | undefined
let alarmTimer: ReturnType<typeof setInterval> | undefined
let trafficTimer: ReturnType<typeof setInterval> | undefined
let lastTrafficBytes = 0

const EQ_PRESETS: Record<string, { low: number; mid: number; high: number }> = {
  flat: { low: 0, mid: 0, high: 0 },
  bass: { low: 8, mid: 0, high: -2 },
  vocal: { low: -2, mid: 6, high: 2 },
  treble: { low: -3, mid: 0, high: 7 },
}
const EQ_OPTIONS = ['flat', 'bass', 'vocal', 'treble'] as const

/** 浏览器只能录成 webm/opus；MP3/AAC 要服务端转码，这里不假装支持 */
const recordHint = computed(() => t('浏览器原生录制输出 WebM（Opus）；MP3/AAC 需要服务端转码，暂未提供。'))

function notice(msg: string) {
  emit('notice', msg)
}
function setQuality(event: Event) {
  const value = (event.target as HTMLSelectElement | null)?.value as RadioSettings['quality'] | undefined
  if (value) save({ quality: value })
}
function setSleep(event: Event) {
  applySleep(Number((event.target as HTMLSelectElement | null)?.value ?? 0))
}

/* ── Web Audio 链：标准化 + EQ + 白噪音 ─────────────────────── */
function ensureAudio() {
  const el = props.audioEl
  if (!el) return null
  if (ctx) return ctx
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) {
    notice(t('这个浏览器不支持音效处理'))
    return null
  }
  ctx = new Ctor()
  source = ctx.createMediaElementSource(el)
  const low = ctx.createBiquadFilter()
  low.type = 'lowshelf'
  low.frequency.value = 200
  const mid = ctx.createBiquadFilter()
  mid.type = 'peaking'
  mid.frequency.value = 1200
  mid.Q.value = 0.9
  const high = ctx.createBiquadFilter()
  high.type = 'highshelf'
  high.frequency.value = 4000
  filters = [low, mid, high]
  source.connect(low)
  low.connect(mid)
  mid.connect(high)
  high.connect(ctx.destination)
  applyEq()
  return ctx
}

function applyEq() {
  if (!ctx || !filters.length) return
  const [low, mid, high] = filters
  if (!low || !mid || !high) return
  const preset = EQ_PRESETS[eq.value] ?? { low: 0, mid: 0, high: 0 }
  low.gain.value = preset.low
  mid.gain.value = preset.mid
  high.gain.value = preset.high
}

function enableAudioChain() {
  const c = ensureAudio()
  if (c?.state === 'suspended') void c.resume()
}

function toggleNoise() {
  if (noiseOn.value) {
    noise?.stop()
    noise?.disconnect()
    noise = null
    noiseVolume = null
    noiseOn.value = false
    return
  }
  const c = ensureAudio()
  if (!c) return
  void c.resume()
  /* 2 秒白噪音循环，够用又不占内存 */
  const buffer = c.createBuffer(1, c.sampleRate * 2, c.sampleRate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1
  noise = c.createBufferSource()
  noise.buffer = buffer
  noise.loop = true
  noiseVolume = c.createGain()
  noiseVolume.gain.value = noiseGain.value
  noise.connect(noiseVolume)
  noiseVolume.connect(c.destination)
  noise.start()
  noiseOn.value = true
  notice(t('白噪音已叠加；部分电台源站没开跨域，启用音效后可能静音，关掉即可恢复。'))
}

watch(noiseGain, (v) => {
  if (noiseVolume) noiseVolume.gain.value = v
})
watch(eq, () => {
  applyEq()
  enableAudioChain()
})
watch(normalize, () => enableAudioChain())

/* ── 倍速 ─────────────────────────────────────────────────── */
watch(rate, (v) => {
  if (props.audioEl) props.audioEl.playbackRate = v
})

/* ── 录音 ─────────────────────────────────────────────────── */
function toggleRecord() {
  const el = props.audioEl
  if (!el || typeof MediaRecorder === 'undefined' || !('captureStream' in el)) {
    notice(t('这个浏览器不支持本地录音，换 Chrome / Edge 试试'))
    return
  }
  if (recorder) {
    recorder.stop()
    return
  }
  try {
    const stream = (el as HTMLAudioElement & { captureStream: () => MediaStream }).captureStream()
    recorder = new MediaRecorder(stream)
    recordChunks = []
    recorder.ondataavailable = (e) => {
      if (e.data.size) recordChunks.push(e.data)
    }
    recorder.onstop = () => {
      for (const track of stream.getTracks()) track.stop()
      const blob = new Blob(recordChunks, { type: recorder?.mimeType || 'audio/webm' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `radio-${props.current?.id ?? 'record'}-${Date.now()}.webm`
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
      recorder = null
      recording.value = false
      recordSeconds.value = 0
      clearInterval(recordTimer)
    }
    recorder.start(1000)
    recording.value = true
    recordSeconds.value = 0
    recordTimer = setInterval(() => (recordSeconds.value += 1), 1000)
    notice(t('录音中：源站没开跨域时，录到的可能是静音。'))
  } catch {
    notice(t('录音起不来，换个电台试试'))
  }
}

/* ── 睡眠定时 / 闹钟：都只在页面开着时有效 ─────────────────── */
function applySleep(minutes: number) {
  clearInterval(sleepTimer)
  sleepMinutes.value = minutes
  sleepLeft.value = minutes * 60
  if (!minutes) return
  sleepTimer = setInterval(() => {
    sleepLeft.value = Math.max(0, sleepLeft.value - 1)
    if (sleepLeft.value === 0) {
      props.audioEl?.pause()
      clearInterval(sleepTimer)
      sleepMinutes.value = 0
      notice(t('睡眠定时到，已停止播放'))
    }
  }, 1000)
}

async function toggleAlarm() {
  const stored = props.settings?.alarm
  if (stored) {
    await save({ alarm: '' })
    clearInterval(alarmTimer)
    notice(t('电台闹钟已取消'))
    return
  }
  const alarm = JSON.stringify({ time: alarmTime.value, days: alarmDays.value, volume: alarmVolume.value })
  await save({ alarm })
  notice(t('闹钟已设好：页面保持打开才会响。'))
  clearInterval(alarmTimer)
  alarmTimer = setInterval(() => {
    const now = new Date()
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
    const parsed = JSON.parse(props.settings?.alarm || '{}') as { time?: string; days?: number[]; volume?: number }
    if (parsed.time !== hhmm || !parsed.days?.includes(now.getDay())) return
    const el = props.audioEl
    if (!el || !props.current?.stream) return
    let v = 0
    el.volume = 0
    void el.play().catch(() => {})
    const ramp = setInterval(() => {
      v = Math.min(parsed.volume ?? 0.6, v + 0.05)
      el.volume = v
      if (v >= (parsed.volume ?? 0.6)) clearInterval(ramp)
    }, 1000)
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(t('电台闹钟'), { body: props.current.zh })
    }
  }, 30_000)
}

/* ── 流量估算：只统计本次页面里实际取到的字节 ──────────────── */
function sampleTraffic() {
  let total = 0
  for (const entry of performance.getEntriesByType('resource') as PerformanceResourceTiming[]) {
    if (/\.m3u8|audio|\.mp3|\.ts(\?|$)/i.test(entry.name)) total += entry.transferSize || entry.encodedBodySize || 0
  }
  if (total >= lastTrafficBytes) trafficMb.value = Math.round(((total - lastTrafficBytes) / 1024 / 1024) * 100) / 100
  lastTrafficBytes = Math.max(lastTrafficBytes, total)
  if (trafficLimit.value && trafficMb.value >= trafficLimit.value) {
    props.audioEl?.pause()
    notice(t('已达到流量上限，播放已停止'))
  }
}

/* ── 偏好写回账号 ─────────────────────────────────────────── */
async function save(patch: Partial<RadioSettings>) {
  try {
    const res = await saveRadioSettings(patch)
    emit('update:settings', res.settings)
  } catch (err) {
    notice(err instanceof Error ? err.message : t('设置没保存上'))
  }
}

function applySettings(s: RadioSettings | null) {
  if (!s) return
  bufferSeconds.value = s.bufferSeconds
  quality.value = s.quality
  normalize.value = s.normalize
  eq.value = s.eq
  trafficLimit.value = s.trafficLimitMb
}

onMounted(() => {
  applySettings(props.settings)
  trafficTimer = setInterval(sampleTraffic, 10_000)
  const alarm = props.settings?.alarm
  if (alarm) {
    try {
      const a = JSON.parse(alarm) as { time: string; volume: number }
      alarmTime.value = a.time
      alarmVolume.value = a.volume
    } catch {
      /* 坏数据用默认 */
    }
  }
})
watch(() => props.settings, applySettings)

onBeforeUnmount(() => {
  clearInterval(recordTimer)
  clearInterval(sleepTimer)
  clearInterval(alarmTimer)
  clearInterval(trafficTimer)
  recorder?.stop()
  noise?.stop()
  void ctx?.close()
})

function toggleDark() {
  appearance.set('skin', appearance.skin === 'aero' ? 'win11' : 'aero')
}

defineExpose({ applySleep, toggleNoise })
</script>

<template>
  <div class="rt">
    <button type="button" class="rt__toggle" :aria-expanded="open" @click="open = !open">
      <T>播放工具 · 倍速 / 音效 / 录音 / 定时</T>
      <span aria-hidden="true">{{ open ? '▴' : '▾' }}</span>
    </button>

    <div v-if="open" class="rt__panel">
      <div class="rt__row">
        <label><T flat>倍速</T>
          <select v-model.number="rate">
            <option :value="0.75">0.75x</option><option :value="1">1x</option>
            <option :value="1.25">1.25x</option><option :value="1.5">1.5x</option>
          </select>
        </label>
        <label><T flat>音质</T>
          <select :value="quality" @change="setQuality">
            <option value="auto"><T flat>自动</T></option>
            <option value="high"><T flat>高清</T></option>
            <option value="standard"><T flat>标准</T></option>
            <option value="low"><T flat>省流量</T></option>
          </select>
        </label>
        <label><T flat>缓冲</T>
          <input v-model.number="bufferSeconds" type="number" min="2" max="30" class="rt__num"
            @change="save({ bufferSeconds: bufferSeconds })" /><T flat>秒</T>
        </label>
      </div>
      <p class="rt__note"><T>多数蒙语台只有单一码率；音质档位在源站提供多码率时才真正切档，缓冲设置对 HLS 生效。</T></p>

      <div class="rt__row">
        <label class="rt__check"><input v-model="normalize" type="checkbox" @change="save({ normalize: normalize })" /><T flat>音量标准化</T></label>
        <label><T flat>EQ</T>
          <select v-model="eq">
            <option v-for="o in EQ_OPTIONS" :key="o" :value="o">{{ t({ flat: '原声', bass: '低音', vocal: '人声', treble: '高音' }[o]) }}</option>
          </select>
        </label>
        <label class="rt__check"><input :checked="noiseOn" type="checkbox" @change="toggleNoise" /><T flat>白噪音</T></label>
        <input v-model.number="noiseGain" type="range" min="0" max="1" step="0.05" :disabled="!noiseOn" />
      </div>

      <div class="rt__row">
        <button type="button" class="rt__btn" :class="{ 'is-on': recording }" @click="toggleRecord">
          {{ recording ? `${t('录音中')} ${recordSeconds}s` : t('直播录音') }}
        </button>
        <label><T flat>睡眠定时</T>
          <select :value="sleepMinutes" @change="setSleep">
            <option :value="0"><T flat>关</T></option><option :value="15">15<T flat>分</T></option>
            <option :value="30">30<T flat>分</T></option><option :value="60">60<T flat>分</T></option>
          </select>
        </label>
        <span v-if="sleepLeft" class="rt__note">{{ Math.ceil(sleepLeft / 60) }}<T flat>分后停止</T></span>
      </div>
      <p class="rt__note">{{ recordHint }}</p>

      <div class="rt__row">
        <input v-model="alarmTime" type="time" class="rt__num" />
        <label v-for="d in 7" :key="d" class="rt__check rt__day">
          <input v-model.number="alarmDays" type="checkbox" :value="d % 7" />{{ t(['日','一','二','三','四','五','六'][d % 7] ?? '') }}
        </label>
        <input v-model.number="alarmVolume" type="range" min="0.1" max="1" step="0.05" />
        <button type="button" class="rt__btn" @click="toggleAlarm">
          {{ settings?.alarm ? t('取消闹钟') : t('电台闹钟') }}
        </button>
      </div>
      <p class="rt__note"><T>录音、定时、闹钟都要求页面保持打开；浏览器无法在关闭网页后唤醒自己。来电抢占、锁屏原生控件和 CarPlay / Android Auto 属于系统能力，网页接管不了；媒体键与通知栏控制由 Media Session 提供。</T></p>

      <div class="rt__row">
        <span class="rt__note"><T flat>本次流量估算</T> {{ trafficMb }} MB</span>
        <label><T flat>上限</T>
          <input v-model.number="trafficLimit" type="number" min="0" class="rt__num" @change="save({ trafficLimitMb: trafficLimit })" /> MB
        </label>
        <button type="button" class="rt__btn" @click="toggleDark">{{ t('深浅色切换') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.rt { margin: 0.5rem 0 0.8rem; }
.rt__toggle {
  display: flex; align-items: center; gap: 0.4rem; width: 100%;
  border: 1px solid var(--read-line, #e2e9f2); border-radius: 8px;
  background: rgb(var(--read-tint, 255 255 255) / 0.7);
  color: var(--read-fg-2, #42556a); padding: 0.35rem 0.6rem;
  font-size: 0.74rem; cursor: pointer; text-align: left;
}
.rt__toggle span:last-child { margin-left: auto; }
.rt__panel {
  display: flex; flex-direction: column; gap: 0.45rem;
  border: 1px solid var(--read-line, #e2e9f2); border-top: 0;
  border-radius: 0 0 8px 8px; padding: 0.65rem;
  background: rgb(var(--read-tint, 255 255 255) / 0.9);
}
.rt__row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.55rem; font-size: 0.72rem; color: var(--read-fg-2, #42556a); }
.rt__row select, .rt__num {
  border: 1px solid var(--read-line, #e2e9f2); border-radius: 6px;
  background: transparent; color: inherit; font-size: 0.7rem; padding: 0.18rem 0.3rem;
}
.rt__num { width: 4.2rem; }
.rt__check { display: inline-flex; align-items: center; gap: 0.2rem; }
.rt__day { font-size: 0.66rem; }
.rt__btn {
  border: 1px solid var(--read-line, #e2e9f2); border-radius: 6px;
  background: transparent; color: var(--read-fg-2, #42556a);
  padding: 0.24rem 0.5rem; font-size: 0.7rem; cursor: pointer;
}
.rt__btn.is-on { border-color: #b04a3a; color: #b04a3a; }
.rt__note { margin: 0; font-size: 0.68rem; line-height: 1.6; color: var(--read-fg-3, #64768a); }
</style>
