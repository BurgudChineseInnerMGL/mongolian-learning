<script setup lang="ts">
/**
 * 「娱乐」面板：蒙语电视 + 蒙语广播（站内直接看 / 听）。
 *
 * 参考 mangas.cn/tv 那份「蒙语电视 / 电台」导航，但**不是照搬**：
 *   · 只留能站内播的（裸 m3u8 / mp3）；需要云听、听FM 这类 App 内协议的台不放按钮，
 *     放一个点了没反应的按钮比不放更糟，只在页脚交代一句。
 *   · 内蒙古台的两个频道是网页播放器，点开另开官方窗口，不在本站 iframe ——
 *     跨域、以及"把别人的播放在自己页面里"都不合适。
 *   · 流地址只放 https：本站是 https，http 的流会被按混合内容拦掉。
 *
 * 播放器为什么两套：
 *   电视 16:9 用 <video>，广播用 <audio>（隐藏）+ 底部一条播放栏。
 *   两者共用 utils/hls.ts 的 attachStream()：m3u8 走 hls.js，mp3 直接给 src。
 *   hls.js 是懒加载的，不点就不下载。
 *
 * 切台一定要 destroy 旧的：hls 实例不销毁会继续拉流，切几次就叠着好几路，
 * 内存和带宽都白烧。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import T from '@/components/T.vue'
import MnColumns from '@/components/MnColumns.vue'
import DriveMode from '@/components/DriveMode.vue'
import RadioLibrary from '@/components/RadioLibrary.vue'
import RadioTools from '@/components/RadioTools.vue'
import { useI18nStore } from '@/stores/i18n'
import { useUserStore } from '@/stores/user'
import { radioSettings, reportRadioHistory, type RadioSettings } from '@/api/radio'
import { attachStream, type QualityLevel, type StreamHandle } from '@/utils/hls'
import {
  RADIO_GROUPS,
  RADIO_STATIONS,
  TV_GROUPS,
  TV_CHANNELS,
  groupOf,
  type EntItem,
} from '@/utils/entertainment'
import {
  LiveSocket,
  addMark,
  deleteComment,
  liveState,
  postComment,
  removeMark,
  reportLive,
  reportWatch,
  saveLiveSettings,
  sendFavorite,
  sendLike,
  sendUnlike,
  sendUnfavorite,
  type LiveDanmaku,
  type LiveState,
} from '@/api/live'

const { t } = useI18nStore()
const route = useRoute()
const router = useRouter()

const tv = TV_CHANNELS
const radio = RADIO_STATIONS

/* ── 电视 ────────────────────────────────────────────── */
const videoEl = ref<HTMLVideoElement | null>(null)
const playerEl = ref<HTMLElement | null>(null)
const tvOn = ref<EntItem | null>(null)
const tvLoading = ref(false)
const tvError = ref('')
/** 自动播放被浏览器拦下（无手势/策略）时，给一个"点一下"的遮罩 */
const tvNeedTap = ref(false)
let tvHandle: StreamHandle | null = null

/** 能站内播的才进播放器；只有 href 的直接去官网 */
async function openTv(item: EntItem) {
  if (!item.stream) {
    if (item.href) window.open(item.href, '_blank', 'noopener')
    return
  }
  /* 同一个台再点一次：正常情况不动（正在播），但**出错之后**要能重试 ——
     否则 fatal error 把 hls 实例销毁了，用户只能先关掉再点，等于多一步 */
  if (tvOn.value?.id === item.id) {
    if (tvError.value) await startTv()
    return
  }
  closeTv()
  /* 电视一开就把广播停掉：两路同时出声没人受得了，也白占带宽 */
  stopRadio()
  tvOn.value = item
  tvError.value = ''
  await nextTick()
  await startTv()
}

async function startTv() {
  const el = videoEl.value
  const item = tvOn.value
  if (!el || !item?.stream) return
  tvLoading.value = true
  tvNeedTap.value = false
  tvError.value = ''
  tvHandle?.destroy()
  tvHandle = await attachStream(el, item.stream, {
    onError: (msg) => {
      tvLoading.value = false
      tvError.value = msg
    },
    onReady: () => {
      tvLoading.value = false
    },
    onLevels: (list) => {
      levels.value = list
      /* 账号里存的是档位偏好：单码率源拿不到档位，就老实留在"自动" */
      if (list.length && quality.value !== 'auto') {
        const wanted = { low: 0, mid: Math.floor((list.length - 1) / 2), high: list.length - 1 }[quality.value]
        tvHandle?.setLevel(wanted)
      }
    },
    onLevelChange: (id) => {
      currentLevel.value = id
    },
    onReconnect: (msg) => {
      liveStatus.value = msg
    },
  })
  try {
    await el.play()
  } catch {
    /* 自动播放被拦：留个"点一下"的按钮，别静默失败 */
    tvNeedTap.value = true
    tvLoading.value = false
  }
  /* 面板自身纵向滚动，视频往下会掉出视野：点完把它滚进来（已经在视野里就不动） */
  await nextTick()
  playerEl.value?.scrollIntoView({ block: 'nearest' })
  videoPaused.value = el.paused
  void loadLive()
}

function closeTv() {
  stopWatchTiming()
  socket?.close()
  socket = null
  levels.value = []
  currentLevel.value = -1
  isMini.value = false
  if (recorder) recorder.stop()
  clearInterval(recordTimer)
  tvHandle?.destroy()
  tvHandle = null
  tvOn.value = null
  tvLoading.value = false
  tvNeedTap.value = false
  tvError.value = ''
}

/* ── 广播 ────────────────────────────────────────────── */
const audioEl = ref<HTMLAudioElement | null>(null)
const radioOn = ref<EntItem | null>(null)
const radioError = ref('')
const radioPaused = ref(true)
/** 正在连流（车机模式要有这个状态，不然点完一片静默分不清是"在连"还是"死了"） */
const radioLoading = ref(false)
/** 音量记在本机：每次进来都要重调音量太烦 */
const VOLUME_KEY = 'mn.ent.volume'
/** 上次听的台：车机模式下主按钮靠它做到"一次点击就出声" */
const LAST_KEY = 'mn.ent.last'
const volume = ref(0.8)
/** 广播偏好（缓冲 / 音质 / 流量上限 / 闹钟），跟账号同步 */
const radioPrefs = ref<RadioSettings | null>(null)
const radioNotice = ref('')

let radioHandle: StreamHandle | null = null

function rememberStation(id: string) {
  try {
    localStorage.setItem(LAST_KEY, id)
  } catch {
    /* 隐私模式写不了，不影响播放 */
  }
}

/** 上次听的台 → 没记录就第一个台（车机模式"按一下就播"的依据） */
function stationToResume(): EntItem | null {
  let id = ''
  try {
    id = localStorage.getItem(LAST_KEY) ?? ''
  } catch {
    /* 读不到就走兜底 */
  }
  return radio.find((s) => s.id === id) ?? radio[0] ?? null
}

