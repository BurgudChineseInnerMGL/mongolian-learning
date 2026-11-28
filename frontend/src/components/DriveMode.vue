<script setup lang="ts">
/**
 * 车机（导航）模式：全屏的**车机 HMI**，不是"放大的电台面板"。
 *
 * 设计约束（详见 车机模式设计.md）：
 *   · 大字号 / 大图标：主按键 ≥ 62px，快捷栏 ≥ 64px，正文不小于 9.5px（车机近距观看）；
 *   · 低干扰：一屏只有三张卡 + 一条状态栏 + 一条快捷栏，没有第二层菜单；
 *   · 暗底高对比：固定深色，不跟站点日/夜主题；正文用 #e8f2ee 而不是纯白，压夜间眩光；
 *   · 行车降级：`driving` 为真时，换台列表、空调这类"要看要挑"的操作直接置灰；
 *   · 动效克制：只有"连接中"一处呼吸和语音的声波，其余全部无过渡。
 *
 * **数据诚实的边界**：导航路线、车速、温度、蓝牙、空调是车机（CAN 总线 / 车机 OS）
 * 才知道的，浏览器拿不到。这些位置做成**接入位**：虚线 + 「—」，鼠标悬停给出说明，
 * 宿主注入就活。绝不为了让界面"满"而编一个 26°C、编一条"前方 300 米右转"。
 * 真实可得的全部用真的：时间、日期、网络类型、电量（Battery API）、本次时长。
 *
 * 这个组件**不持有播放器**：没有 <audio>、没有 hls 句柄。播放全在
 * EntertainmentPanel（一个 audio + 一个 attachStream），这里只收 props 发事件。
 * 原因：本组件被 Teleport 到 body（要盖住站点导航、躲开面板 clip-path 切角），
 * 传送目标一变（进出真全屏）子树就重建 —— 媒体元素在里面的话播放会断。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import T from '@/components/T.vue'
import MnColumns from '@/components/MnColumns.vue'
import { useI18nStore } from '@/stores/i18n'
import type { EntItem } from '@/utils/entertainment'

const props = defineProps<{
  stations: EntItem[]
  current: EntItem | null
  paused: boolean
  loading: boolean
  error: string
  volume: number
}>()

const emit = defineEmits<{
  (e: 'pick', item: EntItem): void
  (e: 'toggle'): void
  (e: 'prev'): void
  (e: 'next'): void
  (e: 'vol', delta: number): void
  (e: 'home'): void
  (e: 'close'): void
}>()

const { t } = useI18nStore()

/* ── 传送目标：真全屏时得送进全屏元素里，否则盖不上 ───────── */
const teleportTo = ref<HTMLElement>(document.body)
function syncTeleport() {
  teleportTo.value = (document.fullscreenElement as HTMLElement | null) ?? document.body
}

/* ── 时间：状态栏唯一"每分钟都在变"的信息 ────────────────── */
const now = ref(new Date())
const clock = computed(() => {
  const d = now.value
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
})
const dateText = computed(() => {
  const d = now.value
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()] ?? ''
  return `${week} ${d.getMonth() + 1}.${String(d.getDate()).padStart(2, '0')}`
})
let clockTimer = 0

/* ── 本次驾驶时长：进模式开始算，真实数据 ──────────────────── */
const startedAt = Date.now()
const elapsed = ref(0)
const driveTime = computed(() => {
  const s = elapsed.value
  const m = Math.floor(s / 60)
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
})

/* ── 网络 / 电量：浏览器真能读到的两项车况 ─────────────────── */
const online = ref(navigator.onLine)
const netType = ref('')
function readNet() {
  online.value = navigator.onLine
  const c = (navigator as Navigator & { connection?: { effectiveType?: string } }).connection
  netType.value = c?.effectiveType ?? ''
}
const netText = computed(() => {
  if (!online.value) return '离线'
  const map: Record<string, string> = { '4g': '4G', '3g': '3G', '2g': '2G', 'slow-2g': '2G' }
  return map[netType.value] ?? '在线'
})

interface BatteryLike {
  level: number
  charging: boolean
  addEventListener: (type: string, cb: () => void) => void
}
const battery = ref<number | null>(null)

/* ── 行车 / 驻车：行车时"需要看和挑"的操作全部降级 ─────────── */
const driving = ref(true)

/* ── 卡片状态 ────────────────────────────────────────── */
const listing = ref(false)
const volOpen = ref(false)

/* 行车中把换台列表和音量浮层收起来：不能一边开一边在列表里挑 */
watch(driving, (on) => {
  if (on) {
    listing.value = false
    volOpen.value = false
  }
})

const stateText = computed(() => {
  if (!props.current) return props.stations.length ? '选一个台开始' : '没有可播的台'
  if (props.loading) return '正在连…'
  if (props.error) return props.error
  return props.paused ? '已暂停' : '正在播放'
})
const isError = computed(() => !!props.error)
const playingNow = computed(
  () => !!props.current && !props.paused && !props.loading && !props.error
)
const pct = computed(() => Math.round(props.volume * 100))

