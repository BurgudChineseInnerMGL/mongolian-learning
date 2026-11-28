<script setup lang="ts">
/**
 * 识图 —— 把一张书页/截图变成可编辑的蒙文条目。
 *
 * 为什么不是「传图 → 直接出蒙文」：
 *   传统蒙古文竖排、连写、字母按词首/词中/词尾变形。通用 OCR（Tesseract、
 *   Windows 自带）按**水平投影**找文字行 —— 竖排页面上每一行都有墨，投影是
 *   平的，切不出行，所以整页丢进去只会得到一行乱码或什么都没有。
 *   这里把版面分析自己做掉：先按竖列切（投影 + Otsu），每列单独转成横排再
 *   交给引擎，识别率才有意义；没有引擎时，切好的列本身就是校对的工作台。
 *
 * 图片全程在浏览器里处理（canvas），只有切好的小列在识别时发给本机后端。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ApiError } from '@/api/client'
import { ocrEngines, ocrRecognize, type OcrEngine } from '@/api/ocr'
import { importEntries, listBooks } from '@/api/wordbooks'
import MnText from '@/components/MnText.vue'
import T from '@/components/T.vue'
import { useI18nStore } from '@/stores/i18n'
import type { Wordbook } from '@/types'

const emit = defineEmits<{ toast: [kind: 'ok' | 'err', text: string] }>()
const { t } = useI18nStore()

/** 原图上限：再大也是浏览器里压，超过这个没必要 */
const MAX_BYTES = 12 * 1024 * 1024
/** 工作画布长边 —— 1600 足够切列与识别，也不至于让 getImageData 卡住 */
const WORK_MAX = 1600

interface Rect {
  sx: number
  sy: number
  sw: number
  sh: number
}

interface Col extends Rect {
  id: number
  thumb: string
  crop: string
  text: string
  conf: number | null
}

const imgEl = ref<HTMLImageElement | null>(null)
const viewUrl = ref('')
const viewW = ref(0)
const viewH = ref(0)
const rotation = ref(0)
const axis = ref<'v' | 'h'>('v')
const columns = ref<Col[]>([])
const activeId = ref<number | null>(null)
const dragging = ref(false)
const recognizing = ref(false)
const saving = ref(false)
const engines = ref<OcrEngine[]>([])
const books = ref<Wordbook[]>([])
const targetBook = ref<number | null>(null)
/** 识别语言：内置模型里 mon 是西里尔蒙古文，不是传统竖排蒙文 */
const ocrLang = ref<'mon' | 'chi_sim' | 'eng' | 'mn-Mong'>('mon')
const doneCount = ref(0)

/* Onon（传统蒙古文）：令牌只存在本机浏览器，随请求带上去，后端不落库 */
const ONON_TOKEN_KEY = 'mw.onon.token'
const ononToken = ref('')
const ononOpen = ref(false)
const pasteText = ref('')
/** 点过「登录并取令牌」后，弹出窗口还开着 —— 这时才显示书签按钮 */
const ononWait = ref(false)
let ononWin: Window | null = null

const fileInput = ref<HTMLInputElement | null>(null)
const zoneEl = ref<HTMLElement | null>(null)

/** 工作画布 + 灰度缓存：切列要读两次（竖/横各一次投影），灰度只算一遍 */
let workCanvas: HTMLCanvasElement | null = null
let grayCache: { gray: Uint8ClampedArray; w: number; h: number; thr: number } | null = null

const readyEngine = computed(() => engines.value.find((e) => e.ready) ?? null)
const activeText = computed(
  () => columns.value.find((c) => c.id === activeId.value)?.text.trim() ?? ''
)
const canSave = computed(
  () => !!targetBook.value && columns.value.some((c) => c.text.trim().length > 0)
)

/* ── 读图 ────────────────────────────────────────────────────────── */

function pickFile() {
  fileInput.value?.click()
}

function onFileInput(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // 允许再次选同一张
  if (file) void loadFile(file)
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result ?? ''))
    fr.onerror = () => reject(fr.error ?? new Error('read failed'))
    fr.readAsDataURL(file)
  })
}

async function loadFile(file: File) {
  if (!file.type.startsWith('image/')) {
    emit('toast', 'err', t('请选择图片文件'))
    return
  }
  if (file.size > MAX_BYTES) {
    emit('toast', 'err', t('图片太大（上限 12MB）'))
    return
  }
  try {
    const url = await readAsDataUrl(file)
    const img = new Image()
    img.src = url
    await img.decode()
    imgEl.value = img
    rotation.value = 0
    rebuild()
    segment()
  } catch (err) {
    fail(err, t('这张图读不出来，换一张试试'))
  }
}

function fail(err: unknown, fallback: string) {
  const msg =
    err instanceof ApiError
      ? err.message
      : err instanceof Error && err.message
        ? err.message
        : ''
  emit('toast', 'err', msg || fallback)
}

/* ── 画布：旋转 + 缩放 ──────────────────────────────────────────── */

function buildWorkCanvas(img: HTMLImageElement, deg: number): HTMLCanvasElement {
  const swap = deg % 180 !== 0
  const nw = swap ? img.naturalHeight : img.naturalWidth
  const nh = swap ? img.naturalWidth : img.naturalHeight
  const scale = Math.min(1, WORK_MAX / Math.max(nw, nh))
  const w = Math.max(1, Math.round(nw * scale))
  const h = Math.max(1, Math.round(nh * scale))

  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')
  if (!ctx) return c
  ctx.imageSmoothingQuality = 'high'
  ctx.save()
  ctx.translate(w / 2, h / 2)
  ctx.rotate((deg * Math.PI) / 180)
  // 旋转后坐标系的宽高是反的：绘制尺寸要按"未旋转"的成品尺寸给
  const dw = swap ? h : w
  const dh = swap ? w : h
  ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh)
  ctx.restore()
  return c
}