async function playRadio(item: EntItem) {
  if (!item.stream) {
    if (item.href) window.open(item.href, '_blank', 'noopener')
    return
  }
  /* 同一个台再点：没出错就当作暂停/继续；出错之后当作重试（hls 已被销毁） */
  const same = radioOn.value?.id === item.id
  if (same && !radioError.value) {
    togglePause()
    return
  }
  stopRadio()
  /* 同理：听广播就把电视关掉（video 还在拉流的话声音会叠在一起） */
  closeTv()
  radioOn.value = item
  radioError.value = ''
  radioLoading.value = true
  rememberStation(item.id)
  await nextTick()
  const el = audioEl.value
  if (!el) return
  el.volume = volume.value
  radioHandle = await attachStream(el, item.stream, {
    bufferSeconds: radioPrefs.value?.bufferSeconds ?? 6,
    backupStream: item.backupStream || undefined,
    onError: (msg) => {
      radioError.value = msg
      radioPaused.value = true
      radioLoading.value = false
      markStationBroken(item.id)
    },
    onReady: () => {
      radioError.value = ''
    },
    onReconnect: (msg) => {
      radioNotice.value = msg
    },
  })
  try {
    await el.play()
    radioPaused.value = false
    setupMediaSession(item)
    startRadioHistory()
  } catch {
    radioPaused.value = true
    radioError.value = '浏览器拦下了自动播放，点一下播放按钮。'
  } finally {
    radioLoading.value = false
  }
}

/** 失效台标记：播放器读到错误就记一笔，电台库里会显示「可能失效」 */
function markStationBroken(key: string) {
  try {
    const keyName = 'mn.radio.broken'
    const list = JSON.parse(localStorage.getItem(keyName) ?? '[]') as string[]
    if (!Array.isArray(list) || list.includes(key)) return
    list.push(key)
    localStorage.setItem(keyName, JSON.stringify(list))
  } catch {
    /* 隐私模式忽略 */
  }
}

/** 媒体键 / 通知栏 / 车载物理键走 Media Session（浏览器支持时） */
function setupMediaSession(item: EntItem) {
  const ms = navigator.mediaSession
  if (!ms) return
  try {
    ms.metadata = new MediaMetadata({
      title: item.zh,
      artist: item.mn,
      album: t('本站广播'),
    })
    ms.setActionHandler('play', () => void togglePause())
    ms.setActionHandler('pause', () => void togglePause())
    ms.setActionHandler('previoustrack', () => stepStation(-1))
    ms.setActionHandler('nexttrack', () => stepStation(1))
  } catch {
    /* 浏览器不支持某些 action 就跳过 */
  }
}

/** 收听时长：每 15 秒记一次，切台/关闭时停止（页面后台也照记，因为是真在播） */
let radioHistoryTimer: ReturnType<typeof setInterval> | undefined
function startRadioHistory() {
  clearInterval(radioHistoryTimer)
  radioHistoryTimer = setInterval(() => {
    if (!radioOn.value || !user.isLoggedIn || audioEl.value?.paused) return
    void reportRadioHistory(radioOn.value.id, 15).catch(() => {})
  }, 15_000)
}

async function loadRadioPrefs() {
  try {
    radioPrefs.value = (await radioSettings()).settings
  } catch {
    /* 没登录就用默认值 */
  }
}

function togglePause() {
  const el = audioEl.value
  if (!el || !radioOn.value) return
  if (el.paused) void el.play().catch(() => {})
  else el.pause()
}

/**
 * 车机模式的主按钮：没有在播就"续上次那个台"，出错就重试，其余情况当暂停/继续。
 * 一步到位 —— 车机上多点一次就多分一次心。
 */
function toggleRadio() {
  if (!radioOn.value) {
    const target = stationToResume()
    if (target) void playRadio(target)
    return
  }
  if (radioError.value) {
    void playRadio(radioOn.value)
    return
  }
  togglePause()
}

/** 上一台 / 下一台：循环绕回。车机上比"在列表里找"安全 */
function stepStation(delta: number) {
  if (!radio.length) return
  const i = radio.findIndex((s) => s.id === radioOn.value?.id)
  const next = radio[(i < 0 ? 0 : (i + delta + radio.length) % radio.length)]
  if (next) void playRadio(next)
}

function bumpVolume(delta: number) {
  volume.value = Math.min(1, Math.max(0, Math.round((volume.value + delta) * 100) / 100))
}

function stopRadio() {
  clearInterval(radioHistoryTimer)
  radioHandle?.destroy()
  radioHandle = null
  radioOn.value = null
  radioError.value = ''
  radioPaused.value = true
  radioLoading.value = false
}

watch(volume, (v) => {
  if (audioEl.value) audioEl.value.volume = v
  try {
    localStorage.setItem(VOLUME_KEY, String(v))
  } catch {
    /* 隐私模式写不了，不影响播放 */
  }
})

/* ── 车机模式 ────────────────────────────────────────── */
/**
 * 车机模式只是"换一套界面"，播放器还是这一个 <audio>。
 * 所以进出都不碰流：关掉车机模式回到面板，广播继续放、底部播放条还在。
 */
const drive = ref(false)
/** 全屏是不是我们自己要的：用户进车机模式之前就在全屏，退出时不该顺手给他退掉 */
let fsOwned = false

function openDrive() {
  /* 车机模式不播视频：先把电视关掉，免得画面留在后面继续拉流 */
  closeTv()
  /* 真全屏：状态栏、地址栏都不该占车机的屏。
     requestFullscreen 必须在点击的同一个手势里发起，所以放在改状态之前、不 await */
  const el = document.documentElement
  if (!document.fullscreenElement && el.requestFullscreen) {
    fsOwned = true
    void el.requestFullscreen().catch(() => {
      fsOwned = false
    })
  }
  drive.value = true
}

function closeDrive() {
  drive.value = false
  if (fsOwned && document.fullscreenElement) {
    fsOwned = false
    void document.exitFullscreen().catch(() => {})
  }
}

/** 车机快捷栏的「主页」：不是再退一次，是回站点的第一屏 */
function goHome() {
  closeDrive()
  void router.replace({ query: { panel: 'study' } })
}

onMounted(() => {
  void loadRadioPrefs()
  try {
    const saved = Number(localStorage.getItem(VOLUME_KEY))
    if (Number.isFinite(saved) && saved >= 0 && saved <= 1) volume.value = saved
  } catch {
    /* 读不到就用默认 0.8 */
  }
  /* 深链：车机上把 /main?panel=entertainment&drive=1 存成书签，开机点开直接是车机模式 */
  if (String(route.query.drive ?? '') === '1') drive.value = true
})

/* 切面板不会卸载组件（13 个 section 一直在 DOM 里），但页面关掉时要停 —— 不停会接着响 */
onBeforeUnmount(() => {
  closeTv()
  stopRadio()
})

/* ── 直播互动：全部数据来自本站 ──────────────────────────── */
const user = useUserStore()
const tvGroup = ref<string>('全部')
const radioGroup = ref<string>('全部')
const visibleTv = computed(() => (tvGroup.value === '全部' ? tv : tv.filter((c) => groupOf(c) === tvGroup.value)))
const visibleRadio = computed(() =>
  radioGroup.value === '全部' ? radio : radio.filter((s) => groupOf(s) === radioGroup.value)
)