/* ── 语音：能真用就用 Web Speech，不能就明说 ─────────────── */
type SpeechCtor = new () => {
  lang: string
  interimResults: boolean
  maxAlternatives: number
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onerror: (() => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}
const Speech =
  (window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor })
    .SpeechRecognition ??
  (window as unknown as { webkitSpeechRecognition?: SpeechCtor }).webkitSpeechRecognition

const voice = ref<'idle' | 'listening' | 'unsupported' | 'miss'>('idle')
let recognizer: InstanceType<SpeechCtor> | null = null
let voiceTimer = 0

/** 识别结果通常带"台 / 广播 / 蒙语"这些尾巴，先剔掉再做包含匹配 */
function say(text: string): EntItem | null {
  const clean = text.replace(/[\s,，。.]/g, '').replace(/电台|广播|频道|蒙语|蒙古语|听|放|播放/g, '')
  if (clean.length < 2) return null
  return (
    props.stations.find(
      (s) =>
        s.zh.includes(clean) ||
        clean.includes(s.zh.replace(/蒙语|广播|综合|FM[\d.]+/g, '').trim())
    ) ?? null
  )
}

function startVoice() {
  if (!Speech) {
    voice.value = 'unsupported'
    window.clearTimeout(voiceTimer)
    voiceTimer = window.setTimeout(() => (voice.value = 'idle'), 3200)
    return
  }
  if (voice.value === 'listening') {
    recognizer?.stop()
    return
  }
  try {
    const r = new Speech()
    r.lang = 'zh-CN'
    r.interimResults = false
    r.maxAlternatives = 1
    r.onresult = (ev) => {
      const said = ev.results?.[0]?.[0]?.transcript ?? ''
      const hit = say(said)
      if (hit) {
        emit('pick', hit)
        voice.value = 'idle'
      } else {
        voice.value = 'miss'
        window.clearTimeout(voiceTimer)
        voiceTimer = window.setTimeout(() => (voice.value = 'idle'), 2600)
      }
    }
    r.onerror = () => {
      voice.value = 'miss'
      window.clearTimeout(voiceTimer)
      voiceTimer = window.setTimeout(() => (voice.value = 'idle'), 2600)
    }
    r.onend = () => {
      if (voice.value === 'listening') voice.value = 'idle'
      recognizer = null
    }
    recognizer = r
    r.start()
    voice.value = 'listening'
    window.clearTimeout(voiceTimer)
    /* 没人说话时 Web Speech 会一直挂着，给它 8 秒 */
    voiceTimer = window.setTimeout(() => {
      recognizer?.stop()
      voice.value = 'idle'
    }, 8000)
  } catch {
    voice.value = 'unsupported'
    window.clearTimeout(voiceTimer)
    voiceTimer = window.setTimeout(() => (voice.value = 'idle'), 3200)
  }
}

/* ── 键盘 / 方向盘按键 ───────────────────────────────── */
function onKey(ev: KeyboardEvent) {
  const k = ev.key
  if (k === 'Escape') {
    ev.preventDefault()
    emit('close')
  } else if (k === ' ' || k === 'Spacebar') {
    ev.preventDefault()
    emit('toggle')
  } else if (k === 'ArrowLeft') {
    ev.preventDefault()
    emit('prev')
  } else if (k === 'ArrowRight') {
    ev.preventDefault()
    emit('next')
  } else if (k === 'ArrowUp') {
    ev.preventDefault()
    emit('vol', 0.1)
  } else if (k === 'ArrowDown') {
    ev.preventDefault()
    emit('vol', -0.1)
  }
}

/* ── 屏幕常亮 ────────────────────────────────────────── */
interface WakeSentinel {
  release: () => Promise<void>
}
const wakeApi = (navigator as Navigator & {
  wakeLock?: { request: (type: 'screen') => Promise<WakeSentinel> }
}).wakeLock
let sentinel: WakeSentinel | null = null
async function grabWake() {
  if (!wakeApi?.request || sentinel) return
  try {
    sentinel = await wakeApi.request('screen')
  } catch {
    /* 不支持/被策略拦：静默跳过 */
  }
}
function dropWake() {
  void sentinel?.release().catch(() => {})
  sentinel = null
}
function onVisible() {
  if (document.visibilityState === 'visible') void grabWake()
}

const playBtn = ref<HTMLButtonElement | null>(null)

onMounted(async () => {
  syncTeleport()
  document.addEventListener('fullscreenchange', syncTeleport)
  document.addEventListener('visibilitychange', onVisible)
  document.addEventListener('keydown', onKey)
  window.addEventListener('online', readNet)
  window.addEventListener('offline', readNet)

  readNet()
  clockTimer = window.setInterval(() => {
    now.value = new Date()
    elapsed.value = Math.floor((Date.now() - startedAt) / 1000)
  }, 1000)

  const getBattery = (navigator as Navigator & { getBattery?: () => Promise<BatteryLike> }).getBattery
  if (getBattery) {
    try {
      const b = await getBattery.call(navigator)
      const sync = () => (battery.value = Math.round(b.level * 100))
      sync()
      b.addEventListener('levelchange', sync)
    } catch {
      /* 不支持就算了 */
    }
  }

  void grabWake()
  playBtn.value?.focus()
})

onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', syncTeleport)
  document.removeEventListener('visibilitychange', onVisible)
  document.removeEventListener('keydown', onKey)
  window.removeEventListener('online', readNet)
  window.removeEventListener('offline', readNet)
  window.clearInterval(clockTimer)
  window.clearTimeout(voiceTimer)
  try {
    recognizer?.stop()
  } catch {
    /* 已经停了 */
  }
  dropWake()
})
</script>

<template>
  <Teleport :to="teleportTo">
    <div class="hmi" role="dialog" aria-modal="true" :aria-label="t('车机模式')">
      <!-- ① 状态栏：只放"扫一眼"的信息，不放可点控件（除了驻车切换与退出） -->
      <header class="hmi__status">
        <span class="hmi__time">{{ clock }}</span>
        <span class="hmi__date">{{ dateText }}</span>
        <span class="hmi__vr" aria-hidden="true"></span>

        <!-- 车机才知道的：做成接入位（虚线 + 「—」），不编数值 -->
        <span class="hmi__stat is-slot" :title="t('车机未提供，接入后显示')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
            <circle cx="12" cy="12" r="4.2" />
            <path d="M12 2.6v2.6M12 18.8v2.6M2.6 12h2.6M18.8 12h2.6M5.4 5.4l1.9 1.9M16.7 16.7l1.9 1.9M18.6 5.4l-1.9 1.9M7.3 16.7l-1.9 1.9" />
          </svg>
          <b>--°</b>
        </span>
        <span class="hmi__stat is-slot" :title="t('车机未提供，接入后显示')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
            <path d="M7.5 7.5 16.5 16.5 12 21V3l4.5 4.5L7.5 16.5" stroke-linejoin="round" />
          </svg>
        </span>

        <span class="hmi__stat">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="M4 17.5v-3M9.3 17.5v-6M14.7 17.5v-9M20 17.5v-12.2" stroke-linecap="round" />
          </svg>
          <b>{{ netText }}</b>
        </span>
        <span v-if="battery !== null" class="hmi__stat">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
            <rect x="2.8" y="7.5" width="16.4" height="9" rx="2.2" />
            <path d="M21.4 10.6v2.8" stroke-linecap="round" />
            <rect
              x="4.6"
              y="9.3"
              :width="Math.max(1, (battery / 100) * 12.8)"
              height="5.4"
              rx="1"
              fill="currentColor"
              stroke="none"
            />
          </svg>
          <b>{{ battery }}%</b>
        </span>

        <button
          type="button"
          class="hmi__gear"
          :class="{ 'is-driving': driving }"
          :aria-pressed="driving ? 'true' : 'false'"
          @click="driving = !driving"
        >
          <span class="hmi__gear-dot" aria-hidden="true"></span>
          <T flat>{{ driving ? '行驶中' : 'P 驻车' }}</T>
        </button>
        <button type="button" class="hmi__exit" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <path d="M6 6l12 12M18 6 6 18" stroke-linecap="round" />
          </svg>
          <T flat>退出</T>
        </button>
      </header>

      <!-- ② 快捷栏：返回 / 主页 / 音量 / 空调 / 语音，全是常驻大按键 -->
      <nav class="hmi__dock" :aria-label="t('快捷操作')">
        <button type="button" class="dock__btn" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <path d="M14.5 5.5 8 12l6.5 6.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span><T flat>返回</T></span>
        </button>
        <button type="button" class="dock__btn" @click="emit('home')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <path
              d="M4.5 10.6 12 4.5l7.5 6.1V19a1 1 0 0 1-1 1h-4v-5.4h-5V20h-4a1 1 0 0 1-1-1z"
              stroke-linejoin="round"
            />
          </svg>
          <span><T flat>主页</T></span>
        </button>
        <button
          type="button"
          class="dock__btn"
          :class="{ 'is-on': volOpen }"
          :aria-pressed="volOpen ? 'true' : 'false'"
          @click="volOpen = !volOpen"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <path d="M4.5 9.5h3l4-3.4v11.8l-4-3.4h-3z" stroke-linejoin="round" />
            <path d="M15.2 9.2a3.6 3.6 0 0 1 0 5.6M17.6 6.8a7 7 0 0 1 0 10.4" stroke-linecap="round" />
          </svg>
          <span><T flat>音量</T></span>
        </button>
        <!-- 空调属于车机（CAN 总线），浏览器碰不到：常驻但明确置灰，不做成"点了没反应" -->
        <button type="button" class="dock__btn is-slotbtn" disabled :title="t('空调由车机控制，网页无法操作')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <circle cx="12" cy="12" r="2.2" />
            <path
              d="M12 3.2c2.4 2.6 2.4 4.6 0 6.6M12 20.8c-2.4-2.6-2.4-4.6 0-6.6M4.4 7.6c3.4.6 4.9 2 5.6 4.4M19.6 16.4c-3.4-.6-4.9-2-5.6-4.4M19.6 7.6c-3.4.6-4.9 2-5.6 4.4M4.4 16.4c3.4-.6 4.9-2 5.6-4.4"
              stroke-linecap="round"
            />
          </svg>
          <span><T flat>空调</T></span>
        </button>
        <button type="button" class="dock__btn" :class="{ 'is-on': voice === 'listening' }" @click="startVoice">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <rect x="9.2" y="3.4" width="5.6" height="9.6" rx="2.8" />
            <path d="M5.8 11.6a6.2 6.2 0 0 0 12.4 0M12 17.8V21" stroke-linecap="round" />
          </svg>
          <span><T flat>语音</T></span>
        </button>

        <!-- 音量浮层：步进按钮 + 十格条，行驶中不拖滑块 -->
        <div v-if="volOpen" class="dock__vol">
          <button type="button" class="dock__volkey" :aria-label="`${t('音量')} ＋`" @click="emit('vol', 0.1)">
            <span aria-hidden="true">＋</span>
          </button>
          <div class="dock__bars" aria-hidden="true">
            <i v-for="n in 10" :key="n" :class="{ on: props.volume >= n / 10 - 0.001 }"></i>
          </div>
          <span class="dock__pct">{{ pct }}</span>
          <button type="button" class="dock__volkey" :aria-label="`${t('音量')} −`" @click="emit('vol', -0.1)">
            <span aria-hidden="true">−</span>
          </button>
        </div>
      </nav>

      <!-- ③ 主区：导航占主视觉，音乐与车况在右侧上下分屏 -->
      <main class="hmi__main">
        <!-- 导航：路线来自车机，这里只有接入位与抽象路网示意（不画任何地理边界/地名） -->
        <section class="hmi__card hmi__nav">
          <header class="hmi__card-h">
            <h3><T flat>导航</T></h3>
            <span class="hmi__card-en">NAVIGATION</span>
            <span class="hmi__card-badge is-slot"><T flat>未接入</T></span>
          </header>

          <div class="nav">
            <svg class="nav__art" viewBox="0 0 560 380" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
              <defs>
                <pattern id="hmiGrid" width="46" height="46" patternUnits="userSpaceOnUse">
                  <path d="M46 0H0v46" fill="none" stroke="rgb(140 200 190 / 0.07)" stroke-width="1" />
                </pattern>
                <linearGradient id="hmiFade" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="rgb(6 18 24 / 0)" />
                  <stop offset="100%" stop-color="rgb(6 18 24 / 0.94)" />
                </linearGradient>
              </defs>
              <rect width="560" height="380" fill="url(#hmiGrid)" />
              <!-- 抽象路网：只是几何，没有任何地理含义 -->
              <path
                d="M-20 300 150 210 300 250 560 150"
                fill="none"
                stroke="rgb(140 200 190 / 0.16)"
                stroke-width="10"
                stroke-linejoin="round"
              />
              <path d="M120 -20 190 130 300 250 330 400" fill="none" stroke="rgb(140 200 190 / 0.12)" stroke-width="8" />
              <!-- 主路线 -->
              <path
                d="M60 340 150 250 262 268 372 176 470 96"
                fill="none"
                stroke="var(--accent)"
                stroke-width="6"
                stroke-linecap="round"
                stroke-linejoin="round"
                opacity="0.85"
              />
              <circle cx="60" cy="340" r="9" fill="var(--accent)" opacity="0.9" />
              <circle cx="470" cy="96" r="13" fill="none" stroke="var(--accent)" stroke-width="4" />
              <circle cx="470" cy="96" r="4.5" fill="var(--accent)" />
              <rect y="210" width="560" height="170" fill="url(#hmiFade)" />
            </svg>

            <div class="nav__hint">
              <b><T flat>导航未接入</T></b>
              <i><T flat>路线、转向与剩余里程由车机提供；接入后这里显示实时指引。</T></i>
            </div>

            <div class="nav__readouts">
              <div class="readout">
                <span><T flat>剩余里程</T></span>
                <b class="is-slot">--</b>
                <em>km</em>
              </div>
              <div class="readout">
                <span><T flat>预计到达</T></span>
                <b class="is-slot">--:--</b>
              </div>
              <div class="readout">
                <span><T flat>平均车速</T></span>
                <b class="is-slot">--</b>
                <em>km/h</em>
              </div>
            </div>
          </div>
        </section>

        <!-- 音乐：这里唯一有真内容、能真出声的卡片 -->
        <section class="hmi__card hmi__media">
          <header class="hmi__card-h">
            <h3><T flat>音乐</T></h3>
            <span class="hmi__card-en">MEDIA</span>
            <button
              type="button"
              class="hmi__card-act"
              :disabled="driving"
              :title="driving ? t('行驶中不能换台，停车后可操作') : t('换台')"
              @click="listing = !listing"
            >
              <T flat>{{ listing ? '收起' : '换台' }}</T>
            </button>
          </header>

          <!-- 正在播 -->
          <div v-if="!listing" class="media">
            <div class="media__name">
              <span v-if="current" class="media__mn"><MnColumns :text="current.mn" /></span>
              <span class="media__zh">
                {{ current ? t(current.zh) : t('还没有在播') }}
              </span>
              <span class="media__state" :class="{ 'is-err': isError }"><T flat :k="stateText" /></span>
            </div>

            <div class="media__keys">
              <button type="button" class="media__key" :aria-label="t('上一台')" @click="emit('prev')">
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M7 5h2.4v14H7zM19.5 5.4v13.2L9.6 12z" />
                </svg>
              </button>
              <button
                ref="playBtn"
                type="button"
                class="media__key media__key--play"
                :class="{ 'is-loading': loading }"
                :aria-label="t(paused || !current ? '播放' : '暂停')"
                @click="emit('toggle')"
              >
                <svg v-if="paused || !current" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M8 5.5v13l11-6.5z" />
                </svg>
                <svg v-else viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M7 5h4v14H7zM13 5h4v14h-4z" />
                </svg>
              </button>
              <button type="button" class="media__key" :aria-label="t('下一台')" @click="emit('next')">
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M14.6 5h2.4v14h-2.4zM4.5 5.4v13.2L14.4 12z" />
                </svg>
              </button>
            </div>
          </div>

          <!-- 换台列表：行车中入口置灰（车机 HMI 的标准做法），停车后可展开 -->
          <div v-else class="media__list">
            <button
              v-for="s in stations"
              :key="s.id"
              type="button"
              class="media__row"
              :class="{ 'is-on': current?.id === s.id }"
              @click="emit('pick', s)"
            >
              <span class="media__row-mn"><MnColumns :text="s.mn" /></span>
              <span class="media__row-zh">{{ t(s.zh) }}</span>
              <i v-if="current?.id === s.id && playingNow" class="media__wave" aria-hidden="true"><b></b><b></b><b></b></i>
            </button>
          </div>
        </section>

        <!-- 车况：四个大数字，真实数据优先 -->
        <section class="hmi__card hmi__car">
          <header class="hmi__card-h">
            <h3><T flat>车况</T></h3>
            <span class="hmi__card-en">VEHICLE</span>
          </header>
          <div class="car">
            <div class="car__cell">
              <span><T flat>车速</T></span>
              <b class="is-slot">--</b>
              <em>km/h</em>
            </div>
            <div class="car__cell">
              <span><T flat>本次</T></span>
              <b>{{ driveTime }}</b>
              <em>h:m</em>
            </div>
            <div class="car__cell">
              <span><T flat>网络</T></span>
              <b class="car__word">{{ netText }}</b>
              <em />
            </div>
            <div class="car__cell">
              <span><T flat>电量</T></span>
              <b :class="{ 'is-slot': battery === null }">{{ battery ?? '—' }}</b>
              <em v-if="battery !== null">%</em>
              <em v-else />
            </div>
          </div>
        </section>
      </main>

      <!-- ④ 语音浮层：说台名直接切台，行驶中这是唯一"有信息量"的操作方式 -->
      <div v-if="voice !== 'idle'" class="hmi__voice" :class="`is-${voice}`" role="status">
        <svg v-if="voice === 'listening'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
          <rect x="9.2" y="3.4" width="5.6" height="9.6" rx="2.8" />
          <path d="M5.8 11.6a6.2 6.2 0 0 0 12.4 0M12 17.8V21" stroke-linecap="round" />
        </svg>
        <span>
          <T v-if="voice === 'listening'" flat>正在听…说台名</T>
          <T v-else-if="voice === 'unsupported'" flat>这个设备不支持语音识别</T>
          <T v-else flat>没听清，再说一次</T>
        </span>
      </div>

      <p class="hmi__foot">
        <T flat>虚线为车机未提供的信息，接入后自动显示。</T>
      </p>
    </div>
  </Teleport>
