/**
 * 图片识字（P4.14）—— 完全内嵌的本地 OCR。
 *
 * 引擎就是项目自己的依赖：tesseract.js（WASM，纯 JS，跨平台），语言模型放在
 * backend/vendor/tessdata/ 里随仓库一起走。**服务器上不需要装 Tesseract，
 * 也不需要联网下载模型** —— 上传代码 + `npm install` 就能用。
 *
 * 为什么不做"整页图片直接出传统蒙文"：
 *   传统蒙古文是竖排、连写、字母按词首/词中/词尾变形。通用 OCR 在**版面分析**
 *   阶段就找不到文字行：它们按水平投影切行，竖排页面上每一行都有墨，投影是平的。
 *   所以前端先把页面切成竖列、转成横排再送进来（OcrPanel.vue），这一步不做，
 *   多强的模型也只会输出一堆横排乱码。
 *
 * 语言能力（tessdata_fast）：
 *   mon     西里尔蒙古文（蒙古国现用文字；**不是**传统竖排蒙文）
 *   chi_sim 简体中文
 *   eng     拉丁字母
 * 传统蒙古文目前没有可直接离线使用的 traineddata —— 面板里因此保留"切列 + 校对"
 * 这条主路径。站主若训练了自己的模型，可以设 MN_OCR_CMD 接进来，见下。
 *
 * 自定义引擎（可选）：设环境变量 MN_OCR_CMD 指向"收图片路径、往 stdout 打文本"
 * 的命令，例如 `MN_OCR_CMD=python D:/ocr/ocr.py`；图片路径会追加到命令末尾。
 *
 * 传统蒙古文（竖排）走 **Onon OCR**（ocr.onon.cn）：
 *   它的接口需要一个**用户 access_token**（匿名调用一律返回 40001），
 *   所以令牌由前端存 localStorage、每次请求带上来，后端只在这次调用里用，
 *   不落库、不写日志。没有令牌时面板提供"在网页识别 → 粘贴回来"的路径。
 */
import { createRequire } from 'node:module'
import { createHmac } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { badRequest, HttpError } from '../http.mjs'

const require = createRequire(import.meta.url)

/* tesseract.js 是可选依赖：这个后端原本零依赖，只拷源码不跑 npm install 时
   也不能让服务启动就崩。缺了它就把识别标成"不可用"，切列/校对照常工作。 */
let createWorker = null
try {
  ;({ createWorker } = require('tesseract.js'))
} catch {
  console.warn('[ocr] 未安装 tesseract.js，图片识别不可用（cd backend && npm install）')
}
const run = promisify(execFile)

/** 随仓库带的语言模型目录 */
const TESSDATA_DIR = fileURLToPath(new URL('../../vendor/tessdata/', import.meta.url))

/** 一次最多几张图 —— 前端按列切，一页通常 10–30 列 */
const MAX_IMAGES = 40
/** 单张图解码后的上限（前端已压到 1400px 长边，正常 200–500KB） */
const MAX_IMAGE_BYTES = 6 * 1024 * 1024

/* ── Onon OCR（传统蒙古文）──────────────────────────────────────
 * 端点与鉴权方式来自它自己的前端 bundle：POST 到 biz/api/ocr-service，
 * Authorization 是 HMAC-SHA256(appid+ts+"\n"+key, key) 的 base64。
 * key/appid 是公开发布在网页里的应用标识，不是用户凭据；
 * 真正决定"能不能用"的是用户自己的 access_token。
 */
const ONON_ENDPOINT = 'https://user.onon.cn/biz/api/ocr-service'
const ONON_APPID = 'onon'
const ONON_KEY = 'Zynxssj0t6s1zv'

/* ── 引擎能力 ───────────────────────────────────────────────────── */

/** 目录里有哪些 .traineddata（顺序稳定，便于前端展示） */
function availableLangs() {
  try {
    return readdirSync(TESSDATA_DIR)
      .filter((f) => f.endsWith('.traineddata'))
      .map((f) => f.replace(/\.traineddata$/, ''))
      .sort((a, b) => {
        const rank = { mon: 0, chi_sim: 1, eng: 2 }
        return (rank[a] ?? 9) - (rank[b] ?? 9) || a.localeCompare(b)
      })
  } catch {
    return []
  }
}