/** 本站正在看的人数 —— 不是电视台的收视数据，界面上必须写清楚 */
const live = ref<LiveState | null>(null)
const dmItems = ref<LiveDanmaku[]>([])
const dmText = ref('')
const dmAnonymous = ref(false)
const dmVisible = ref(true)
const livePanelOpen = ref(false)
const liveTab = ref<'danmaku' | 'comments' | 'settings' | 'report'>('danmaku')
const liveStatus = ref('')
const commentText = ref('')
const keywordText = ref('')
const reportReason = ref<'vulgar' | 'fraud' | 'flame'>('vulgar')
const reportDetail = ref('')
const reportDone = ref(false)
const hideOnline = ref(false)
const hideLocation = ref(true)
const dmMinLevel = ref(1)
const dmHideAnonymous = ref(false)
const dmKeywords = ref<string[]>([])
const quality = ref<'auto' | 'low' | 'mid' | 'high'>('auto')
const levels = ref<QualityLevel[]>([])
const currentLevel = ref(-1)
const videoPaused = ref(true)
const watchedSeconds = ref(0)
const isMini = ref(false)
const recording = ref(false)
const recordSeconds = ref(0)
let socket: LiveSocket | null = null
let recorder: MediaRecorder | null = null
let recordChunks: Blob[] = []
let recordTimer: ReturnType<typeof setInterval> | undefined
let watchTimer: ReturnType<typeof setInterval> | undefined
let firstWatchReport = true

/** 自己的屏蔽规则：关键词命中、等级不够、匿名弹幕，三种各自独立 */
const shownDanmaku = computed(() =>
  dmItems.value
    .filter((d) => {
      if (dmHideAnonymous.value && d.anonymous) return false
      if (d.level < dmMinLevel.value) return false
      const words = dmKeywords.value.map((w) => w.toLowerCase()).filter(Boolean)
      return !words.some((w) => d.body.toLowerCase().includes(w))
    })
    .slice(-50)
)

function goLogin() {
  void router.push({ path: '/login', query: { redirect: route.fullPath } })
}

function applyLiveState(state: LiveState) {
  live.value = state
  dmItems.value = state.danmaku
  watchedSeconds.value = state.history?.seconds ?? 0
  hideOnline.value = state.settings.hideOnline
  hideLocation.value = state.settings.hideLocation
  dmHideAnonymous.value = state.settings.dmHideAnonymous
  dmMinLevel.value = state.settings.dmMinLevel
  dmKeywords.value = [...state.settings.dmKeywords]
  quality.value = state.settings.quality
}

async function loadLive() {
  const item = tvOn.value
  if (!item?.stream) return
  try {
    const __s = await liveState(item.id)
    applyLiveState(__s)
    socket?.close()
    socket = new LiveSocket(item.id, {
      onDanmaku: (d) => {
        dmItems.value = [...dmItems.value, d].slice(-80)
      },
      onPresence: (online) => {
        if (live.value) live.value.online = online
      },
      onStatus: (msg) => {
        liveStatus.value = msg
      },
    })
    void socket.connect()
    startWatchTiming()
  } catch (err) {
    liveStatus.value = '互动数据没读出来，直播本身不受影响'
  }
}

/* 观看时长：每 15 秒报一次，页面切到后台或暂停时不记，避免挂着刷时长 */
function startWatchTiming() {
  stopWatchTiming(false)
  firstWatchReport = true
  watchTimer = setInterval(() => {
    const el = videoEl.value
    if (!tvOn.value || !user.isLoggedIn || !el || el.paused || document.visibilityState !== 'visible') return
    void reportWatch(tvOn.value.id, 15, firstWatchReport)
      .then(() => {
        firstWatchReport = false
        watchedSeconds.value += 15
        if (live.value) live.value.history.visits += 0
      })
      .catch(() => {})
  }, 15_000)
}

function stopWatchTiming(flush = true) {
  if (watchTimer) clearInterval(watchTimer)
  watchTimer = undefined
  if (flush && tvOn.value && user.isLoggedIn && !firstWatchReport) {
    /* 收尾这一下不记秒数，只把 last_at 更新交由下一次进来看历史排序；
       漏掉不足 15 秒的尾巴是可以接受的，比重复计数强。 */
  }
}

function sendDanmaku() {
  if (!tvOn.value) return
  if (!user.isLoggedIn) return goLogin()
  const body = dmText.value.trim()
  if (!body) return
  socket?.sendDanmaku(body, dmAnonymous.value)
  dmItems.value = [
    ...dmItems.value,
    {
      id: Date.now(),
      body,
      anonymous: dmAnonymous.value,
      level: live.value?.level ?? 1,
      name: dmAnonymous.value ? '匿名' : String(user.user?.displayName || user.user?.username || '我'),
      createdAt: new Date().toISOString(),
    },
  ].slice(-80)
  dmText.value = ''
}

async function sendComment() {
  if (!tvOn.value) return
  if (!user.isLoggedIn) return goLogin()
  const body = commentText.value.trim()
  if (!body) return
  try {
    const { comment } = await postComment(tvOn.value.id, body)
    if (live.value) live.value.comments.push(comment)
    commentText.value = ''
  } catch (err) {
    liveStatus.value = err instanceof Error ? err.message : '评论发出去了吗？再看一眼'
  }
}

async function removeComment(id: number) {
  try {
    await deleteComment(id)
    if (live.value) live.value.comments = live.value.comments.filter((c) => c.id !== id)
  } catch {
    liveStatus.value = '删不掉这条评论'
  }
}

async function toggleLike() {
  if (!tvOn.value) return
  if (!user.isLoggedIn) return goLogin()
  try {
    const res = live.value?.liked
      ? await sendUnlike(tvOn.value.id)
      : await sendLike(tvOn.value.id)
    if (live.value) {
      live.value.likes = res.likes
      live.value.liked = res.liked
    }
  } catch {
    liveStatus.value = '点赞没成功，稍后再试'
  }
}

async function toggleFavorite() {
  if (!tvOn.value) return
  if (!user.isLoggedIn) return goLogin()
  try {
    const res = live.value?.favorite
      ? await sendUnfavorite(tvOn.value.id)
      : await sendFavorite(tvOn.value.id)
    if (live.value) live.value.favorite = res.favorite
  } catch {
    liveStatus.value = '收藏没成功，稍后再试'
  }
}

async function doReport() {
  if (!tvOn.value) return
  if (!user.isLoggedIn) return goLogin()
  try {
    await reportLive({
      channel: tvOn.value.id,
      targetType: 'channel',
      reason: reportReason.value,
      detail: reportDetail.value.trim(),
    })
    reportDone.value = true
    reportDetail.value = ''
  } catch (err) {
    liveStatus.value = err instanceof Error ? err.message : '举报没提交成功'
  }
}

async function saveLivePrefs() {
  try {
    const res = await saveLiveSettings({
      hideOnline: hideOnline.value,
      hideLocation: hideLocation.value,
      dmHideAnonymous: dmHideAnonymous.value,
      dmMinLevel: dmMinLevel.value,
      dmKeywords: dmKeywords.value,
      quality: quality.value,
    })
    if (live.value) live.value.settings = res.settings
    socket?.setVisible(!hideOnline.value)
    liveStatus.value = '设置已保存到账号，换设备也跟着走'
    /* 隐私开关改完要立刻反映到在线人数：旧连接可能正在重连，
       干脆重建一次（时间戳票是一次性的，重连自然带上最新可见性）。 */
    void loadLive()
  } catch {
    liveStatus.value = '设置没保存上，请稍后再试'
  }
}