</template>

<style scoped>
/* 尺寸单位用 px + vh 的 clamp：车机分辨率跨度大（1024×600 ~ 1920×1080），
   用 rem 会跟站点的"界面缩放"偏好打架，放大一档整个 HMI 就挤爆。 */
.hmi {
  --accent: #58cc02;
  --accent-soft: rgb(88 204 2 / 0.14);
  --fg: #e8f2ee; /* 不用纯白：夜间/雨天纯白字眩光重 */
  --fg2: #9db3ae;
  --fg3: #6f847f;
  --card: rgb(11 26 33 / 0.9);
  --card-2: rgb(14 32 40 / 0.94);
  --line: rgb(255 255 255 / 0.07);
  --line-2: rgb(255 255 255 / 0.12);
  --r: 18px;
  --gap: clamp(8px, 1.2vh, 14px);
  --dock: clamp(64px, 9.4vh, 84px);
  --pad: clamp(10px, 1.6vh, 18px);

  position: fixed;
  inset: 0;
  z-index: 100; /* 压过 toast(90)、裁剪弹窗(95/96) */
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr) auto;
  gap: var(--gap);
  padding: max(8px, env(safe-area-inset-top)) max(14px, env(safe-area-inset-right))
    max(8px, env(safe-area-inset-bottom)) max(14px, env(safe-area-inset-left));
  background: radial-gradient(125% 95% at 18% 0%, #0b2028 0%, #061219 55%, #030a10 100%);
  color: var(--fg);
  font-family: system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  writing-mode: horizontal-tb;
  overflow: hidden;
  overscroll-behavior: contain;
  user-select: none;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;
}