function rebuild() {
  const img = imgEl.value
  if (!img) return
  workCanvas = buildWorkCanvas(img, rotation.value)
  grayCache = null
  viewW.value = workCanvas.width
  viewH.value = workCanvas.height
  viewUrl.value = workCanvas.toDataURL('image/jpeg', 0.86)
  columns.value = []
  activeId.value = null
}

function rotate() {
  rotation.value = (rotation.value + 90) % 360
  rebuild()
  segment()
}

/* ── 版面分析：Otsu + 投影切列 ──────────────────────────────────── */

/**
 * 灰度 + 大津阈值。
 * 手机照片常有阴影，Otsu 是全局阈值里最稳的一个；局部自适应反而会把
 * 纸纹当墨迹。真要更稳，可以在前端再加一次轻度模糊，这里先不加 ——
 * 切列只关心"哪里有墨"，不需要逐像素精确。
 */
function grayOf() {
  if (grayCache) return grayCache
  const c = workCanvas
  if (!c) return null
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  const { width: w, height: h } = c
  const data = ctx.getImageData(0, 0, w, h).data
  const gray = new Uint8ClampedArray(w * h)
  const hist = new Uint32Array(256)
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i] ?? 0
    const g0 = data[i + 1] ?? 0
    const b0 = data[i + 2] ?? 0
    const g = (r * 0.299 + g0 * 0.587 + b0 * 0.114) | 0
    gray[p] = g
    hist[g] = (hist[g] ?? 0) + 1
  }
  grayCache = { gray, w, h, thr: otsu(hist, w * h) }
  return grayCache
}

function otsu(hist: Uint32Array, total: number) {
  let sum = 0
  for (let i = 0; i < 256; i++) sum += i * (hist[i] ?? 0)
  let sumB = 0
  let wB = 0
  let best = -1
  let thr = 128
  for (let i = 0; i < 256; i++) {
    const hh = hist[i] ?? 0
    wB += hh
    if (wB === 0) continue
    const wF = total - wB
    if (wF === 0) break
    sumB += i * hh
    const mB = sumB / wB
    const mF = (sum - sumB) / wF
    const between = wB * wF * (mB - mF) * (mB - mF)
    if (between > best) {
      best = between
      thr = i
    }
  }
  return thr
}

/** 单轴投影：vertical=true 数每一列的墨，否则数每一行的墨 */
function profileOf(vertical: boolean): Float32Array | null {
  const g = grayOf()
  if (!g) return null
  const { gray, w, h, thr } = g
  if (vertical) {
    const prof = new Float32Array(w)
    for (let y = 0; y < h; y++) {
      const row = y * w
      for (let x = 0; x < w; x++) {
        if ((gray[row + x] ?? 255) < thr) prof[x] = (prof[x] ?? 0) + 1
      }
    }
    return prof
  }
  const prof = new Float32Array(h)
  for (let y = 0; y < h; y++) {
    const row = y * w
    let c = 0
    for (let x = 0; x < w; x++) if ((gray[row + x] ?? 255) < thr) c += 1
    prof[y] = c
  }
  return prof
}

/** 一维平滑 + 找"有墨的连续段" */
function runsOf(prof: Float32Array, gapFrac: number) {
  const n = prof.length
  const sm = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const a = prof[Math.max(0, i - 1)] ?? 0
    const b = prof[i] ?? 0
    const c = prof[Math.min(n - 1, i + 1)] ?? 0
    sm[i] = (a + b + c) / 3
  }
  let peak = 0
  for (let i = 0; i < n; i++) if ((sm[i] ?? 0) > peak) peak = sm[i] ?? 0
  if (peak <= 0) return []
  const gapTh = Math.max(1, peak * 0.02)

  const raw: { a: number; b: number }[] = []
  let start = -1
  for (let i = 0; i < n; i++) {
    const ink = (sm[i] ?? 0) > gapTh
    if (ink && start < 0) start = i
    else if (!ink && start >= 0) {
      raw.push({ a: start, b: i - 1 })
      start = -1
    }
  }
  if (start >= 0) raw.push({ a: start, b: n - 1 })

  // 列内笔画之间的空隙不是列间距：小于这个宽度的缝直接合并
  const minGap = Math.max(2, n * gapFrac)
  const merged: { a: number; b: number }[] = []
  for (const r of raw) {
    const last = merged[merged.length - 1]
    if (last && r.a - last.b - 1 < minGap) last.b = r.b
    else merged.push({ ...r })
  }
  const minWidth = Math.max(2, n * 0.004)
  return merged.filter((r) => r.b - r.a + 1 >= minWidth)
}

/** 这个方向上"像不像一排细长的文字行"：越多越细，分越高 */
function analyze(vertical: boolean) {
  const prof = profileOf(vertical)
  if (!prof) return { score: 0, runs: [] as { a: number; b: number }[] }
  const extent = vertical ? (grayCache?.w ?? 1) : (grayCache?.h ?? 1)
  const runs = runsOf(prof, vertical ? 0.006 : 0.004)
  if (runs.length < 2) return { score: 0, runs }
  const widths = runs.map((r) => r.b - r.a + 1).sort((a, b) => a - b)
  const med = widths[Math.floor(widths.length / 2)] ?? extent
  const thin = Math.min(1, med / extent) // 行越细越像文字行
  return { score: (1 - thin) * Math.min(runs.length, 14), runs }
}