function customEngine() {
  const cmd = String(process.env.MN_OCR_CMD || '').trim()
  if (!cmd) return null
  return {
    id: 'custom',
    label: '自定义引擎',
    ready: true,
    languages: ['*'],
    version: cmd.split(/\s+/)[0],
    note: '由 MN_OCR_CMD 提供',
  }
}

/** GET /api/ocr/engines —— 前端据此决定"识别"按钮亮不亮 */
export async function engines() {
  const langs = availableLangs()
  const list = [
    {
      id: 'builtin',
      label: '内置引擎',
      ready: langs.length > 0 && !!createWorker,
      languages: langs,
      version: 'tesseract.js 7',
      note: !createWorker
        ? '未安装 tesseract.js（cd backend && npm install）'
        : langs.length
          ? '随项目自带，无需系统安装'
          : 'vendor/tessdata 里没有语言模型',
    },
  ]
  list.push({
    id: 'onon',
    label: 'Onon OCR',
    ready: true,
    languages: ['mn-Mong'],
    version: 'ocr.onon.cn',
    note: '传统蒙古文；需要 Onon 账号令牌',
  })
  const custom = customEngine()
  if (custom) list.unshift(custom)
  return { status: 200, body: { engines: list, ready: list.filter((e) => e.ready).map((e) => e.id) } }
}

/* ── Worker 复用 ─────────────────────────────────────────────────
 * tesseract.js 的 worker 启动要 1–2 秒、每换一次语言要重新加载模型，
 * 所以按语言缓存一个；识别是 CPU 密集的，并发没有意义，用一条串行队列。
 */
let workerPromise = null
let workerLang = ''
let queue = Promise.resolve()

function getWorker(lang) {
  if (workerPromise && workerLang === lang) return workerPromise
  const stale = workerPromise
  workerPromise = null
  workerLang = ''
  if (stale) stale.then((w) => w.terminate()).catch(() => {})

  workerLang = lang
  workerPromise = createWorker(lang, 1, {
    langPath: TESSDATA_DIR,
    // 模型已经在这个目录里：tesseract.js 会先当缓存读，不会去 CDN 下载
    cachePath: TESSDATA_DIR,
    gzip: false,
    logger: () => {},
    errorHandler: (err) => console.error('[ocr]', err),
  })
  return workerPromise
}

/** 串行执行，保证同一时刻只有一个 recognize 在跑 */
function serial(task) {
  const next = queue.then(task, task)
  queue = next.catch(() => {})
  return next
}

/* ── 识别 ───────────────────────────────────────────────────────── */

const EXT_BY_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
}

function decodeDataUrl(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('data:')) {
    throw badRequest('图片格式不对：需要 data URL', 'BAD_IMAGE')
  }
  const comma = raw.indexOf(',')
  const header = raw.slice(5, comma)
  const mime = header.split(';')[0] || 'image/png'
  const buf = Buffer.from(raw.slice(comma + 1), 'base64')
  if (buf.length === 0) throw badRequest('图片是空的', 'BAD_IMAGE')
  if (buf.length > MAX_IMAGE_BYTES) {
    throw badRequest('单张图片太大（上限 6MB），请先压小一点', 'IMAGE_TOO_LARGE')
  }
  return { buf, ext: EXT_BY_MIME[mime] ?? 'png' }
}

function pickLang(langs, asked) {
  if (asked && langs.includes(asked)) return asked
  for (const want of ['mon', 'chi_sim', 'eng']) if (langs.includes(want)) return want
  return langs[0] ?? 'eng'
}

async function recognizeBuffer(buf, lang) {
  const { data } = await serial(async () => {
    const worker = await getWorker(lang)
    return worker.recognize(buf)
  })
  return {
    text: String(data?.text ?? '').trim(),
    conf: typeof data?.confidence === 'number' ? data.confidence : null,
  }
}

/**
 * 传统蒙古文：整页交给 Onon，不做切列、不旋转。
 * 它自己的版面分析就是按竖排做的，切碎反而会破坏上下文。
 */