function addKeyword() {
  const word = keywordText.value.trim().slice(0, 20)
  if (word && dmKeywords.value.length < 40 && !dmKeywords.value.includes(word)) dmKeywords.value.push(word)
  keywordText.value = ''
}

async function addBookmark() {
  if (!tvOn.value) return
  if (!user.isLoggedIn) return goLogin()
  try {
    const { mark } = await addMark(tvOn.value.id, '这里', Math.floor(videoEl.value?.currentTime ?? 0))
    if (live.value) live.value.marks.push(mark)
  } catch {
    liveStatus.value = '标记没存上'
  }
}

async function dropBookmark(id: number) {
  try {
    await removeMark(id)
    if (live.value) live.value.marks = live.value.marks.filter((m) => m.id !== id)
  } catch {
    liveStatus.value = '标记删不掉'
  }
}

function takeShot() {
  const el = videoEl.value
  if (!el || !el.videoWidth) return
  try {
    const canvas = document.createElement('canvas')
    canvas.width = el.videoWidth
    canvas.height = el.videoHeight
    canvas.getContext('2d')?.drawImage(el, 0, 0)
    const a = document.createElement('a')
    a.href = canvas.toDataURL('image/png')
    a.download = `live-${tvOn.value?.id ?? 'shot'}-${Date.now()}.png`
    a.click()
  } catch {
    liveStatus.value = '这个流不允许截图（源站没开跨域）'
  }
}

/** 本地录制：MediaRecorder 录的是浏览器解码后的画面，不是源站原始码率 */
function toggleRecord() {
  const el = videoEl.value
  if (!el || !('captureStream' in el) || typeof MediaRecorder === 'undefined') {
    liveStatus.value = '这个浏览器不支持本地录制，换 Chrome / Edge 试试'
    return
  }
  if (recorder) {
    recorder.stop()
    return
  }
  try {
    const stream = (el as HTMLVideoElement & { captureStream: (fps?: number) => MediaStream }).captureStream(30)
    const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) =>
      MediaRecorder.isTypeSupported(m)
    )
    recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
    recordChunks = []
    recorder.ondataavailable = (e) => {
      if (e.data.size) recordChunks.push(e.data)
    }
    recorder.onstop = () => {
      for (const track of stream.getTracks()) track.stop()
      const blob = new Blob(recordChunks, { type: recorder?.mimeType || 'video/webm' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `live-${tvOn.value?.id ?? 'record'}-${Date.now()}.webm`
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
  } catch {
    liveStatus.value = '录制起不来，可能这个 streams 不让抓'
  }
}

function toggleVideoPause() {
  const el = videoEl.value
  if (!el) return
  if (el.paused) void el.play().then(() => (videoPaused.value = false)).catch(() => {})
  else {
    el.pause()
    videoPaused.value = true
  }
}

/** 小窗：先试原生画中画（跨标签页都在），不支持就退到站内悬浮窗 */
async function toggleMini() {
  const el = videoEl.value
  const pip = el as HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> }
  if (document.pictureInPictureElement) {
    await document.exitPictureInPicture().catch(() => {})
    return
  }
  if (el && pip.requestPictureInPicture && document.pictureInPictureEnabled) {
    try {
      await pip.requestPictureInPicture()
      return
    } catch {
      /* 权限/策略拒绝就退到站内悬浮窗 */
    }
  }
  isMini.value = !isMini.value
}

async function doCast() {
  const remote = (videoEl.value as unknown as { remote?: { prompt?: () => Promise<void> } } | null)?.remote
  if (!remote?.prompt) {
    liveStatus.value = '当前浏览器不支持投屏，换 Chrome 或带投屏的设备试试'
    return
  }
  try {
    await remote.prompt()
  } catch {
    liveStatus.value = '没找到可用的投屏设备'
  }
}

function setQuality(id: number) {
  tvHandle?.setLevel(id)
  currentLevel.value = id
  quality.value = id < 0 ? 'auto' : 'high'
}

async function reportTarget(targetType: 'danmaku' | 'comment', targetId: number) {
  if (!tvOn.value) return
  if (!user.isLoggedIn) return goLogin()
  try {
    await reportLive({
      channel: tvOn.value.id,
      targetType,
      targetId,
      reason: reportReason.value,
      detail: reportDetail.value.trim(),
    })
    liveStatus.value = '已收到举报，站主会处理'
  } catch (err) {
    liveStatus.value = err instanceof Error ? err.message : '举报没提交成功'
  }
}

function onQualityChange(event: Event) {
  const value = (event.target as HTMLSelectElement | null)?.value ?? 'auto'
  setQuality(value === 'auto' ? -1 : Number(value))
}

const liveTabs = ['danmaku', 'comments', 'settings', 'report'] as const
const reportReasons = ['vulgar', 'fraud', 'flame'] as const
const tvCount = computed(() => tv.length)
const radioCount = computed(() => radio.length)
</script>