.hmi button {
  font-family: inherit;
  color: inherit;
  cursor: pointer;
  transition: none; /* 行车界面不要过渡动画，避免"追动画"分心 */
}
.hmi button:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 3px;
}
.hmi button:disabled {
  cursor: not-allowed;
}

/* ── ① 状态栏 ─────────────────────────────────────────── */
.hmi__status {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: clamp(8px, 0.9vw, 16px);
  padding: 0 clamp(2px, 0.4vw, 8px) clamp(6px, 1vh, 10px);
  border-bottom: 1px solid var(--line);
}
.hmi__time {
  font: 600 clamp(22px, 3.6vh, 32px) / 1 ui-monospace, 'Consolas', monospace;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}
.hmi__date {
  font-size: clamp(11px, 1.7vh, 14px);
  color: var(--fg2);
}
.hmi__vr {
  width: 1px;
  height: 1.1em;
  background: var(--line-2);
}
.hmi__stat {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: clamp(12px, 1.8vh, 14px);
  color: var(--fg2);
}
.hmi__stat svg {
  width: clamp(15px, 2.2vh, 19px);
  height: clamp(15px, 2.2vh, 19px);
}
.hmi__stat b {
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
/* 接入位：虚线下划线 + 弱化色，看起来是"等数据"而不是"坏了" */
.is-slot {
  color: var(--fg3);
  border-bottom: 1px dashed rgb(255 255 255 / 0.22);
  padding-bottom: 1px;
}

.hmi__gear {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0.3rem 0.7rem;
  border: 1px solid var(--line-2);
  border-radius: 999px;
  background: rgb(255 255 255 / 0.04);
  font-size: clamp(11px, 1.7vh, 13px);
  color: var(--fg2);
}
.hmi__gear.is-driving {
  border-color: rgb(88 204 2 / 0.4);
  color: #bfe6a8;
}
.hmi__gear-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--fg3);
}
.hmi__gear.is-driving .hmi__gear-dot {
  background: var(--accent);
  box-shadow: 0 0 0 3px rgb(88 204 2 / 0.18);
}
.hmi__exit {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0.34rem 0.8rem;
  border: 1px solid var(--line-2);
  border-radius: 999px;
  background: rgb(255 255 255 / 0.04);
  font-size: clamp(11px, 1.7vh, 13px);
  color: var(--fg2);
}
.hmi__exit svg {
  width: 14px;
  height: 14px;
}
.hmi__exit:hover {
  color: var(--fg);
}