function rectOf(r: { a: number; b: number }): Rect {
  const c = workCanvas!
  const pad = Math.max(2, Math.round((r.b - r.a + 1) * 0.1))
  if (axis.value === 'v') {
    const x0 = Math.max(0, r.a - pad)
    const x1 = Math.min(c.width - 1, r.b + pad)
    return { sx: x0, sy: 0, sw: x1 - x0 + 1, sh: c.height }
  }
  const y0 = Math.max(0, r.a - pad)
  const y1 = Math.min(c.height - 1, r.b + pad)
  return { sx: 0, sy: y0, sw: c.width, sh: y1 - y0 + 1 }
}

function segment() {
  if (!workCanvas) return
  const v = analyze(true)
  const h = analyze(false)
  // 只有第一次切（或换图后）才自动判方向；用户手动切过就听用户的
  if (!columns.value.length) axis.value = v.score >= h.score ? 'v' : 'h'
  const runs = axis.value === 'v' ? v.runs : h.runs
  if (!runs.length) {
    columns.value = []
    activeId.value = null
    emit('toast', 'err', t('没有切出列 —— 换个「竖排 / 横排」，或者换一张更清楚的图'))
    return
  }
  columns.value = runs.map((r, i) => {
    const rect = rectOf(r)
    return {
      id: i + 1,
      ...rect,
      thumb: cropThumb(rect),
      crop: cropForOcr(rect),
      text: '',
      conf: null,
    }
  })
  activeId.value = columns.value[0]?.id ?? null
}

function setAxis(next: 'v' | 'h') {
  if (axis.value === next) return
  axis.value = next
  segment()
}

/* ── 裁剪：缩略图 / 送给引擎的横排小图 ─────────────────────────── */

function cropCanvas(rect: Rect, deg: number, maxSide: number): HTMLCanvasElement {
  const swap = deg % 180 !== 0
  const ow = swap ? rect.sh : rect.sw
  const oh = swap ? rect.sw : rect.sh
  const scale = Math.min(1, maxSide / Math.max(ow, oh))
  const w = Math.max(1, Math.round(ow * scale))
  const h = Math.max(1, Math.round(oh * scale))

  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')
  if (!ctx || !workCanvas) return c
  ctx.imageSmoothingQuality = 'high'
  ctx.translate(w / 2, h / 2)
  ctx.rotate((deg * Math.PI) / 180)
  const dw = swap ? h : w
  const dh = swap ? w : h
  ctx.drawImage(workCanvas, rect.sx, rect.sy, rect.sw, rect.sh, -dw / 2, -dh / 2, dw, dh)
  return c
}

/**
 * 行缩略图：**取一段**而不是整行缩到 110px。
 * 整行缩放的短边只有 5px（1440×70 的行 → 110×5），在列表里就是一根线，
 * 什么也看不出来。这里保留短边、把长边截到 220px，缩略图才有"一段文字"的形状。
 */
function cropThumb(rect: Rect) {
  const part =
    axis.value === 'v'
      ? { ...rect, sh: Math.min(rect.sh, Math.max(220, rect.sw * 3)) }
      : { ...rect, sw: Math.min(rect.sw, Math.max(260, rect.sh * 5)) }
  return cropCanvas(part, 0, 480).toDataURL('image/jpeg', 0.8)
}

/**
 * 引擎吃横排：竖列顺时针转 90°（top→left），文字方向变成从左到右。
 * 这一步是"整页 OCR 不可行"的补偿：把版面问题在送进模型之前解决掉。
 */
function cropForOcr(rect: Rect) {
  const deg = axis.value === 'v' ? -90 : 0
  return cropCanvas(rect, deg, 1400).toDataURL('image/jpeg', 0.92)
}

/* ── 识别 ───────────────────────────────────────────────────────── */

async function recognizeAll() {
  if (ocrLang.value === 'mn-Mong') return recognizeOnon()
  if (!readyEngine.value || !columns.value.length) return
  recognizing.value = true
  doneCount.value = 0
  try {
    // 分批发，避免一次几十张把后端堵住；返回顺序和入参一致
    const CHUNK = 6
    for (let i = 0; i < columns.value.length; i += CHUNK) {
      const part = columns.value.slice(i, i + CHUNK)
      const res = await ocrRecognize(part.map((c) => c.crop), ocrLang.value)
      part.forEach((col, k) => {
        const hit = res.items[k]
        if (!hit) return
        col.text = hit.text
        col.conf = hit.conf
      })
      doneCount.value = Math.min(columns.value.length, i + part.length)
    }
    const filled = columns.value.filter((c) => c.text.trim()).length
    emit('toast', 'ok', t('识别完成：{n} 列有结果，其余留空待校对', { n: filled }))
  } catch (err) {
    fail(err, t('识别失败'))
  } finally {
    recognizing.value = false
  }
}