<template>
  <div class="ent">
    <div class="ent__intro">
      <p class="ent__lead"><T>蒙语电视与广播 —— 点开就能看、就能听。</T></p>
      <!-- 车机模式入口：给"手机架在支架上 / 跑在车机屏上"的场景 -->
      <button type="button" class="ent__drive" @click="openDrive">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <path d="M3.2 13.2 5 8.1A2.2 2.2 0 0 1 7.1 6.6h9.8a2.2 2.2 0 0 1 2.1 1.5l1.8 5.1v4.3a.8.8 0 0 1-.8.8h-1.6" />
          <path d="M3.2 13.2h17.6M3.2 17.5v.8a.8.8 0 0 0 .8.8h1.4" />
          <circle cx="7.1" cy="16.6" r="1.7" />
          <circle cx="16.9" cy="16.6" r="1.7" />
        </svg>
        <T>车机模式</T>
      </button>
    </div>

    <!-- ① 电视 -->
    <section class="ent__block">
      <header class="ent__head">
        <h3 class="ent__h"><T>电视直播</T></h3>
        <span class="ent__en">TV</span>
        <i class="ent__count">{{ tvCount }}</i>
      </header>

      <!-- 分类分区：按台的性质筛，不另建频道表 -->
      <div class="ent__groups" role="group" :aria-label="t('电视分区')">
        <button
          v-for="g in TV_GROUPS"
          :key="g"
          type="button"
          class="ent__group"
          :class="{ 'is-on': tvGroup === g }"
          @click="tvGroup = g"
        >
          {{ t(g) }}
        </button>
      </div>

      <div class="ent__grid ent__grid--tv">
        <button
          v-for="c in visibleTv"
          :key="c.id"
          type="button"
          class="ent-card"
          :class="{ 'is-on': tvOn?.id === c.id }"
          @click="openTv(c)"
        >
          <span class="ent-card__mn"><MnColumns :text="c.mn" /></span>
          <span class="ent-card__zh">{{ t(c.zh) }}</span>
          <!-- 角标用图标不用文字：蒙文不管横排（被 21px 高切掉）还是竖排（太高）
               塞进这么小的角标都不成立，而中英蒙三种语言的三个字又各不一样 -->
          <span v-if="c.href" class="ent-card__tag" :title="t('在官网打开')" aria-hidden="true">↗</span>
          <span class="ent-card__play" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z" /></svg>
          </span>
        </button>
      </div>

      <!-- 内嵌播放器：只有点了能站内播的台才出现 -->
      <div v-if="tvOn" ref="playerEl" class="ent-player" :class="{ 'is-mini': isMini }"
        :data-likes="live?.likes ?? -1" :data-logged="live?.loggedIn ? '1' : '0'" :data-online="live?.online ?? -1">
        <!-- 标题条放在视频**上面**：16:9 的视频很高，底下的条在小屏上会掉出视野，
             「关闭」跟着一起看不见。放上面永远是第一眼能看到的 -->
        <div class="ent-player__bar">
          <span class="ent-player__mn"><MnColumns :text="tvOn.mn" /></span>
          <span class="ent-player__meta">
            <b>{{ t(tvOn.zh) }}</b>
            <i v-if="tvError" class="ent-player__err">{{ t(tvError) }}</i>
            <i v-else class="ent-player__liveinfo">
              <T flat>直播</T>
              · <T flat>本站在线</T> {{ live?.online ?? 0 }} · Lv.{{ live?.level ?? 1 }} ·
              {{ Math.floor(watchedSeconds / 60) }}<T flat>分</T>
            </i>
          </span>
          <button type="button" class="ent-btn" @click="closeTv"><T flat>关闭</T></button>
        </div>

        <!-- 控件条：原生 controls 之外的能力都放这儿，不藏进右键菜单 -->
        <div class="ent-controls">
          <button type="button" class="ent-ctl" @click="toggleVideoPause">
            {{ videoPaused ? t('继续') : t('暂停') }}
          </button>
          <button type="button" class="ent-ctl" @click="startTv"><T flat>刷新</T></button>
          <label class="ent-ctl ent-ctl--select">
            <T flat>画质</T>
            <select :value="quality" @change="onQualityChange">
              <option value="auto">{{ levels.length ? t('自动') : t('仅一档') }}</option>
              <option v-for="lv in levels" :key="lv.id" :value="lv.id">{{ lv.name }}</option>
            </select>
          </label>
          <button type="button" class="ent-ctl" @click="takeShot"><T flat>截图</T></button>
          <button type="button" class="ent-ctl" :class="{ 'is-on': recording }" @click="toggleRecord">
            {{ recording ? `${t('录制中')} ${recordSeconds}s` : t('录制') }}
          </button>
          <button type="button" class="ent-ctl" @click="toggleMini"><T flat>小窗</T></button>
          <button type="button" class="ent-ctl" @click="doCast"><T flat>投屏</T></button>
          <button type="button" class="ent-ctl" :class="{ 'is-on': live?.liked }" @click="toggleLike">
            ♥ {{ live?.likes ?? 0 }}
          </button>
          <button type="button" class="ent-ctl" :class="{ 'is-on': live?.favorite }" @click="toggleFavorite">
            {{ live?.favorite ? t('已收藏') : t('收藏') }}
          </button>
          <button type="button" class="ent-ctl" @click="addBookmark"><T flat>标记</T></button>
          <button type="button" class="ent-ctl" :class="{ 'is-on': dmVisible }" @click="dmVisible = !dmVisible">
            {{ dmVisible ? t('弹幕开') : t('弹幕关') }}
          </button>
          <button type="button" class="ent-ctl" @click="livePanelOpen = !livePanelOpen">
            {{ livePanelOpen ? t('收起互动') : t('互动') }}
          </button>
        </div>
        <p v-if="liveStatus" class="ent-status">{{ liveStatus }}</p>

        <div class="ent-player__frame">
          <video
            ref="videoEl"
            class="ent-player__video"
            playsinline
            controls
            crossorigin="anonymous"
            @play="videoPaused = false"
            @pause="videoPaused = true"
          ></video>
          <!-- 弹幕层：只显示观众自己的屏蔽规则过滤后的条目 -->
          <div v-if="dmVisible" class="dm-layer" aria-hidden="true">
            <span
              v-for="d in shownDanmaku"
              :key="d.id"
              class="dm"
              :style="{ animationDelay: `${(d.id % 7) * 0.55}s` }"
            >{{ d.name }} · {{ d.body }}</span>
          </div>
          <div v-if="tvLoading" class="ent-player__mask"><T flat>正在连…</T></div>
          <button v-else-if="tvNeedTap" type="button" class="ent-player__tap" @click="startTv">
            <span aria-hidden="true">▶</span> <T flat>点一下开始播放</T>
          </button>
          <p v-if="!live?.loggedIn" class="dm-login">
            <T flat>登录后可以发弹幕、点赞、收藏和同步观看历史</T>
            <button type="button" class="ent-btn" @click="goLogin"><T flat>登录</T></button>
          </p>
        </div>

        <!-- 互动抽屉：弹幕 / 评论 / 隐私与屏蔽 / 举报 -->
        <aside v-if="livePanelOpen" class="live-panel">
          <div class="live-panel__tabs">
            <button
              v-for="tab in liveTabs"
              :key="tab"
              type="button"
              :class="{ 'is-on': liveTab === tab }"
              @click="liveTab = tab"
            >
              {{ t({ danmaku: '弹幕', comments: '评论', settings: '隐私与屏蔽', report: '举报' }[tab]) }}
            </button>
          </div>

          <div v-if="liveTab === 'danmaku'" class="live-panel__body">
            <div class="live-row">
              <input v-model="dmText" class="live-input" maxlength="120" :placeholder="t('说点什么…')" @keyup.enter="sendDanmaku" />
              <button type="button" class="ent-btn" @click="sendDanmaku"><T flat>发送</T></button>
            </div>
            <label class="live-check"><input v-model="dmAnonymous" type="checkbox" /><T flat>匿名发送</T></label>
            <ul class="live-list">
              <li v-for="d in shownDanmaku.slice().reverse()" :key="d.id">
                <span class="live-list__who">Lv.{{ d.level }} {{ d.name }}</span>
                <span class="live-list__text">{{ d.body }}</span>
                <button type="button" class="live-report" :title="t('举报这条弹幕')" @click="reportTarget('danmaku', d.id)">⚑</button>
              </li>
              <li v-if="!shownDanmaku.length" class="live-empty"><T>还没有弹幕，来说第一句。</T></li>
            </ul>
          </div>

          <div v-else-if="liveTab === 'comments'" class="live-panel__body">
            <div class="live-row">
              <input v-model="commentText" class="live-input" maxlength="500" :placeholder="t('留个评论…')" @keyup.enter="sendComment" />
              <button type="button" class="ent-btn" @click="sendComment"><T flat>发送</T></button>
            </div>
            <ul class="live-list">
              <li v-for="c in live?.comments ?? []" :key="c.id">
                <span class="live-list__who">{{ c.name }} · {{ c.createdAt.slice(5, 16) }}</span>
                <span class="live-list__text">{{ c.body }}</span>
                <button v-if="c.mine" type="button" class="live-report" :title="t('删除')" @click="removeComment(c.id)">×</button>
                <button v-else type="button" class="live-report" :title="t('举报这条评论')" @click="reportTarget('comment', c.id)">⚑</button>
              </li>
              <li v-if="!live?.comments.length" class="live-empty"><T>还没有评论。</T></li>
            </ul>
          </div>

          <div v-else-if="liveTab === 'settings'" class="live-panel__body">
            <label class="live-check"><input v-model="hideOnline" type="checkbox" /><T flat>隐藏我的在线状态</T></label>
            <label class="live-check"><input v-model="hideLocation" type="checkbox" /><T flat>隐藏位置</T></label>
            <p class="live-note"><T>本站不采集位置信息；这个开关保证将来接入互动资料时也不展示地区。</T></p>
            <label class="live-check">
              <T flat>只看 Lv.</T>
              <input v-model.number="dmMinLevel" type="number" min="1" max="9" class="live-num" />
              <T flat>以上的弹幕</T>
            </label>
            <label class="live-check"><input v-model="dmHideAnonymous" type="checkbox" /><T flat>屏蔽匿名弹幕</T></label>
            <div class="live-row">
              <input v-model="keywordText" class="live-input" maxlength="20" :placeholder="t('屏蔽关键词')" @keyup.enter="addKeyword" />
              <button type="button" class="ent-btn" @click="addKeyword"><T flat>添加</T></button>
            </div>
            <div class="live-words">
              <button v-for="w in dmKeywords" :key="w" type="button" class="live-word" @click="dmKeywords = dmKeywords.filter((x) => x !== w)">
                {{ w }} ×
              </button>
            </div>
            <ul v-if="live?.marks.length" class="live-list">
              <li v-for="m in live.marks" :key="m.id">
                <span class="live-list__text">{{ m.label }} · {{ m.atSeconds }}s</span>
                <button type="button" class="live-report" @click="dropBookmark(m.id)">×</button>
              </li>
            </ul>
            <button type="button" class="ent-btn" @click="saveLivePrefs"><T flat>保存设置</T></button>
          </div>

          <div v-else class="live-panel__body">
            <p class="live-note"><T flat>举报会连同你的账号一起记录，站主在后台处理；请选择对应理由。</T></p>
            <label v-for="r in reportReasons" :key="r" class="live-check">
              <input v-model="reportReason" type="radio" :value="r" />
              {{ t({ vulgar: '低俗', fraud: '诈骗', flame: '引战' }[r]) }}
            </label>
            <textarea v-model="reportDetail" class="live-input" rows="3" maxlength="300" :placeholder="t('补充说明（选填）')"></textarea>
            <button type="button" class="ent-btn" :disabled="reportDone" @click="doReport">
              {{ reportDone ? t('已提交') : t('提交举报') }}
            </button>
          </div>
        </aside>
      </div>
    </section>

    <!-- ② 广播 -->
    <section class="ent__block">
      <header class="ent__head">
        <h3 class="ent__h"><T>广播电台</T></h3>
        <span class="ent__en">RADIO</span>
        <i class="ent__count">{{ radioCount }}</i>
      </header>

      <div class="ent__groups" role="group" :aria-label="t('广播分区')">
        <button
          v-for="g in RADIO_GROUPS"
          :key="g"
          type="button"
          class="ent__group"
          :class="{ 'is-on': radioGroup === g }"
          @click="radioGroup = g"
        >
          {{ t(g) }}
        </button>
      </div>

      <RadioLibrary
        :stations="radio"
        :current-key="radioOn?.id ?? ''"
        :start-open="String(route.query.radioLib ?? '') === '1'"
        @play="playRadio"
        @notice="radioNotice = $event"
      />

      <div class="ent__grid ent__grid--radio">
        <button
          v-for="s in visibleRadio"
          :key="s.id"
          type="button"
          class="ent-chip"
          :class="{ 'is-on': radioOn?.id === s.id }"
          :aria-pressed="radioOn?.id === s.id ? 'true' : 'false'"
          @click="playRadio(s)"
        >
          <span class="ent-chip__mn"><MnColumns :text="s.mn" /></span>
          <span class="ent-chip__zh">{{ t(s.zh) }}</span>
          <span v-if="radioOn?.id === s.id" class="ent-chip__wave" aria-hidden="true"><i></i><i></i><i></i></span>
        </button>
      </div>

      <p class="ent__hint">
        <T>中央台、新疆与博尔塔拉的蒙语广播只在云听 / 听FM 的 App 里，这里没有转播。</T>
      </p>
    </section>

    <!-- 广播播放条：贴在面板底部，滚到哪儿都够得着 -->
    <div v-if="radioOn" class="ent-bar">
      <button type="button" class="ent-bar__play" :aria-label="t(radioPaused ? '播放' : '暂停')" @click="togglePause">
        <svg v-if="radioPaused" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z" /></svg>
        <svg v-else viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h4v14H7zM13 5h4v14h-4z" /></svg>
      </button>
      <span class="ent-bar__mn"><MnColumns :text="radioOn.mn" /></span>
      <span class="ent-bar__meta">
        <b>{{ t(radioOn.zh) }}</b>
        <i v-if="radioError" class="ent-bar__err">{{ t(radioError) }}</i>
        <i v-else><T flat>正在播放</T></i>
      </span>
      <label class="ent-bar__vol">
        <span class="sr-only"><T>音量</T></span>
        <input v-model.number="volume" type="range" min="0" max="1" step="0.05" />
      </label>
      <button type="button" class="ent-btn" @click="stopRadio"><T flat>关闭</T></button>
    </div>

    <div v-if="radioOn" class="ent__notice">{{ radioNotice }}</div>

    <RadioTools
      :audio-el="audioEl"
      :current="radioOn"
      :settings="radioPrefs"
      :start-open="String(route.query.radioTools ?? '') === '1'"
      @notice="radioNotice = $event"
      @update:settings="radioPrefs = $event"
    />

    <audio ref="audioEl" class="ent__audio" @play="radioPaused = false" @pause="radioPaused = true"></audio>

    <p class="ent__foot">
      <T>频道与地址来自各台公开的直播入口，版权归原广播电视台；连不上时请直接去官网。</T>
    </p>

    <!-- 车机模式：覆盖全屏。它不持有播放器（只有一个 <audio>，在下面），
         所以进出这个模式不会中断正在放的台 -->
    <DriveMode
      v-if="drive"
      :stations="radio"
      :current="radioOn"
      :paused="radioPaused"
      :loading="radioLoading"
      :error="radioError"
      :volume="volume"
      @pick="playRadio"
      @toggle="toggleRadio"
      @prev="stepStation(-1)"
      @next="stepStation(1)"
      @vol="bumpVolume"
      @home="goHome"
      @close="closeDrive"
    />
  </div>