/* ── ② 快捷栏 ─────────────────────────────────────────── */
.hmi__dock {
  position: relative;
  grid-column: 1;
  grid-row: 2;
  display: flex;
  flex-direction: column;
  justify-content: space-evenly;
  gap: clamp(6px, 1vh, 10px);
  padding: clamp(8px, 1.6vh, 16px) clamp(6px, 1vh, 10px);
  border: 1px solid var(--line);
  border-radius: var(--r);
  background: var(--card);
}
.dock__btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: var(--dock);
  min-height: var(--dock);
  padding: 4px 2px;
  border: 1px solid transparent;
  border-radius: 14px;
  background: transparent;
  color: var(--fg2);
}
.dock__btn svg {
  width: clamp(22px, 3.2vh, 28px);
  height: clamp(22px, 3.2vh, 28px);
}
.dock__btn span {
  font-size: clamp(11px, 1.7vh, 13px);
  line-height: 1.1;
}
.dock__btn:hover {
  background: rgb(255 255 255 / 0.05);
  color: var(--fg);
}
.dock__btn:active {
  background: var(--accent-soft);
  border-color: rgb(88 204 2 / 0.35);
}
.dock__btn.is-on {
  background: var(--accent-soft);
  border-color: rgb(88 204 2 / 0.4);
  color: #d6f0c4;
}
.dock__btn:disabled {
  color: rgb(255 255 255 / 0.22);
  background: transparent;
}

/* 音量浮层：从快捷栏右侧弹出 */
.dock__vol {
  position: absolute;
  left: calc(100% + 10px);
  bottom: clamp(60px, 14vh, 120px);
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border: 1px solid var(--line-2);
  border-radius: 14px;
  background: var(--card-2);
  box-shadow: 0 14px 34px rgb(0 0 0 / 0.5);
}
.dock__volkey {
  width: clamp(44px, 6.4vh, 54px);
  height: clamp(44px, 6.4vh, 54px);
  display: grid;
  place-items: center;
  border: 1px solid var(--line-2);
  border-radius: 12px;
  background: rgb(255 255 255 / 0.05);
  font-size: clamp(16px, 2.4vh, 20px);
  font-weight: 600;
}
.dock__volkey:active {
  background: var(--accent-soft);
}
.dock__bars {
  display: flex;
  align-items: flex-end;
  gap: 3px;
  height: clamp(22px, 3.4vh, 30px);
}
.dock__bars i {
  display: block;
  width: clamp(6px, 0.7vw, 9px);
  height: 100%;
  border-radius: 2px;
  background: rgb(255 255 255 / 0.14);
}
.dock__bars i.on {
  background: var(--accent);
}
.dock__pct {
  min-width: 2.2ch;
  text-align: right;
  font: 600 clamp(13px, 2vh, 16px) / 1 ui-monospace, 'Consolas', monospace;
  font-variant-numeric: tabular-nums;
  color: var(--fg2);
}