async function recognizeWithOnon(buf, token, ext) {
  const ts = Date.now()
  const sign = createHmac('sha256', ONON_KEY).update(`${ONON_APPID}${ts}\n${ONON_KEY}`).digest('base64')

  const form = new FormData()
  form.append('file', new Blob([buf], { type: ext === 'jpg' ? 'image/jpeg' : 'image/png' }), `page.${ext}`)
  form.append('routed', '0')
  form.append('spot', '0')
  form.append('access_token', token)

  const res = await fetch(ONON_ENDPOINT, {
    method: 'POST',
    headers: {
      token,
      Authorization: `timestamp=${ts},sign=${encodeURIComponent(sign)}`,
    },
    body: form,
    signal: AbortSignal.timeout(60_000),
  })
  const data = await res.json().catch(() => null)
  if (!data) throw new HttpError(502, 'ONON_BAD_RESPONSE', 'Onon 返回的不是 JSON')

  if (data.code === 40001 || data.code === 40002) {
    throw new HttpError(409, 'ONON_TOKEN_INVALID', 'Onon 令牌已过期，请重新复制')
  }
  if (!data.success) {
    throw new HttpError(502, 'ONON_FAILED', `Onon 识别失败：${data.message ?? data.code ?? '未知错误'}`)
  }
  const text = String(data.result?.text ?? '').trim()
  return { text, conf: null, detImg: data.result?.detImg ?? null }
}

async function recognizeWithCustom(cmd, file) {
  const quoted = `"${file.replace(/"/g, '\\"')}"`
  const { stdout } = await run(`${cmd} ${quoted}`, {
    timeout: 60_000,
    shell: true,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  })
  return {
    text: String(stdout || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .join('\n'),
    conf: null,
  }
}

/**
 * POST /api/ocr
 *   body: { images: string[], lang?: string }
 *   →    { engine, lang, items: [{ text, conf }], ms }
 *
 * items 的下标和 images 一一对应 —— 前端靠这个把结果放回对应的列。
 */
export async function recognize({ body, user }) {
  if (!user) throw new HttpError(401, 'UNAUTHORIZED', '请先登录')

  const raw = Array.isArray(body?.images) ? body.images : body?.image ? [body.image] : null
  if (!raw || raw.length === 0) throw badRequest('没有收到图片', 'NO_IMAGE')
  if (raw.length > MAX_IMAGES) {
    throw badRequest(`一次最多 ${MAX_IMAGES} 张，请分批识别`, 'TOO_MANY_IMAGES')
  }

  /* 传统蒙古文：整页送 Onon（它按竖排做版面，切开反而更差） */
  if (body?.engine === 'onon') {
    const token = typeof body?.token === 'string' ? body.token.trim() : ''
    if (!token) {
      throw new HttpError(409, 'ONON_TOKEN_REQUIRED', '还没有填 Onon 令牌：先登录 ocr.onon.cn 复制一个')
    }
    const startedOnon = Date.now()
    const first = decodeDataUrl(raw[0])
    const hit = await recognizeWithOnon(first.buf, token, first.ext)
    return {
      status: 200,
      body: { engine: 'onon', lang: 'mn-Mong', ms: Date.now() - startedOnon, items: [hit] },
    }
  }

  const langs = availableLangs()
  const custom = customEngine()
  if (!custom && (!createWorker || langs.length === 0)) {
    throw new HttpError(
      409,
      'NO_OCR_ENGINE',
      !createWorker
        ? '识别依赖没装：在 backend 目录跑 npm install'
        : '没有可用的识别引擎：backend/vendor/tessdata 里缺少语言模型'
    )
  }

  const started = Date.now()
  const lang = custom ? 'custom' : pickLang(langs, typeof body?.lang === 'string' ? body.lang : '')
  const decoded = raw.map(decodeDataUrl)

  try {
    let items
    if (custom) {
      // 自定义引擎只吃文件路径，落到临时目录
      const dir = await mkdtemp(join(tmpdir(), 'mn-ocr-'))
      try {
        items = []
        for (let i = 0; i < decoded.length; i++) {
          const file = join(dir, `${String(i).padStart(3, '0')}.${decoded[i].ext}`)
          await writeFile(file, decoded[i].buf)
          items.push(await recognizeWithCustom(process.env.MN_OCR_CMD.trim(), file))
        }
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    } else {
      items = []
      for (const img of decoded) items.push(await recognizeBuffer(img.buf, lang))
    }

    return {
      status: 200,
      body: { engine: custom ? 'custom' : 'builtin', lang, ms: Date.now() - started, items },
    }
  } catch (err) {
    if (err instanceof HttpError) throw err
    throw new HttpError(500, 'OCR_FAILED', `识别失败：${err?.message ?? err}`)
  }
}

/** 启动时打印一行，方便部署后确认模型在不在 */
export function ocrSummary() {
  const langs = availableLangs()
  return {
    dir: TESSDATA_DIR,
    exists: existsSync(TESSDATA_DIR),
    langs,
  }
}