</template>

<style scoped>
.ent {
  display: flex;
  flex-direction: column;
  gap: 1.4rem;
  padding-bottom: 0.5rem;
}

.ent__lead {
  margin: 0;
  font-size: 0.82rem;
  letter-spacing: 0.04em;
  color: var(--read-fg-2, #42556a);
}

/* 说明 + 车机模式入口同一行：入口在右，不挡说明文字 */
.ent__intro {
  display: flex;
  align-items: center;
  gap: 0.8rem;
  flex-wrap: wrap;
}
.ent__drive {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.34rem 0.7rem;
  border: 1px solid var(--read-line, #e2e9f2);
  border-radius: 999px;
  background: rgb(var(--read-tint, 255 255 255) / var(--surface-card, 0.95));
  color: var(--read-fg-2, #42556a);
  font-size: 0.76rem;
  letter-spacing: 0.04em;
  cursor: pointer;
}
.ent__drive svg {
  width: 1.05rem;
  height: 1.05rem;
  flex: 0 0 auto;
}
.ent__drive:hover {
  border-color: var(--read-accent, #3b8a04);
  color: var(--read-accent, #3b8a04);
}

.ent__block {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.ent__head {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
}
.ent__h {
  margin: 0;
  font-size: 0.86rem;
  font-weight: 600;
  line-height: 1.45;
  color: var(--read-fg, #1d2b3a);
  /* 蒙文竖排时每个词是一列，默认会在窄容器里折成好几行；标题要一列挨一列 */
  white-space: nowrap;
}
.ent__en {
  font-size: 0.62rem;
  letter-spacing: 0.18em;
  color: var(--read-fg-3, #64768a);
}
.ent__count {
  font-style: normal;
  font-size: 0.68rem;
  padding: 0 0.36rem;
  border-radius: 999px;
  color: var(--read-fg-3, #64768a);
  background: rgb(var(--read-tint, 255 255 255) / 0.06);
  border: 1px solid var(--read-line, #e2e9f2);
}

/* ── 卡片网格 ───────────────────────────────────────── */
.ent__grid {
  display: grid;
  gap: 0.6rem;
}
.ent__grid--tv {
  grid-template-columns: repeat(auto-fill, minmax(8.2rem, 1fr));
}
.ent__grid--radio {
  /* 7.4rem 才放得下"通辽蒙语综合广播"这类七个字的中文名（两行） */
  grid-template-columns: repeat(auto-fill, minmax(7.4rem, 1fr));
}

.ent-card,
.ent-chip {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.35rem;
  padding: 0.6rem 0.7rem;
  border: 1px solid var(--read-line, #e2e9f2);
  border-radius: 12px;
  background: rgb(var(--read-tint, 255 255 255) / var(--surface-card, 0.95));
  color: var(--read-fg, #1d2b3a);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s, transform 0.15s, box-shadow 0.15s;
}
.ent-card {
  min-height: 8.4rem;
  justify-content: flex-end;
}
.ent-card:hover,
.ent-chip:hover {
  border-color: var(--read-accent, #3b8a04);
  transform: translateY(-1px);
  box-shadow: 0 6px 16px rgb(29 43 58 / 0.08);
}
.ent-card.is-on,
.ent-chip.is-on {
  border-color: var(--read-accent, #3b8a04);
  background: color-mix(in srgb, var(--read-accent, #3b8a04) 7%, rgb(var(--read-tint, 255 255 255)));
}

/* 蒙文台名：竖排、一词一列（MnColumns），高度按"最长那个词"封顶 */
.ent-card__mn,
.ent-chip__mn {
  display: block;
  max-height: 5.4rem;
  overflow: hidden;
  font-size: 1.12rem;
  line-height: 1.15;
  color: var(--read-fg, #1d2b3a);
}
.ent-chip__mn {
  max-height: 4.2rem;
  font-size: 1rem;
}

.ent-card__zh,
.ent-chip__zh {
  font-size: 0.74rem;
  line-height: 1.35;
  color: var(--read-fg-2, #42556a);
  max-width: 100%;
}
/* 电视卡的中文名短，一行就够；电台名长，允许折成两行，别用省略号吞掉一半 */
.ent-card__zh {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ent-chip__zh {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.ent-card__tag {
  position: absolute;
  top: 0.45rem;
  right: 0.45rem;
  width: 1.1rem;
  height: 1.1rem;
  display: grid;
  place-items: center;
  border-radius: 5px;
  font-size: 0.72rem;
  line-height: 1;
  color: var(--read-fg-3, #64768a);
  border: 1px solid var(--read-line, #e2e9f2);
  background: rgb(var(--read-tint, 255 255 255) / 0.9);
}

.ent-card__play {
  position: absolute;
  left: 0.6rem;
  top: 0.55rem;
  width: 1.15rem;
  height: 1.15rem;
  color: var(--read-accent, #3b8a04);
  opacity: 0.55;
}
.ent-card:hover .ent-card__play,
.ent-card.is-on .ent-card__play {
  opacity: 1;
}
.ent-card__play svg {
  width: 100%;
  height: 100%;
}

/* 正在播的小律动（纯 CSS，别为三个柱子引图表库） */
.ent-chip__wave {
  position: absolute;
  top: 0.55rem;
  right: 0.55rem;
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 0.7rem;
}
.ent-chip__wave i {
  display: block;
  width: 2px;
  height: 100%;
  background: var(--read-accent, #3b8a04);
  animation: ent-wave 0.9s ease-in-out infinite;
}
.ent-chip__wave i:nth-child(2) {
  animation-delay: 0.15s;
}
.ent-chip__wave i:nth-child(3) {
  animation-delay: 0.3s;
}
@keyframes ent-wave {
  0%,
  100% {
    transform: scaleY(0.35);
  }
  50% {
    transform: scaleY(1);
  }
}
@media (prefers-reduced-motion: reduce) {
  .ent-chip__wave i {
    animation: none;
    transform: scaleY(0.7);
  }
}

/* ── 电视播放器 ─────────────────────────────────────── */
.ent-player {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.ent-player__frame {
  position: relative;
  aspect-ratio: 16 / 9;
  width: 100%;
  max-width: 42rem;
  border-radius: 12px;
  overflow: hidden;
  background: #05121a;
  border: 1px solid var(--read-line, #e2e9f2);
}
.ent-player__video {
  display: block;
  width: 100%;
  height: 100%;
  background: #05121a;
}
.ent-player__mask,
.ent-player__tap {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  font-size: 0.82rem;
  color: #eaf7f2;
  background: rgb(5 18 26 / 0.55);
}
.ent-player__tap {
  border: 0;
  cursor: pointer;
  font-size: 0.9rem;
}
.ent-player__bar,
.ent-bar {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.5rem 0.7rem;
  border: 1px solid var(--read-line, #e2e9f2);
  border-radius: 10px;
  background: rgb(var(--read-tint, 255 255 255) / var(--surface-card, 0.95));
}
.ent-player__mn,
.ent-bar__mn {
  max-height: 2.6rem;
  overflow: hidden;
  font-size: 0.9rem;
  line-height: 1.1;
}
.ent-player__meta,
.ent-bar__meta {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
  flex: 1;
}
.ent-player__meta b,
.ent-bar__meta b {
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--read-fg, #1d2b3a);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ent-player__meta i,
.ent-bar__meta i {
  font-style: normal;
  font-size: 0.7rem;
  color: var(--read-fg-3, #64768a);
}
.ent-player__err,
.ent-bar__err {
  color: #b04a3a;
}

/* ── 分类分区 ───────────────────────────────────────── */
.ent__groups {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin-bottom: 0.7rem;
}
.ent__group {
  border: 1px solid var(--read-line, #e2e9f2);
  background: transparent;
  color: var(--read-fg-2, #42556a);
  border-radius: 999px;
  padding: 0.16rem 0.6rem;
  font-size: 0.7rem;
  cursor: pointer;
}
.ent__group.is-on {
  border-color: var(--read-accent, #3b8a04);
  color: var(--read-accent, #3b8a04);
  background: rgb(var(--read-tint, 255 255 255) / 0.6);
}

/* ── 控件条：横着排，窄屏换行，不让任何一个按钮掉出视野 ── */
.ent-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.ent-ctl {
  border: 1px solid var(--read-line, #e2e9f2);
  background: rgb(var(--read-tint, 255 255 255) / 0.7);
  color: var(--read-fg-2, #42556a);
  border-radius: 7px;
  padding: 0.22rem 0.5rem;
  font-size: 0.7rem;
  cursor: pointer;
  white-space: nowrap;
}
.ent-ctl:hover,
.ent-ctl.is-on {
  border-color: var(--read-accent, #3b8a04);
  color: var(--read-accent, #3b8a04);
}
.ent-ctl--select {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}
.ent-ctl select {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: inherit;
}
.ent-status {
  margin: 0;
  font-size: 0.7rem;
  color: var(--read-accent, #3b8a04);
}

/* ── 弹幕层：不挡原生控件，pointer-events 必须关 ─────── */
.dm-layer {
  position: absolute;
  inset: 0 0 2.6rem;
  overflow: hidden;
  pointer-events: none;
}
.dm {
  position: absolute;
  left: 100%;
  bottom: calc((var(--i, 0) * 1.4rem));
  white-space: nowrap;
  color: #fff;
  font-size: clamp(0.72rem, 1.6vw, 1rem);
  text-shadow: 0 1px 3px #000, 0 0 6px #000;
  animation: dm-fly 11s linear forwards;
}
.dm:nth-child(6n + 1) { bottom: 8%; animation-delay: 0s; }
.dm:nth-child(6n + 2) { bottom: 20%; animation-delay: 1.2s; }
.dm:nth-child(6n + 3) { bottom: 32%; animation-delay: 2.4s; }
.dm:nth-child(6n + 4) { bottom: 44%; animation-delay: 3.6s; }
.dm:nth-child(6n + 5) { bottom: 56%; animation-delay: 4.8s; }
.dm:nth-child(6n)     { bottom: 68%; animation-delay: 6s; }
@keyframes dm-fly {
  from { transform: translateX(0); }
  to   { transform: translateX(calc(-100vw - 100%)); }
}
.dm-login {
  position: absolute;
  left: 0.6rem;
  bottom: 3rem;
  margin: 0;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.3rem 0.5rem;
  border-radius: 8px;
  background: rgb(5 18 26 / 0.72);
  color: #eaf7f2;
  font-size: 0.7rem;
}

/* ── 互动抽屉 ───────────────────────────────────────── */
.live-panel {
  border: 1px solid var(--read-line, #e2e9f2);
  border-radius: 10px;
  background: rgb(var(--read-tint, 255 255 255) / 0.96);
  padding: 0.6rem;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.live-panel__tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}
.live-panel__tabs button {
  border: 0;
  background: transparent;
  color: var(--read-fg-2, #42556a);
  border-radius: 6px;
  padding: 0.24rem 0.55rem;
  font-size: 0.72rem;
  cursor: pointer;
}
.live-panel__tabs button.is-on {
  background: var(--read-accent, #3b8a04);
  color: #fff;
}
.live-panel__body {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}
.live-row {
  display: flex;
  gap: 0.35rem;
}
.live-input {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--read-line, #e2e9f2);
  border-radius: 7px;
  padding: 0.35rem 0.5rem;
  color: var(--read-fg, #1d2b3a);
  background: rgb(var(--read-tint, 255 255 255) / 0.9);
  font-size: 0.75rem;
}
.live-check {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.72rem;
  color: var(--read-fg-2, #42556a);
}
.live-num {
  width: 3rem;
  border: 1px solid var(--read-line, #e2e9f2);
  border-radius: 6px;
  background: transparent;
  color: inherit;
}
.live-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 12rem;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.live-list li {
  display: flex;
  align-items: baseline;
  gap: 0.4rem;
  font-size: 0.72rem;
}
.live-list__who {
  flex: 0 0 auto;
  color: var(--read-fg-3, #64768a);
}
.live-list__text {
  flex: 1;
  color: var(--read-fg, #1d2b3a);
  word-break: break-word;
}
.live-report {
  border: 0;
  background: transparent;
  color: var(--read-fg-3, #64768a);
  cursor: pointer;
  font-size: 0.8rem;
}
.live-empty,
.live-note {
  margin: 0;
  font-size: 0.7rem;
  color: var(--read-fg-3, #64768a);
}
.live-words {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}
.live-word {
  border: 1px solid var(--read-line, #e2e9f2);
  border-radius: 999px;
  background: transparent;
  color: var(--read-fg-2, #42556a);
  padding: 0.1rem 0.45rem;
  font-size: 0.68rem;
  cursor: pointer;
}

/* 站内小窗：原生画中画不可用时的退路 */
.ent-player.is-mini {
  position: fixed;
  right: 1rem;
  bottom: 1rem;
  width: min(28rem, 42vw);
  z-index: 30;
  padding: 0.5rem;
  border: 1px solid var(--read-line, #e2e9f2);
  border-radius: 12px;
  background: rgb(var(--read-tint, 255 255 255) / 0.97);
  box-shadow: 0 12px 40px rgb(0 0 0 / 0.28);
}
.ent-player.is-mini .ent-controls,
.ent-player.is-mini .live-panel {
  display: none;
}

@media (prefers-reduced-motion: reduce) {
  .dm { animation-duration: 24s; }
}

.ent-btn {
  border: 1px solid var(--read-line, #e2e9f2);
  background: transparent;
  color: var(--read-fg-2, #42556a);
  border-radius: 7px;
  padding: 0.2rem 0.55rem;
  font-size: 0.72rem;
  cursor: pointer;
}
.ent-btn:hover {
  border-color: var(--read-accent, #3b8a04);
  color: var(--read-accent, #3b8a04);
}

/* 广播播放条：贴在面板底部（面板自身可纵向滚动，sticky 才有效） */
.ent-bar {
  position: sticky;
  bottom: 0;
  z-index: 2;
  margin-top: 0.2rem;
  box-shadow: 0 8px 22px rgb(29 43 58 / 0.1);
}
.ent-bar__play {
  flex: 0 0 auto;
  width: 2rem;
  height: 2rem;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 50%;
  background: var(--read-accent, #3b8a04);
  color: #fff;
  cursor: pointer;
}
.ent-bar__play svg {
  width: 0.95rem;
  height: 0.95rem;
}
.ent-bar__vol input {
  width: 5rem;
  accent-color: var(--read-accent, #3b8a04);
}

.ent__audio {
  display: none;
}
.ent__notice {
  margin: 0.3rem 0;
  font-size: 0.7rem;
  color: var(--read-accent, #3b8a04);
}

.ent__hint,
.ent__foot {
  margin: 0;
  font-size: 0.72rem;
  line-height: 1.75;
  color: var(--read-fg-3, #64768a);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

@media (max-width: 40rem) {
  .ent-card {
    min-height: 7.2rem;
  }
  .ent-card__mn {
    max-height: 4.4rem;
    font-size: 0.92rem;
  }
  .ent-bar {
    flex-wrap: wrap;
  }
  .ent-bar__vol {
    display: none;
  }
}
</style>