/** 把一整段识别结果按行铺成列；原来的缩略图能对上的就保留 */
function applyText(text: string) {
  const lines = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (!lines.length) {
    emit('toast', 'err', t('没有识别出文字'))
    return
  }
  const old = columns.value
  columns.value = lines.map((line, i) => ({
    id: i + 1,
    sx: old[i]?.sx ?? 0,
    sy: old[i]?.sy ?? 0,
    sw: old[i]?.sw ?? 0,
    sh: old[i]?.sh ?? 0,
    thumb: old[i]?.thumb ?? '',
    crop: old[i]?.crop ?? '',
    text: line,
    conf: null,
  }))
  activeId.value = 1
}

async function recognizeOnon() {
  if (!viewUrl.value) return
  if (!ononToken.value.trim()) {
    ononOpen.value = true
    emit('toast', 'err', t('先填 Onon 令牌'))
    return
  }
  recognizing.value = true
  try {
    // 传统蒙古文整页送过去：它按竖排做版面，切开反而更差
    const res = await ocrRecognize([viewUrl.value], 'mn-Mong', {
      engine: 'onon',
      token: ononToken.value.trim(),
    })
    applyText(res.items.map((i) => i.text).join('\n'))
    emit('toast', 'ok', t('识别完成'))
  } catch (err) {
    if (err instanceof ApiError && err.code === 'ONON_TOKEN_INVALID') {
      ononToken.value = ''
      try {
        localStorage.removeItem(ONON_TOKEN_KEY)
      } catch {
        // 隐私模式忽略
      }
      ononOpen.value = true
    }
    fail(err, t('识别失败'))
  } finally {
    recognizing.value = false
  }
}

/** 选传统蒙古文但还没有令牌 → 直接把连接区展开，否则用户不知道下一步做什么 */
watch(ocrLang, (next) => {
  if (next === 'mn-Mong' && !ononToken.value.trim()) ononOpen.value = true
})

/** 选传统蒙古文但还没有令牌 → 直接把连接区展开，否则用户不知道下一步做什么 */
watch(ocrLang, (next) => {
  if (next === 'mn-Mong' && !ononToken.value.trim()) ononOpen.value = true
})

function saveOnonToken() {
  const value = ononToken.value.trim()
  try {
    if (value) localStorage.setItem(ONON_TOKEN_KEY, value)
    else localStorage.removeItem(ONON_TOKEN_KEY)
  } catch {
    // 隐私模式：只在本次会话里有效
  }
  emit('toast', 'ok', t('令牌已保存'))
}

function openOnon() {
  window.open('https://ocr.onon.cn/', '_blank', 'noopener,noreferrer')
}

/**
 * 打开 Onon 登录页，并准备好"取令牌"书签。
 *
 * 为什么不能全自动：令牌存在 ocr.onon.cn 的 localStorage 里，跨域读不到；
 * 对方也没有回调到第三方的 OAuth（redirect_uri 固定是它自己的域名）。
 * 所以走书签：脚本在**对方页面**上执行（同源，读得到 localStorage），
 * 再用 postMessage 把令牌送回这个窗口。
 */
function startOnonLogin() {
  // 不能带 noopener，否则窗口拿不到 opener，postMessage 就回不来了
  ononWin = window.open('https://ocr.onon.cn/', 'onon-login', 'width=1120,height=820')
  ononWait.value = true
  ononOpen.value = true
  if (!ononWin) emit('toast', 'err', t('弹窗被拦截了，请允许本站弹窗'))
}

/** 拖到书签栏，在 Onon 页面点它：读 localStorage → postMessage 回来 */
const bookmarklet = computed(() => {
  const code =
    "(function(){var t=localStorage.getItem('user_accessToken');" +
    "if(!t){alert('请先在 Onon 登录');return;}" +
    "if(window.opener){window.opener.postMessage({type:'mw:onon-token',token:t},'*');" +
    "alert('令牌已发送，回到面板即可');}" +
    "else{prompt('复制这个令牌，粘回面板',t);}})()"
  return 'javascript:' + code
})

function hintDrag() {
  emit('toast', 'err', t('把这个按钮拖到书签栏，再到 Onon 页面上点它'))
}

/** 只收 Onon 那个窗口发来的、格式对的令牌 */
function onOnonMessage(e: MessageEvent) {
  if (e.origin !== 'https://ocr.onon.cn') return
  if (ononWin && e.source !== ononWin) return
  const data = e.data as { type?: string; token?: unknown } | null
  if (!data || data.type !== 'mw:onon-token') return
  if (typeof data.token !== 'string') return
  const token = data.token.trim()
  if (token.length < 8 || token.length > 8192) return
  ononToken.value = token
  saveOnonToken()
  ononWait.value = false
  emit('toast', 'ok', t('已从 Onon 取到令牌'))
}

function fillFromPaste() {
  const text = pasteText.value
  if (!text.trim()) return
  const before = columns.value.length
  applyText(text)
  if (columns.value.length !== before) pasteText.value = ''
  emit('toast', 'ok', t('从网页粘贴了 {n} 行', { n: columns.value.length }))
}

function confTone(conf: number) {
  if (conf >= 80) return 'is-good'
  if (conf >= 55) return 'is-mid'
  return 'is-bad'
}

/* ── 复制 / 存入词库 ────────────────────────────────────────────── */

async function copyOne(col: Col) {
  const text = col.text.trim()
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    emit('toast', 'ok', t('已复制'))
  } catch {
    emit('toast', 'err', t('复制失败，请手动选中'))
  }
}

function clearAll() {
  columns.value.forEach((c) => {
    c.text = ''
    c.conf = null
  })
}