/* ── ③ 主区卡片 ──────────────────────────────────────── */
.hmi__main {
  grid-column: 2;
  grid-row: 2;
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr) minmax(0, 0.86fr);
  gap: var(--gap);
}
.hmi__card {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: var(--pad);
  border: 1px solid var(--line);
  border-radius: var(--r);
  background: var(--card);
  overflow: hidden;
}
.hmi__nav {
  grid-column: 1;
  grid-row: 1 / span 2;
}
.hmi__media {
  grid-column: 2;
  grid-row: 1;
}
.hmi__car {
  grid-column: 2;
  grid-row: 2;
}

.hmi__card-h {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex: 0 0 auto;
}
.hmi__card-h h3 {
  margin: 0;
  font-size: clamp(14px, 2.2vh, 17px);
  font-weight: 600;
  letter-spacing: 0.16em;
  color: var(--fg);
  white-space: nowrap;
}
.hmi__card-en {
  font-size: clamp(9px, 1.3vh, 11px);
  letter-spacing: 0.22em;
  color: var(--fg3);
}
.hmi__card-badge {
  margin-left: auto;
  font-size: clamp(10px, 1.5vh, 12px);
  border-bottom: none;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px dashed rgb(255 255 255 / 0.2);
}
.hmi__card-act {
  margin-left: auto;
  min-height: clamp(30px, 4.4vh, 38px);
  padding: 0 12px;
  border: 1px solid var(--line-2);
  border-radius: 999px;
  background: rgb(255 255 255 / 0.05);
  font-size: clamp(11px, 1.6vh, 13px);
  color: var(--fg2);
}
.hmi__card-act:disabled {
  color: rgb(255 255 255 / 0.3);
  border-color: rgb(255 255 255 / 0.08);
  background: transparent;
}