async function saveAll() {
  if (!targetBook.value) return
  const rows = columns.value
    .filter((c) => c.text.trim())
    .map((c) => ({ text: c.text.trim() }))
  if (!rows.length) return
  saving.value = true
  try {
    const res = await importEntries(targetBook.value, rows, true)
    emit(
      'toast',
      'ok',
      t('存入 {n} 条，跳过重复 {m} 条', { n: res.added, m: res.duplicates })
    )
  } catch (err) {
    fail(err, t('存入词库失败'))
  } finally {
    saving.value = false
  }
}

/* ── 拖拽 / 粘贴 ────────────────────────────────────────────────── */

/** 只在真正离开面板时收掉高亮，不然移过子元素会闪 */
function onDragLeave(e: DragEvent) {
  const root = zoneEl.value
  const to = e.relatedTarget as Node | null
  if (root && to && root.contains(to)) return
  dragging.value = false
}

function onDrop(e: DragEvent) {
  dragging.value = false
  const file = e.dataTransfer?.files?.[0]
  if (file) void loadFile(file)
}

/** 面板不可见时不要抢粘贴事件（所有面板是同时挂载的） */
function visible() {
  const el = zoneEl.value
  return !!el && el.offsetParent !== null
}

function onPaste(e: ClipboardEvent) {
  if (!visible()) return
  const items = Array.from(e.clipboardData?.items ?? [])
  const hit = items.find((i) => i.type.startsWith('image/'))
  if (!hit) return
  const file = hit.getAsFile()
  if (!file) return
  e.preventDefault()
  void loadFile(file)
}

onMounted(async () => {
  window.addEventListener('paste', onPaste)
  try {
    ononToken.value = localStorage.getItem(ONON_TOKEN_KEY) ?? ''
  } catch {
    // 隐私模式
  }
  window.addEventListener('message', onOnonMessage)
  try {
    const res = await ocrEngines()
    engines.value = res.engines
  } catch {
    // 引擎探测失败不影响校对流程，静默即可
  }
  try {
    const res = await listBooks()
    books.value = res.items
    targetBook.value = res.items[0]?.id ?? null
  } catch {
    // 没登录 / 没词本时，保存区自己会禁用
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('paste', onPaste)
  window.removeEventListener('message', onOnonMessage)
})
</script>

<template>
  <div
    ref="zoneEl"
    class="ocr"
    @dragover.prevent="dragging = true"
    @dragleave="onDragLeave"
    @drop.prevent="onDrop"
  >
    <input ref="fileInput" type="file" accept="image/*" hidden @change="onFileInput" />

    <!-- 引擎状态 + 操作 -->
    <div class="ocr__bar">
      <div class="ocr__engines">
        <span class="ocr__engines-label"><T>识别引擎</T></span>
        <span v-if="!engines.length" class="ocr__chip is-off"><T>检测中…</T></span>
        <span
          v-for="e in engines"
          :key="e.id"
          class="ocr__chip"
          :class="e.ready ? 'is-on' : 'is-off'"
          :title="e.note"
        >
          {{ e.label }}<template v-if="e.ready && e.languages.length"> · {{ e.languages.slice(0, 3).join(' / ') }}</template>
        </span>
      </div>

      <div class="ocr__actions">
        <button v-if="!viewUrl" type="button" class="ocr-btn ocr-btn--primary" @click="pickFile">
          <T>选择图片</T>
        </button>
        <template v-else>
          <button type="button" class="ocr-btn" @click="pickFile"><T>换一张</T></button>
          <button type="button" class="ocr-btn" @click="rotate"><T>旋转 90°</T></button>
          <button type="button" class="ocr-btn" :class="{ 'is-on': axis === 'v' }" @click="setAxis('v')">
            <T>竖排</T>
          </button>
          <button type="button" class="ocr-btn" :class="{ 'is-on': axis === 'h' }" @click="setAxis('h')">
            <T>横排</T>
          </button>
          <button type="button" class="ocr-btn" @click="segment"><T>重新切列</T></button>
          <select v-if="readyEngine" v-model="ocrLang" class="ocr-select ocr-select--lang" :disabled="recognizing">
            <option value="mn-Mong">{{ t('传统蒙古文（Onon）') }}</option>
            <option value="mon">{{ t('蒙古文（西里尔）') }}</option>
            <option value="chi_sim">{{ t('中文') }}</option>
            <option value="eng">English</option>
          </select>
          <button
            v-if="readyEngine"
            type="button"
            class="ocr-btn ocr-btn--primary"
            :disabled="recognizing || (!columns.length && ocrLang !== 'mn-Mong')"
            @click="recognizeAll"
          >
            <T :k="recognizing ? '识别中…' : '识别'" />
          </button>
          <span v-if="recognizing" class="ocr__progress">
            <T :v="{ n: doneCount, m: columns.length }">已识别 {n} / {m} 列</T>
          </span>
        </template>
      </div>
    </div>

    <p v-if="engines.length && !readyEngine" class="ocr__hint">
      <T>没有可用的识别引擎 —— backend/vendor/tessdata 里缺少语言模型。</T>
    </p>
    <!-- 说明默认收起：蒙文下这段会竖排成 200px 高的"墙"，把图和列顶到屏幕外 -->
    <details v-else-if="readyEngine" class="ocr__about">
      <summary class="ocr__about-sum"><T>识别能力与限制</T></summary>
      <p class="ocr__hint ocr__hint--info">
        <T>内置引擎认西里尔蒙古文、中文和拉丁字母。传统蒙古文是竖排连写，目前没有能离线用的模型 —— 那种页面请用「切列 + 校对」，图片不出这台电脑。</T>
      </p>
    </details>

    <!-- 空状态 -->
    <div
      v-if="!viewUrl"
      class="ocr__drop ocr-drop"
      :class="{ 'is-over': dragging }"
      @click="pickFile"
    >
      <div class="ocr__drop-icon">⌗</div>
      <p class="ocr__drop-title"><T>把书页、截图或照片拖到这里</T></p>
      <p class="ocr__drop-sub"><T>也可以点一下选择文件，或者直接 Ctrl+V 粘贴</T></p>
      <p class="ocr__drop-note"><T>图片只在这台电脑上处理，不会上传到任何外部服务</T></p>
    </div>

    <!-- 传统蒙古文走 Onon：整页上传，图片会离开本机 -->
    <template v-if="ocrLang === 'mn-Mong'">
      <p class="ocr__hint ocr__hint--warn">
        <T>传统蒙古文会把整页图片发给 ocr.onon.cn（第三方服务）。其余语言仍在本机识别，图片不出这台电脑。</T>
      </p>

      <details class="ocr__onon" :open="ononOpen" @toggle="ononOpen = ($event.target as HTMLDetailsElement).open">
        <summary class="ocr__about-sum"><T>连接 Onon OCR</T></summary>
        <div class="ocr__onon-body">
          <p class="ocr__onon-note">
            <T>令牌就是登录后的 user_accessToken。最省事的是点下面的「登录并取令牌」；也可以自己从浏览器开发者工具的 Local Storage 里复制。令牌只存在这台电脑的浏览器里，随请求带上去，不写进数据库。</T>
          </p>
          <div class="ocr__onon-row">
            <input
              v-model="ononToken"
              class="ocr-field"
              type="password"
              autocomplete="off"
              :placeholder="t('粘贴 access_token')"
            />
            <button type="button" class="ocr-btn" @click="saveOnonToken"><T>保存令牌</T></button>
            <button type="button" class="ocr-btn" @click="openOnon"><T>打开 ocr.onon.cn</T></button>
          </div>
          <div class="ocr__onon-row">
            <button type="button" class="ocr-btn" @click="startOnonLogin"><T>登录并取令牌</T></button>
            <a
              v-if="ononWait"
              class="ocr__bookmarklet"
              :href="bookmarklet"
              draggable="true"
              @click.prevent="hintDrag"
            >
              <T>取 Onon 令牌</T>
            </a>
            <span v-if="ononWait" class="ocr__onon-note"><T>拖到书签栏</T></span>
          </div>
          <p v-if="ononWait" class="ocr__onon-note">
            <T>在弹出的窗口里登录 Onon，然后点一下书签栏里的「取 Onon 令牌」—— 令牌会自动填回来，不用复制粘贴。</T>
          </p>

          <p class="ocr__onon-note">
            <T>没有令牌也能用：在网页里识别完，把文字粘到下面，按行填入。</T>
          </p>
          <div class="ocr__onon-row">
            <textarea
              v-model="pasteText"
              class="ocr-field ocr__paste"
              :placeholder="t('或者：在网页里识别后，把文字粘到这里')"
            ></textarea>
            <button type="button" class="ocr-btn" @click="fillFromPaste"><T>按行填入</T></button>
          </div>
        </div>
      </details>
    </template>

    <!-- 图 + 列 -->
    <div v-if="viewUrl" class="ocr__grid">
      <div class="ocr__pane ocr__pane--img">
        <img :src="viewUrl" class="ocr__img" alt="" />
        <p class="ocr__meta">
          {{ viewW }} × {{ viewH }}
          <span class="ocr__dot">·</span>
          <T :v="{ n: columns.length }">共 {n} 列</T>
        </p>
      </div>

      <div class="ocr__pane ocr__pane--cols">
        <p v-if="!columns.length" class="ocr__empty">
          <T>没有切出列 —— 换个「竖排 / 横排」，或者换一张更清楚的图</T>
        </p>
        <ol v-else class="ocr__list">
          <li
            v-for="c in columns"
            :key="c.id"
            class="ocr-row"
            :class="{ 'is-active': activeId === c.id }"
            @click="activeId = c.id"
          >
            <span class="ocr-row__no">{{ c.id }}</span>
            <img v-if="c.thumb" :src="c.thumb" class="ocr-row__thumb" alt="" />
            <input
              v-model="c.text"
              class="ocr-row__input"
              :placeholder="t('在这里校对这一列')"
              @focus="activeId = c.id"
            />
            <span v-if="c.conf != null" class="ocr-row__conf" :class="confTone(c.conf)">
              {{ Math.round(c.conf) }}%
            </span>
            <button type="button" class="ocr-row__copy" :disabled="!c.text.trim()" @click.stop="copyOne(c)">
              <T>复制</T>
            </button>
          </li>
        </ol>
      </div>
    </div>

    <!-- 预览 + 入库 -->
    <footer v-if="viewUrl" class="ocr__foot">
      <div class="ocr__preview">
        <span class="ocr__preview-label"><T>竖排预览</T></span>
        <div class="ocr__preview-box">
          <MnText v-if="activeText" :text="activeText" />
          <span v-else class="ocr__preview-empty"><T>选中一列，这里显示竖排效果</T></span>
        </div>
      </div>

      <div class="ocr__save">
        <select v-model="targetBook" class="ocr-select">
          <option :value="null" disabled>{{ t('选择词本') }}</option>
          <option v-for="b in books" :key="b.id" :value="b.id">{{ b.name }}</option>
        </select>
        <button type="button" class="ocr-btn ocr-btn--primary" :disabled="saving || !canSave" @click="saveAll">
          <T>存进词库</T>
        </button>
        <button type="button" class="ocr-btn" @click="clearAll"><T>清空</T></button>
      </div>
    </footer>
  </div>
</template>

<style scoped>
/* 配色全部走 --read-* 变量：这套面板要跟着皮肤走（简约 / Aero / Win11 / 98 / XP），
   写死深色会在浅色皮肤上变成"浅绿字压浅绿底"，按钮文字直接看不见。 */
.ocr {
  --ocr-fg: var(--read-fg, inherit);
  --ocr-fg-2: var(--read-fg-2, inherit);
  --ocr-fg-3: var(--read-fg-3, inherit);
  --ocr-line: var(--read-line, rgb(150 170 182 / 0.35));
  --ocr-accent: var(--read-accent, #3b8a04);
  --ocr-panel: rgb(var(--read-tint, 255 255 255) / 0.55);
  --ocr-panel-2: rgb(var(--read-tint, 255 255 255) / 0.32);

  display: flex;
  flex-direction: column;
  gap: 0.85rem;
  color: var(--ocr-fg);
}

/* ── 顶栏 ─────────────────────────────────────────────────────── */
.ocr__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem 1rem;
}

.ocr__engines {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
  min-width: 0;
}

.ocr__engines-label {
  font-size: 0.72rem;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--ocr-fg-3);
}