/* 导航卡：抽象路网铺满，读数压在下沿 */
.nav {
  position: relative;
  flex: 1;
  min-height: 0;
  margin: calc(var(--pad) * -1);
  margin-top: calc(var(--pad) * 0.4);
}
.nav__art {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.nav__hint {
  position: absolute;
  left: var(--pad);
  bottom: clamp(62px, 12vh, 96px);
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-width: min(78%, 34ch);
}
.nav__hint b {
  font-size: clamp(16px, 2.6vh, 22px);
  font-weight: 600;
  letter-spacing: 0.04em;
}
.nav__hint i {
  font-style: normal;
  font-size: clamp(11px, 1.65vh, 13px);
  line-height: 1.5;
  color: var(--fg2);
}
.nav__readouts {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  padding: 10px var(--pad) 4px;
  background: linear-gradient(to top, rgb(6 18 24 / 0.92), rgb(6 18 24 / 0));
}
.readout {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 3px;
  min-width: 0;
}
.readout em {
  font-style: normal;
  font-size: clamp(10px, 1.55vh, 12.5px);
  color: var(--fg3);
}
.readout span {
  flex: 1 0 100%;
  font-size: clamp(10px, 1.5vh, 12px);
  color: var(--fg3);
}
.readout b {
  font: 600 clamp(18px, 3.2vh, 26px) / 1.1 ui-monospace, 'Consolas', monospace;
  font-variant-numeric: tabular-nums;
}
/* 大号数字的接入位不加下划线：三个读数各拖一条长虚线会被读成分隔线 */
.readout b.is-slot,
.car__cell b.is-slot {
  border-bottom: none;
}

/* 音乐卡 */
.media {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: clamp(6px, 1.4vh, 14px);
  text-align: center;
}
.media__name {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  min-height: 0;
}
.media__mn {
  display: block;
  max-height: clamp(44px, 10vh, 96px);
  overflow: hidden;
  font-size: clamp(20px, 4.2vh, 34px);
  line-height: 1.1;
  color: #f4fffb;
}
.media__zh {
  font-size: clamp(16px, 2.6vh, 21px);
  font-weight: 600;
  color: var(--fg);
  max-width: 18ch;
  line-height: 1.3;
}
.media__state {
  font-size: clamp(11px, 1.7vh, 13px);
  color: var(--fg3);
  max-width: 24ch;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.media__state.is-err {
  color: #ff9b86;
}
.media__keys {
  display: flex;
  align-items: center;
  gap: clamp(10px, 2.2vw, 26px);
}
.media__key {
  display: grid;
  place-items: center;
  width: clamp(46px, 6.8vh, 60px);
  height: clamp(46px, 6.8vh, 60px);
  border: 1px solid var(--line-2);
  border-radius: 50%;
  background: rgb(255 255 255 / 0.05);
  color: var(--fg);
}
.media__key svg {
  width: 40%;
  height: 40%;
}
.media__key:active {
  background: var(--accent-soft);
}
.media__key--play {
  width: clamp(64px, 12vh, 96px);
  height: clamp(64px, 12vh, 96px);
  border-color: var(--accent);
  background: var(--accent);
  color: #05140a;
  box-shadow: 0 10px 26px rgb(88 204 2 / 0.22);
}
.media__key--play:active {
  background: #4bab01;
}
.media__key--play.is-loading {
  animation: hmi-breathe 1.5s ease-in-out infinite;
}
@keyframes hmi-breathe {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.55;
  }
}

/* 换台列表 */
.media__list {
  flex: 1;
  min-height: 0;
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: rgb(255 255 255 / 0.18) transparent;
}
.media__row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  /* 竖排蒙文一个字约 1.1em 高：行太矮会把词切成半截，所以给足行高 */
  min-height: clamp(58px, 9vh, 76px);
  padding: 2px 8px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: rgb(255 255 255 / 0.04);
  text-align: left;
}
.media__row.is-on {
  border-color: rgb(88 204 2 / 0.5);
  background: var(--accent-soft);
}
.media__row-mn {
  flex: 0 0 auto;
  display: block;
  min-width: 2rem;
  max-height: clamp(46px, 8.4vh, 66px);
  overflow: hidden;
  /* 不写 color 会继承 button 的墨色 —— 站点全局把 button 文字设成了深色，深色字压深色底等于看不见 */
  color: var(--fg);
  font-size: clamp(13px, 2vh, 15px);
  line-height: 1.1;
}
.media__row-zh {
  flex: 1;
  min-width: 0;
  font-size: clamp(12px, 1.85vh, 14px);
  color: var(--fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.media__wave {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 12px;
}
.media__wave b {
  display: block;
  width: 2px;
  height: 100%;
  background: var(--accent);
  animation: hmi-wave 0.9s ease-in-out infinite;
}
.media__wave b:nth-child(2) {
  animation-delay: 0.15s;
}
.media__wave b:nth-child(3) {
  animation-delay: 0.3s;
}
@keyframes hmi-wave {
  0%,
  100% {
    transform: scaleY(0.35);
  }
  50% {
    transform: scaleY(1);
  }
}

/* 车况卡：2×2 大数字 */
.car {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-template-rows: repeat(2, minmax(0, 1fr));
  gap: clamp(4px, 0.8vh, 8px);
  margin-top: clamp(4px, 1vh, 8px);
}
.car__cell {
  display: grid;
  grid-template-columns: auto auto;
  grid-template-rows: auto 1fr;
  align-items: end;
  justify-content: start;
  column-gap: 4px;
  padding: clamp(4px, 0.8vh, 8px) clamp(6px, 0.8vw, 10px);
  border-radius: 12px;
  background: rgb(255 255 255 / 0.035);
}
.car__cell span {
  grid-column: 1 / -1;
  font-size: clamp(9.5px, 1.4vh, 12px);
  color: var(--fg3);
  letter-spacing: 0.1em;
}
.car__cell b {
  font: 600 clamp(20px, 3.4vh, 28px) / 1 ui-monospace, 'Consolas', monospace;
  font-variant-numeric: tabular-nums;
  color: var(--fg);
}
.car__cell b.is-slot {
  border-bottom: none;
}
.car__cell em {
  font-style: normal;
  font-size: clamp(9px, 1.3vh, 11px);
  color: var(--fg3);
  padding-bottom: 2px;
}
.car__word {
  font-family: inherit !important;
  font-size: clamp(14px, 2.2vh, 18px) !important;
}

/* ④ 语音浮层 */
.hmi__voice {
  position: fixed;
  left: 50%;
  top: clamp(64px, 11vh, 96px);
  transform: translateX(-50%);
  z-index: 4;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 20px;
  border: 1px solid rgb(88 204 2 / 0.45);
  border-radius: 999px;
  background: rgb(8 24 18 / 0.94);
  box-shadow: 0 16px 40px rgb(0 0 0 / 0.55);
  font-size: clamp(12px, 1.9vh, 15px);
  color: #dcf6c8;
}
.hmi__voice svg {
  width: clamp(18px, 2.6vh, 22px);
  height: clamp(18px, 2.6vh, 22px);
  animation: hmi-breathe 1.2s ease-in-out infinite;
}
.hmi__voice.is-miss,
.hmi__voice.is-unsupported {
  border-color: rgb(255 255 255 / 0.16);
  color: var(--fg2);
}

.hmi__foot {
  grid-column: 1 / -1;
  grid-row: 3;
  margin: 0;
  padding: 0 2px;
  font-size: clamp(9px, 1.3vh, 11px);
  color: rgb(255 255 255 / 0.3);
}

@media (prefers-reduced-motion: reduce) {
  .media__key--play.is-loading,
  .media__wave b,
  .hmi__voice svg {
    animation: none;
  }
}

/* 竖屏 / 窄屏：卡片纵排，快捷栏落到底部横排（和真车机的竖屏版式一致） */
@media (orientation: portrait), (max-width: 52rem) {
  .hmi {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr) auto;
  }
  .hmi__dock {
    grid-column: 1;
    grid-row: 3;
    flex-direction: row;
    justify-content: space-around;
  }
  .dock__btn {
    width: auto;
    flex: 1;
  }
  .dock__vol {
    left: auto;
    right: 8px;
    bottom: calc(100% + 10px);
  }
  .hmi__main {
    grid-column: 1;
    grid-row: 2;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) minmax(0, 0.8fr) minmax(0, 0.62fr);
  }
  .hmi__nav {
    grid-column: 1;
    grid-row: 1;
  }
  .hmi__media {
    grid-column: 1;
    grid-row: 2;
  }
  .hmi__car {
    grid-column: 1;
    grid-row: 3;
  }
  .hmi__foot {
    display: none;
  }
  .hmi__date {
    display: none;
  }
}
</style>