.ocr__chip {
  padding: 0.12rem 0.5rem;
  border-radius: 999px;
  font-size: 0.72rem;
  border: 1px solid var(--ocr-line);
  white-space: nowrap;
  color: var(--ocr-fg-2);
}
.ocr__chip.is-on {
  color: var(--ocr-accent);
  border-color: var(--ocr-accent);
}
.ocr__chip.is-off {
  opacity: 0.72;
}

.ocr__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}

.ocr-btn {
  padding: 0.34rem 0.72rem;
  font-size: 0.78rem;
  color: inherit;
  background: transparent;
  border: 1px solid var(--ocr-line);
  border-radius: 4px;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.ocr-btn:hover:not(:disabled) {
  border-color: var(--ocr-accent);
  color: var(--ocr-accent);
}
.ocr-btn.is-on {
  background: var(--ocr-accent);
  border-color: var(--ocr-accent);
  color: #fff;
}
.ocr-btn--primary {
  background: var(--ocr-accent);
  border-color: var(--ocr-accent);
  color: #fff;
}
.ocr-btn--primary:hover:not(:disabled) {
  color: #fff;
  filter: brightness(1.08);
}
.ocr-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ocr__hint {
  margin: 0;
  padding: 0.5rem 0.7rem;
  font-size: 0.74rem;
  line-height: 1.6;
  color: var(--ocr-fg-2);
  background: var(--ocr-panel-2);
  border-left: 2px solid var(--ocr-line);
}

.ocr__hint--warn {
  color: #b8791a;
  border-left-color: #d99a2b;
  background: rgb(217 154 43 / 0.08);
}

.ocr__onon-body {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin-top: 0.45rem;
  padding: 0.6rem 0.7rem;
  background: var(--ocr-panel-2);
  border: 1px solid var(--ocr-line);
  border-radius: 5px;
}

.ocr__onon-note {
  margin: 0;
  font-size: 0.72rem;
  line-height: 1.65;
  color: var(--ocr-fg-2);
}

.ocr__onon-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 0.4rem;
}

.ocr__bookmarklet {
  display: inline-flex;
  align-items: center;
  padding: 0.34rem 0.72rem;
  font-size: 0.78rem;
  color: #fff;
  text-decoration: none;
  background: var(--ocr-accent);
  border: 1px dashed #fff;
  border-radius: 4px;
  cursor: grab;
}

.ocr__paste {
  flex: 1 1 18rem;
  min-height: 4.2rem;
  resize: vertical;
  font-family: inherit;
}

.ocr__about {
  margin: 0;
}

.ocr__about-sum {
  font-size: 0.72rem;
  color: var(--ocr-fg-3);
  cursor: pointer;
  list-style: none;
}
.ocr__about-sum::-webkit-details-marker {
  display: none;
}
.ocr__about-sum::before {
  content: 'ⓘ';
  margin-right: 0.3rem;
  color: var(--ocr-accent);
}
.ocr__about[open] .ocr__hint {
  margin-top: 0.4rem;
}

.ocr__hint--info {
  /* 说明"引擎能认什么、传统蒙文为什么不行"——用点缀色，但保持低饱和 */
  border-left-color: var(--ocr-accent);
}

.ocr__progress {
  align-self: center;
  font-size: 0.72rem;
  color: var(--ocr-fg-3);
  font-variant-numeric: tabular-nums;
}

.ocr-select {
  max-width: 13rem;
  padding: 0.34rem 0.5rem;
  font-size: 0.78rem;
  color: inherit;
  background: transparent;
  border: 1px solid var(--ocr-line);
  border-radius: 4px;
}
.ocr-select--lang {
  max-width: 9.5rem;
}

/* ── 空状态拖放区 ─────────────────────────────────────────────── */
.ocr__drop {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  min-height: 18rem;
  padding: 2rem 1.5rem;
  text-align: center;
  border: 1px dashed var(--ocr-line);
  border-radius: 6px;
  background: var(--ocr-panel-2);
  cursor: pointer;
  transition: background 0.18s, border-color 0.18s;
}
.ocr__drop:hover,
.ocr__drop.is-over {
  border-color: var(--ocr-accent);
}
.ocr__drop-icon {
  font-size: 2.6rem;
  line-height: 1;
  color: var(--ocr-accent);
  opacity: 0.6;
}
.ocr__drop-title {
  margin: 0;
  font-size: 0.95rem;
}
.ocr__drop-sub {
  margin: 0;
  font-size: 0.8rem;
  color: var(--ocr-fg-2);
}
.ocr__drop-note {
  margin: 0.5rem 0 0;
  font-size: 0.7rem;
  color: var(--ocr-fg-3);
}

/* ── 图 + 列 ──────────────────────────────────────────────────── */
.ocr__grid {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
  gap: 0.85rem;
  align-items: start;
}

.ocr__pane {
  min-width: 0;
}

.ocr__pane--img {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.5rem;
  background: var(--ocr-panel-2);
  border: 1px solid var(--ocr-line);
  border-radius: 5px;
}

.ocr__img {
  display: block;
  width: 100%;
  max-height: 46vh;
  object-fit: contain;
  background: rgb(var(--read-tint, 255 255 255) / 0.85);
  border-radius: 3px;
}

.ocr__meta {
  margin: 0;
  font-size: 0.7rem;
  color: var(--ocr-fg-3);
}
.ocr__dot {
  margin: 0 0.3rem;
  opacity: 0.6;
}

.ocr__empty {
  margin: 0;
  padding: 1.5rem 0.8rem;
  font-size: 0.8rem;
  line-height: 1.7;
  color: var(--ocr-fg-2);
  text-align: center;
  border: 1px dashed var(--ocr-line);
  border-radius: 5px;
}

.ocr__list {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  max-height: 46vh;
  margin: 0;
  padding: 0 0.15rem 0 0;
  overflow-y: auto;
  list-style: none;
}

.ocr-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.3rem 0.45rem;
  background: var(--ocr-panel);
  border: 1px solid var(--ocr-line);
  border-left: 2px solid transparent;
  border-radius: 4px;
  cursor: pointer;
}
.ocr-row.is-active {
  border-left-color: var(--ocr-accent);
  box-shadow: inset 0 0 0 1px var(--ocr-accent);
}

.ocr-row__no {
  flex: 0 0 1.6rem;
  font-size: 0.68rem;
  color: var(--ocr-fg-3);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.ocr-row__thumb {
  flex: 0 0 auto;
  max-width: 4rem;
  max-height: 3.6rem;
  object-fit: contain;
  background: #fff;
  border: 1px solid var(--ocr-line);
  border-radius: 2px;
}

.ocr-row__input,
.ocr-field {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0.28rem 0.4rem;
  font-size: 0.82rem;
  color: inherit;
  background: transparent;
  border: 1px solid var(--ocr-line);
  border-radius: 3px;
}
.ocr-row__input:focus,
.ocr-field:focus {
  outline: none;
  border-color: var(--ocr-accent);
}

.ocr-row__conf {
  flex: 0 0 auto;
  font-size: 0.66rem;
  font-variant-numeric: tabular-nums;
  color: var(--ocr-fg-3);
}
.ocr-row__conf.is-good {
  color: var(--ocr-accent);
}
.ocr-row__conf.is-mid {
  color: #b8791a;
}
.ocr-row__conf.is-bad {
  color: #c2453a;
}

.ocr-row__copy {
  flex: 0 0 auto;
  padding: 0.2rem 0.45rem;
  font-size: 0.68rem;
  color: inherit;
  background: transparent;
  border: 1px solid var(--ocr-line);
  border-radius: 3px;
  cursor: pointer;
}
.ocr-row__copy:hover:not(:disabled) {
  border-color: var(--ocr-accent);
  color: var(--ocr-accent);
}
.ocr-row__copy:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

/* ── 预览 + 入库 ──────────────────────────────────────────────── */
.ocr__foot {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  justify-content: space-between;
  gap: 0.7rem;
  padding-top: 0.7rem;
  border-top: 1px solid var(--ocr-line);
}

.ocr__preview {
  display: flex;
  align-items: flex-start;
  gap: 0.55rem;
  min-width: 0;
}

.ocr__preview-label {
  flex: 0 0 auto;
  padding-top: 0.15rem;
  font-size: 0.68rem;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ocr-fg-3);
}

.ocr__preview-box {
  display: flex;
  align-items: flex-start;
  min-width: 8rem;
  min-height: 5.4rem;
  max-height: 8rem;
  padding: 0.45rem 0.6rem;
  overflow: auto;
  font-size: 1.15rem;
  line-height: 1.2;
  background: var(--ocr-panel-2);
  border: 1px solid var(--ocr-line);
  border-radius: 4px;
}

.ocr__preview-empty {
  font-size: 0.74rem;
  color: var(--ocr-fg-3);
}

.ocr__save {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}

/* ── 窄屏：图与列上下排 ───────────────────────────────────────── */
@media (max-width: 900px) {
  .ocr__grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .ocr__img,
  .ocr__list {
    max-height: 38vh;
  }
  .ocr__foot {
    flex-direction: column;
  }
}
</style>
