/**
 * 高级笔记本（P4.20）
 *
 *   GET    /api/notebooks                      我的笔记本
 *   POST   /api/notebooks                      新建 { title, kind }
 *   GET    /api/notebooks/:id                  详情：页 + 附件 + 是否已解锁
 *   PATCH  /api/notebooks/:id                  标题 / 描述 / 颜色 / 可见性
 *   DELETE /api/notebooks/:id                  删本（连同附件目录）
 *   POST   /api/notebooks/:id/pages            加一页
 *   PATCH  /api/notebooks/:id/pages/:pageId    保存一页（标题 + blocks 全量）
 *   DELETE /api/notebooks/:id/pages/:pageId    删一页
 *   POST   /api/notebooks/:id/assets           上传图片 / 录音（base64）
 *   GET    /api/notebook-assets/:assetId       取附件原始字节
 *   DELETE /api/notebooks/:id/assets/:assetId  删附件
 *
 *   POST   /api/notebooks/:id/lock             设密码加密（VIP）
 *   POST   /api/notebooks/:id/unlock           解锁 → 60 分钟令牌（VIP）
 *   POST   /api/notebooks/:id/lock/remove      去掉加密（要密码）
 *
 *   POST   /api/notebooks/:id/share            拿分享码（VIP）
 *   POST   /api/notebooks/:id/share/reset      换一个分享码
 *   POST   /api/notebooks/:id/publish          可见性：private / unlisted / public（VIP）
 *   GET    /api/notebooks/:id/export?format=   md | html | docx | json | zip | print
 *   POST   /api/notebooks/import               从 JSON 备份导入
 *
 *   GET    /api/public/notebooks               公开笔记本列表（免登录，只给摘要）
 *   GET    /api/public/notebooks/:code         凭分享码读（免登录；加密的需解锁）
 *   POST   /api/public/notebooks/:code/unlock  公开页解锁
 *
 * 内容模型：一本 = 若干页；一页 = 一串 block（见 sanitizeBlock 的白名单）。
 * 为什么按块存而不是存一段 HTML：手写、录音、图片各有各的编辑器与导出规则，
 * 存 HTML 的话导出时还得反解析，反而更脆。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { db, isVip, nowIso, parseBlocks, toNotebook, toNotebookAsset, toNotebookPage } from '../db.mjs'
import { badRequest, HttpError } from '../http.mjs'
import { FREE_LIMITS, requireVip } from './vip.mjs'
import {
  decryptJson,
  dropNotebookUnlocks,
  encryptJson,
  issueUnlock,
  makeLock,
  openLock,
  readUnlock,
} from '../lib/notebookCrypto.mjs'
import { buildExport } from '../lib/notebookExport.mjs'

/**
 * 附件落盘目录：一本一个子目录（后台强制删除也用它，别在别处再拼一遍）。
 * NB_DIR 可覆盖 —— 自测脚本都用临时库，目录要是也跟着固定，
 * 就会把测试图片写进真实 data/notebooks 并留下一堆孤儿目录。
 */
export const NB_DIR = process.env.NB_DIR
  ? resolve(process.env.NB_DIR)
  : fileURLToPath(new URL('../../data/notebooks/', import.meta.url))

/** 上传上限：图片 4MB、录音 12MB（base64 前）；请求体上限在路由表里放大到 20MB */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const MAX_AUDIO_BYTES = 12 * 1024 * 1024
const MIME_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-m4a': 'm4a',
}

/** 每本的硬上限（VIP 也不放开到无限：一个用户塞 5000 张图会把磁盘吃光） */
const MAX_PAGES = 200
const MAX_BLOCKS_VIP = 400
const MAX_ASSETS = 300
const MAX_TEXT = 20000

const asText = (v) => (typeof v === 'string' ? v : '')
const clip = (v, n) => asText(v).trim().slice(0, n)

/**
 * 封面色：调色板 key（sage / sky / clay …）。
 * 这里必须卡"非空"—— 旧写法用 `{0,20}` 会把空串也判成合法，
 * 于是 `body.color` 没传时 String(undefined) 被写进库，前端拿到字符串 "undefined" 变色。
 */
function pickColor(v) {
  const s = String(v ?? '').trim()
  return /^[a-z0-9-]{1,20}$/i.test(s) ? s : 'sage'
}

/* ── 笔记本读取与鉴权 ───────────────────────────────────────── */

function ownNotebook(userId, id) {
  const row = db.prepare('SELECT * FROM notebooks WHERE id = ? AND user_id = ?').get(Number(id), userId)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '笔记本不存在')
  return row
}

function ownPage(notebookId, pageId) {
  const row = db
    .prepare('SELECT * FROM notebook_pages WHERE id = ? AND notebook_id = ?')
    .get(Number(pageId), Number(notebookId))
  if (!row) throw new HttpError(404, 'NOT_FOUND', '这一页不存在')
  return row
}

function pageRows(notebookId) {
  return db
    .prepare('SELECT * FROM notebook_pages WHERE notebook_id = ? ORDER BY sort_order, id')
    .all(Number(notebookId))
}

function assetRows(notebookId) {
  return db
    .prepare('SELECT * FROM notebook_assets WHERE notebook_id = ? ORDER BY id')
    .all(Number(notebookId))
}

function countsOf(notebookId) {
  const one = (sql) => db.prepare(sql).get(Number(notebookId))
  return {
    page_count: one('SELECT COUNT(*) AS n FROM notebook_pages WHERE notebook_id = ?')?.n ?? 0,
    asset_count: one('SELECT COUNT(*) AS n FROM notebook_assets WHERE notebook_id = ?')?.n ?? 0,
    audio_seconds:
      one("SELECT COALESCE(SUM(duration), 0) AS n FROM notebook_assets WHERE notebook_id = ? AND kind = 'audio'")?.n ?? 0,
  }
}

/** 解锁令牌从哪来：请求头 x-nb-token（前端 fetch 时带上） */
const tokenOf = (req) => String(req?.headers?.['x-nb-token'] ?? '')

/* ── 块的白名单与清洗 ───────────────────────────────────────── */

const BLOCK_TYPES = new Set(['text', 'heading', 'quote', 'divider', 'image', 'audio', 'hand'])
/** 非会员能用的块类型：纯文本 + 分隔线 */
const FREE_TYPES = new Set(['text', 'heading', 'quote', 'divider'])

const num = (v, def = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : def
}

/** 手写笔迹：点坐标压缩到 1 位小数，去掉 NaN，限制总量 */
function sanitizeStrokes(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  let total = 0
  for (const s of raw.slice(0, 400)) {
    const pts = Array.isArray(s?.pts) ? s.pts : []
    const clean = []
    for (const p of pts.slice(0, 3000)) {
      if (!Array.isArray(p) || p.length < 2) continue
      const x = num(p[0], NaN)
      const y = num(p[1], NaN)
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      clean.push([Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(num(p[2], 1) * 100) / 100])
      total += 1
      if (total > 40000) break
    }
    if (!clean.length) continue
    out.push({
      c: /^#[0-9a-f]{3,8}$/i.test(String(s.c ?? '')) ? s.c : '#22303c',
      w: Math.min(40, Math.max(0.5, num(s.w, 3))),
      pts: clean,
    })
    if (total > 40000) break
  }
  return out
}

/**
 * 单个 block：**白名单式**重建（不是删字段，是只挑认识的字段拷出来）。
 * 这样前端传什么脏东西进来都不会落库，导出时也不用再防一遍。
 */
function sanitizeBlock(raw, { vip }) {
  if (!raw || typeof raw !== 'object') return null
  const type = String(raw.type ?? '')
  if (!BLOCK_TYPES.has(type)) return null
  if (!vip && !FREE_TYPES.has(type)) return null

  const id = clip(raw.id, 40) || randomBytes(6).toString('hex')
  if (type === 'divider') return { id, type }
  if (type === 'text' || type === 'quote' || type === 'heading') {
    const text = asText(raw.text).slice(0, MAX_TEXT)
    if (!text.trim()) return null
    if (type === 'heading') return { id, type, text, level: Math.min(3, Math.max(1, num(raw.level, 2))) }
    // dir 是块级默认方向；行内 @//shu/# 优先（见 lib/dirMarkup.mjs）
    const dir = raw.dir === 'v' ? 'v' : 'h'
    return { id, type, text, dir }
  }
  if (type === 'image') {
    const assetId = Math.trunc(num(raw.assetId, 0))
    if (assetId <= 0) return null
    return {
      id,
      type,
      assetId,
      caption: clip(raw.caption, 300),
      w: Math.min(100, Math.max(15, num(raw.w, 100))),
    }
  }
  if (type === 'audio') {
    const assetId = Math.trunc(num(raw.assetId, 0))
    if (assetId <= 0) return null
    return { id, type, assetId, title: clip(raw.title, 120) }
  }
  // hand
  const strokes = sanitizeStrokes(raw.strokes)
  if (!strokes.length) return null
  return {
    id,
    type,
    w: Math.min(4000, Math.max(200, num(raw.w, 1000))),
    h: Math.min(4000, Math.max(120, num(raw.h, 620))),
    bg: raw.bg === 'grid' || raw.bg === 'line' ? raw.bg : 'plain',
    strokes,
  }
}

function sanitizeBlocks(raw, opts) {
  if (!Array.isArray(raw)) return []
  const cap = opts.vip ? MAX_BLOCKS_VIP : FREE_LIMITS.blocksPerPage
  const out = []
  for (const item of raw.slice(0, cap)) {
    const block = sanitizeBlock(item, opts)
    if (block) out.push(block)
  }
  return out
}

/* ── 页面的读/写（加密在这里统一处理） ───────────────────────── */

/**
 * 读一页：locked 且没解锁时只回元信息。
 * 明文时 blocks 直接解析；密文时用 key 解出 {title, blocks}。
 */
function readPage(row, { locked, key }) {
  if (!locked) {
    return { ...toNotebookPage({ ...row, encrypted: false }), encrypted: false }
  }
  if (!key) {
    return {
      id: row.id,
      notebookId: row.notebook_id,
      title: '',
      blocks: [],
      sortOrder: row.sort_order ?? 0,
      encrypted: true,
      updatedAt: row.updated_at,
    }
  }
  const payload = decryptJson(key, safeJson(row.blocks))
  return {
    id: row.id,
    notebookId: row.notebook_id,
    title: payload?.title ?? '',
    blocks: Array.isArray(payload?.blocks) ? payload.blocks : [],
    sortOrder: row.sort_order ?? 0,
    encrypted: true,
    updatedAt: row.updated_at,
  }
}

function safeJson(raw) {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/* ── 列表 / 详情 ─────────────────────────────────────────────── */

/** GET /api/notebooks */
export function list({ user }) {
  const rows = db
    .prepare(
      `SELECT n.*,
              (SELECT COUNT(*) FROM notebook_pages p WHERE p.notebook_id = n.id) AS page_count,
              (SELECT COUNT(*) FROM notebook_assets a WHERE a.notebook_id = n.id) AS asset_count,
              (SELECT COALESCE(SUM(a.duration), 0) FROM notebook_assets a
                WHERE a.notebook_id = n.id AND a.kind = 'audio') AS audio_seconds
         FROM notebooks n WHERE n.user_id = ? ORDER BY n.updated_at DESC`
    )
    .all(user.id)
  return {
    status: 200,
    body: {
      items: rows.map(toNotebook),
      vip: isVip(user),
      limits: { freeNotebooks: FREE_LIMITS.notebooks, freePages: FREE_LIMITS.pages },
    },
  }
}

/** POST /api/notebooks { title, kind, color } */
export function create({ user, body }) {
  const vip = isVip(user)
  const count = db.prepare('SELECT COUNT(*) AS n FROM notebooks WHERE user_id = ?').get(user.id)?.n ?? 0
  if (!vip && count >= FREE_LIMITS.notebooks) {
    throw new HttpError(403, 'VIP_REQUIRED', `免费账号最多 ${FREE_LIMITS.notebooks} 本笔记本，升级后不限`)
  }

  const title = clip(body.title, 120) || '未命名笔记'
  const kind = body.kind === 'audio' ? 'audio' : 'note'
  if (kind === 'audio' && !vip) throw new HttpError(403, 'VIP_REQUIRED', '录音本是会员功能')
  const color = pickColor(body.color)
  const ts = nowIso()

  db.exec('BEGIN')
  let id
  try {
    const info = db
      .prepare(
        `INSERT INTO notebooks (user_id, title, description, kind, color, created_at, updated_at)
         VALUES (?, ?, '', ?, ?, ?, ?)`
      )
      .run(user.id, title, kind, color, ts, ts)
    id = Number(info.lastInsertRowid)
    // 新建就给一页：空本打开是一片空白，人会以为坏了
    db.prepare(
      `INSERT INTO notebook_pages (notebook_id, title, blocks, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?)`
    ).run(id, '第 1 页', JSON.stringify([]), ts, ts)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  const row = db.prepare('SELECT * FROM notebooks WHERE id = ?').get(id)
  return { status: 200, body: { notebook: toNotebook({ ...row, ...countsOf(id) }) } }
}

/** GET /api/notebooks/:id */
export function detail({ user, params, req }) {
  const nb = ownNotebook(user.id, params.id)
  const locked = nb.locked === 1
  const key = locked ? readUnlock(tokenOf(req), nb.id, user.id) : null
  const pages = pageRows(nb.id).map((row) => readPage(row, { locked, key }))
  return {
    status: 200,
    body: {
      notebook: toNotebook({ ...nb, ...countsOf(nb.id) }),
      pages,
      assets: assetRows(nb.id).map(toNotebookAsset),
      unlocked: Boolean(key),
      vip: isVip(user),
    },
  }
}

/** PATCH /api/notebooks/:id */
export function update({ user, params, body }) {
  const nb = ownNotebook(user.id, params.id)
  const sets = []
  const args = []
  if (body.title !== undefined) {
    const title = clip(body.title, 120)
    if (!title) throw badRequest('标题不能为空')
    sets.push('title = ?')
    args.push(title)
  }
  if (body.description !== undefined) {
    sets.push('description = ?')
    args.push(clip(body.description, 2000))
  }
  if (body.color !== undefined) {
    sets.push('color = ?')
    args.push(pickColor(body.color))
  }
  if (body.kind !== undefined && body.kind !== nb.kind) {
    if (body.kind === 'audio') requireVip(user, '录音本')
    sets.push('kind = ?')
    args.push(body.kind === 'audio' ? 'audio' : 'note')
  }
  if (sets.length === 0) return { status: 200, body: { notebook: toNotebook({ ...nb, ...countsOf(nb.id) }) } }
  sets.push('updated_at = ?')
  args.push(nowIso(), nb.id)
  db.prepare(`UPDATE notebooks SET ${sets.join(', ')} WHERE id = ?`).run(...args)
  const row = db.prepare('SELECT * FROM notebooks WHERE id = ?').get(nb.id)
  return { status: 200, body: { notebook: toNotebook({ ...row, ...countsOf(nb.id) }) } }
}

/** DELETE /api/notebooks/:id */
export function remove({ user, params }) {
  const nb = ownNotebook(user.id, params.id)
  db.prepare('DELETE FROM notebooks WHERE id = ?').run(nb.id)
  dropNotebookUnlocks(nb.id)
  const dir = join(NB_DIR, String(nb.id))
  // 只删自己算出来的目录（id 是整数），不做任何路径拼接，避免穿越
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  return { status: 200, body: { ok: true } }
}

/* ── 页面 ───────────────────────────────────────────────────── */

/** POST /api/notebooks/:id/pages { title } */
export function addPage({ user, params, body }) {
  const nb = ownNotebook(user.id, params.id)
  const count = countsOf(nb.id).page_count
  if (count >= MAX_PAGES) throw badRequest(`一本最多 ${MAX_PAGES} 页`)
  if (!isVip(user) && count >= FREE_LIMITS.pages) {
    throw new HttpError(403, 'VIP_REQUIRED', `免费账号每本最多 ${FREE_LIMITS.pages} 页`)
  }
  const ts = nowIso()
  const maxOrder =
    db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS n FROM notebook_pages WHERE notebook_id = ?').get(nb.id)?.n ?? -1
  const info = db
    .prepare(
      `INSERT INTO notebook_pages (notebook_id, title, blocks, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(nb.id, clip(body.title, 120) || `第 ${count + 1} 页`, JSON.stringify([]), maxOrder + 1, ts, ts)
  db.prepare('UPDATE notebooks SET updated_at = ? WHERE id = ?').run(ts, nb.id)
  const row = db.prepare('SELECT * FROM notebook_pages WHERE id = ?').get(Number(info.lastInsertRowid))
  return {
    status: 200,
    body: { page: readPage(row, { locked: false }), notebook: toNotebook({ ...nb, ...countsOf(nb.id) }) },
  }
}

/**
 * PATCH /api/notebooks/:id/pages/:pageId { title?, blocks? }
 *
 * 保存是**全量替换**这一页：块编辑器里删一个块不需要额外请求，
 * 冲突检测交给"最后写入者胜"。个人笔记场景下这够用，也不用维护版本号。
 */
export function savePage({ user, params, body, req }) {
  const nb = ownNotebook(user.id, params.id)
  const page = ownPage(nb.id, params.pageId)
  const locked = nb.locked === 1
  const key = locked ? readUnlock(tokenOf(req), nb.id, user.id) : null
  if (locked && !key) throw new HttpError(403, 'LOCKED', '这本笔记已加密，请先解锁')

  const current = locked ? decryptJson(key, safeJson(page.blocks)) ?? {} : { title: page.title ?? '' }
  const title = body.title === undefined ? (current.title ?? '') : clip(body.title, 120)
  const blocks =
    body.blocks === undefined
      ? Array.isArray(current.blocks)
        ? current.blocks
        : parseBlocks(page.blocks)
      : sanitizeBlocks(body.blocks, { vip: isVip(user) })

  const ts = nowIso()
  if (locked) {
    const env = encryptJson(key, { title, blocks })
    db.prepare('UPDATE notebook_pages SET title = NULL, blocks = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(env),
      ts,
      page.id
    )
  } else {
    db.prepare('UPDATE notebook_pages SET title = ?, blocks = ?, updated_at = ? WHERE id = ?').run(
      title,
      JSON.stringify(blocks),
      ts,
      page.id
    )
  }
  db.prepare('UPDATE notebooks SET updated_at = ? WHERE id = ?').run(ts, nb.id)

  const fresh = db.prepare('SELECT * FROM notebook_pages WHERE id = ?').get(page.id)
  return {
    status: 200,
    body: {
      page: readPage(fresh, { locked, key }),
      notebook: toNotebook({ ...db.prepare('SELECT * FROM notebooks WHERE id = ?').get(nb.id), ...countsOf(nb.id) }),
    },
  }
}

/** DELETE /api/notebooks/:id/pages/:pageId */
export function deletePage({ user, params }) {
  const nb = ownNotebook(user.id, params.id)
  ownPage(nb.id, params.pageId)
  const total = countsOf(nb.id).page_count
  if (total <= 1) throw badRequest('至少保留一页')
  db.prepare('DELETE FROM notebook_pages WHERE id = ?').run(Number(params.pageId))
  db.prepare('UPDATE notebooks SET updated_at = ? WHERE id = ?').run(nowIso(), nb.id)
  return { status: 200, body: { ok: true, notebook: toNotebook({ ...nb, ...countsOf(nb.id) }) } }
}

/* ── 附件 ───────────────────────────────────────────────────── */

function nbDir(notebookId) {
  const dir = join(NB_DIR, String(Number(notebookId)))
  mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * POST /api/notebooks/:id/assets { kind, dataUrl, name, duration, width, height }
 * 图片走 base64（和头像同一套），录音也走 base64 —— 浏览器录音直接给 Blob，
 * 前端转 data URL 也就一行，省掉 multipart 解析器。
 */
export function uploadAsset({ user, params, body }) {
  requireVip(user, '图片与录音')
  const nb = ownNotebook(user.id, params.id)
  const kind = body.kind === 'audio' ? 'audio' : 'image'
  const dataUrl = asText(body.dataUrl)
  const m = new RegExp(`^data:(${kind === 'audio' ? 'audio' : 'image'}/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\\s]+)$`, 'i').exec(
    dataUrl
  )
  if (!m) throw badRequest(kind === 'audio' ? '录音格式不对' : '图片格式不对')
  const mime = m[1].toLowerCase()
  const ext = MIME_EXT[mime]
  if (!ext) throw badRequest(`不支持这种格式：${mime}`)

  const buffer = Buffer.from(m[2].replace(/\s+/g, ''), 'base64')
  const limit = kind === 'audio' ? MAX_AUDIO_BYTES : MAX_IMAGE_BYTES
  if (buffer.length === 0) throw badRequest('文件是空的')
  if (buffer.length > limit) {
    throw badRequest(`${kind === 'audio' ? '录音' : '图片'}太大了（上限 ${Math.round(limit / 1024 / 1024)}MB）`, 'TOO_LARGE')
  }
  const count = countsOf(nb.id).asset_count
  if (count >= MAX_ASSETS) throw badRequest(`一本最多 ${MAX_ASSETS} 个附件`)

  const file = `${kind}-${randomBytes(8).toString('hex')}.${ext}`
  writeFileSync(join(nbDir(nb.id), file), buffer)
  const ts = nowIso()
  const info = db
    .prepare(
      `INSERT INTO notebook_assets (notebook_id, user_id, kind, name, mime, size, file, duration, width, height, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      nb.id,
      user.id,
      kind,
      clip(body.name, 160) || file,
      mime,
      buffer.length,
      file,
      kind === 'audio' ? Math.max(0, num(body.duration, 0)) : null,
      Math.trunc(num(body.width, 0)) || null,
      Math.trunc(num(body.height, 0)) || null,
      ts
    )
  db.prepare('UPDATE notebooks SET updated_at = ? WHERE id = ?').run(ts, nb.id)
  const row = db.prepare('SELECT * FROM notebook_assets WHERE id = ?').get(Number(info.lastInsertRowid))
  return { status: 200, body: { asset: toNotebookAsset(row) } }
}

/**
 * GET /api/notebook-assets/:assetId
 *
 * 走 blob 的方式最安全（Authorization 头），但 <img src> / <audio src> 发不了头，
 * 所以允许 `?code=<分享码>` 作为第二种凭证 —— 公开分享页用它。
 * 只认这两种，不做"猜 id"的公开访问。
 */
export function getAsset({ user, params, url, req }) {
  const row = db.prepare('SELECT * FROM notebook_assets WHERE id = ?').get(Number(params.assetId))
  if (!row) throw new HttpError(404, 'NOT_FOUND', '附件不存在')

  const nb = db.prepare('SELECT * FROM notebooks WHERE id = ?').get(row.notebook_id)
  const isOwner = Boolean(user) && row.user_id === user.id
  let allowed = isOwner

  if (!allowed) {
    const code = String(url.searchParams.get('code') ?? '').trim()
    if (code && nb) {
      const shared = nb.share_code === normalizeShareCode(code)
      allowed = shared && nb.visibility !== 'private'
    }
  }
  if (!allowed) throw new HttpError(403, 'FORBIDDEN', '没有权限看这个附件')

  /* 加密本：**附件也算在密文里**。
     之前这里只认"是不是作者/有没有码"，于是拿分享码的人虽然看不到 blocks，
     却能按 /api/notebook-assets/<id> 挨个号试出所有图片和录音 —— 锁就成了摆设。
     现在要过附件这关，必须对这个本子、这个身份（作者本人 / 访客=0）解锁过。 */
  if (nb && nb.locked === 1) {
    const subject = isOwner ? user.id : 0
    if (!readUnlock(tokenOf(req), nb.id, subject)) {
      throw new HttpError(403, 'LOCKED', '这本笔记加密了，先输密码解锁')
    }
  }

  const file = join(NB_DIR, String(row.notebook_id), row.file)
  if (!existsSync(file)) throw new HttpError(404, 'NOT_FOUND', '附件文件丢了')
  return {
    status: 200,
    raw: readFileSync(file),
    contentType: row.mime,
    // 附件内容不可变（文件名随机），可以放心长缓存
    headers: { 'Cache-Control': 'private, max-age=604800' },
  }
}

/** DELETE /api/notebooks/:id/assets/:assetId */
export function deleteAsset({ user, params }) {
  const nb = ownNotebook(user.id, params.id)
  const row = db
    .prepare('SELECT * FROM notebook_assets WHERE id = ? AND notebook_id = ?')
    .get(Number(params.assetId), nb.id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '附件不存在')
  db.prepare('DELETE FROM notebook_assets WHERE id = ?').run(row.id)
  const file = join(NB_DIR, String(nb.id), row.file)
  if (existsSync(file)) rmSync(file, { force: true })
  return { status: 200, body: { ok: true } }
}

/* ── 加密 ───────────────────────────────────────────────────── */

/** POST /api/notebooks/:id/lock { password, hint } */
export function lock({ user, params, body }) {
  requireVip(user, '私密加密')
  const nb = ownNotebook(user.id, params.id)
  if (nb.locked === 1) throw badRequest('这本已经加密了，要改密码请先解锁再关掉加密')
  const password = asText(body.password)
  if (password.length < 6) throw badRequest('密码至少 6 位')
  if (password.length > 200) throw badRequest('密码太长了')

  const { salt, verifier, key } = makeLock(password)
  const rows = pageRows(nb.id)
  const ts = nowIso()

  db.exec('BEGIN')
  try {
    for (const row of rows) {
      const payload = { title: row.title ?? '', blocks: parseBlocks(row.blocks) }
      db.prepare('UPDATE notebook_pages SET title = NULL, blocks = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(encryptJson(key, payload)),
        ts,
        row.id
      )
    }
    db.prepare('UPDATE notebooks SET locked = 1, lock_salt = ?, lock_verifier = ?, lock_hint = ?, updated_at = ? WHERE id = ?').run(
      salt,
      verifier,
      clip(body.hint, 100),
      ts,
      nb.id
    )
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  const unlockInfo = issueUnlock(nb.id, user.id, key)
  return {
    status: 200,
    body: {
      notebook: toNotebook({ ...db.prepare('SELECT * FROM notebooks WHERE id = ?').get(nb.id), ...countsOf(nb.id) }),
      ...unlockInfo,
    },
  }
}

/** POST /api/notebooks/:id/unlock { password } */
export function unlock({ user, params, body }) {
  const nb = ownNotebook(user.id, params.id)
  if (nb.locked !== 1) return { status: 200, body: { ok: true, locked: false } }
  const key = openLock(asText(body.password), nb.lock_salt, nb.lock_verifier)
  if (!key) throw new HttpError(403, 'BAD_PASSWORD', '密码不对')
  const info = issueUnlock(nb.id, user.id, key)
  return { status: 200, body: { ok: true, locked: true, ...info } }
}

/** POST /api/notebooks/:id/lock/remove { password } —— 解密回明文并清掉密码 */
export function removeLock({ user, params, body }) {
  const nb = ownNotebook(user.id, params.id)
  if (nb.locked !== 1) return { status: 200, body: { ok: true } }
  const key = openLock(asText(body.password), nb.lock_salt, nb.lock_verifier)
  if (!key) throw new HttpError(403, 'BAD_PASSWORD', '密码不对')

  const ts = nowIso()
  db.exec('BEGIN')
  try {
    for (const row of pageRows(nb.id)) {
      const payload = decryptJson(key, safeJson(row.blocks))
      db.prepare('UPDATE notebook_pages SET title = ?, blocks = ?, updated_at = ? WHERE id = ?').run(
        payload?.title ?? '',
        JSON.stringify(payload?.blocks ?? []),
        ts,
        row.id
      )
    }
    db.prepare(
      'UPDATE notebooks SET locked = 0, lock_salt = NULL, lock_verifier = NULL, lock_hint = NULL, updated_at = ? WHERE id = ?'
    ).run(ts, nb.id)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  dropNotebookUnlocks(nb.id)
  return { status: 200, body: { ok: true } }
}

/* ── 分享 / 公开 ─────────────────────────────────────────────── */

/* 分享码统一**大写**：词本 / 语法册一直是大写（public.mjs 里也是 toUpperCase 再查），
   笔记本一开始写成了小写，结果 /n/<码> 一进来就被前端的规范化改成大写 → 404。
   现在三张表同一个大小写约定，手抄 / 粘贴 / 地址栏都不再挑格式。 */
const CODE_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** 地址/输入里的码：去掉杂字符、统一大写（与词本分享同一套规矩） */
const normalizeShareCode = (code) => String(code ?? '').replace(/[^0-9a-z]/gi, '').toUpperCase()
function makeShareCode() {
  const bytes = randomBytes(10)
  let out = ''
  for (let i = 0; i < 10; i++) out += CODE_ALPHA[bytes[i] % CODE_ALPHA.length]
  return out
}

/** 分享码要跨表唯一（词本 / 语法册 / 笔记本共用一个命名空间，不然 /s/ 会撞） */
function uniqueShareCode() {
  const stmt1 = db.prepare('SELECT 1 FROM notebooks WHERE share_code = ?')
  const stmt2 = db.prepare('SELECT 1 FROM wordbooks WHERE share_code = ?')
  const stmt3 = db.prepare('SELECT 1 FROM grammar_books WHERE share_code = ?')
  for (let i = 0; i < 12; i++) {
    const code = makeShareCode()
    if (!stmt1.get(code) && !stmt2.get(code) && !stmt3.get(code)) return code
  }
  return makeShareCode() + Date.now().toString(36)
}

/** POST /api/notebooks/:id/share */
export function ensureShare({ user, params }) {
  requireVip(user, '分享笔记本')
  const nb = ownNotebook(user.id, params.id)
  if (nb.share_code) return { status: 200, body: { shareCode: nb.share_code } }
  const code = uniqueShareCode()
  db.prepare('UPDATE notebooks SET share_code = ?, updated_at = ? WHERE id = ?').run(code, nowIso(), nb.id)
  return { status: 200, body: { shareCode: code } }
}

/** POST /api/notebooks/:id/share/reset */
export function resetShare({ user, params }) {
  requireVip(user, '分享笔记本')
  const nb = ownNotebook(user.id, params.id)
  const code = uniqueShareCode()
  db.prepare('UPDATE notebooks SET share_code = ?, updated_at = ? WHERE id = ?').run(code, nowIso(), nb.id)
  return { status: 200, body: { shareCode: code } }
}

/** POST /api/notebooks/:id/publish { visibility, title?, description? } */
export function publish({ user, params, body }) {
  const nb = ownNotebook(user.id, params.id)
  const visibility = ['private', 'unlisted', 'public'].includes(body.visibility) ? body.visibility : 'private'
  if (visibility !== 'private') requireVip(user, '分享笔记本')

  let code = nb.share_code ?? ''
  if (visibility !== 'private' && !code) {
    code = uniqueShareCode()
  }
  const ts = nowIso()
  db.prepare(
    `UPDATE notebooks SET visibility = ?, share_code = ?, public_title = ?, published_at = ?, updated_at = ?
      WHERE id = ?`
  ).run(
    visibility,
    code || null,
    clip(body.title, 120) || nb.public_title || nb.title,
    visibility === 'private' ? nb.published_at : ts,
    ts,
    nb.id
  )
  const row = db.prepare('SELECT * FROM notebooks WHERE id = ?').get(nb.id)
  return { status: 200, body: { notebook: toNotebook({ ...row, ...countsOf(nb.id) }) } }
}

/* ── 公开读取（免登录） ─────────────────────────────────────── */

function notebookByCode(code, { includePrivate = false } = {}) {
  const row = db.prepare('SELECT * FROM notebooks WHERE share_code = ?').get(normalizeShareCode(code))
  if (!row) throw new HttpError(404, 'NOT_FOUND', '分享码无效或已失效')
  if (!includePrivate && row.visibility === 'private') {
    throw new HttpError(404, 'NOT_FOUND', '分享码无效或已失效')
  }
  return row
}

/** GET /api/public/notebooks —— 公开列表（只给摘要，正文要点进去看） */
export function publicList() {
  const rows = db
    .prepare(
      `SELECT n.*, u.display_name AS author_name, u.username AS author_username,
              (SELECT COUNT(*) FROM notebook_pages p WHERE p.notebook_id = n.id) AS page_count,
              (SELECT COUNT(*) FROM notebook_assets a WHERE a.notebook_id = n.id) AS asset_count,
              (SELECT COALESCE(SUM(a.duration), 0) FROM notebook_assets a WHERE a.notebook_id = n.id AND a.kind='audio') AS audio_seconds
         FROM notebooks n LEFT JOIN users u ON u.id = n.user_id
        WHERE n.visibility = 'public'
        ORDER BY n.updated_at DESC LIMIT 60`
    )
    .all()
  return {
    status: 200,
    body: {
      items: rows.map((r) => {
        const nb = toNotebook(r)
        return {
          id: nb.id,
          title: nb.publicTitle || nb.title,
          description: nb.description,
          kind: nb.kind,
          color: nb.color,
          pageCount: nb.pageCount,
          audioSeconds: nb.audioSeconds,
          locked: nb.locked,
          author: r.author_name || r.author_username || '匿名',
          shareCode: nb.shareCode,
          updatedAt: nb.updatedAt,
        }
      }),
    },
  }
}

/**
 * GET /api/public/notebooks/:code
 * 加密的笔记本：没有令牌只回"这本加密了 + 提示语"，正文一个字都不给。
 */
export function publicDetail({ params, req }) {
  const nb = notebookByCode(params.code)
  db.prepare('UPDATE notebooks SET view_count = view_count + 1 WHERE id = ?').run(nb.id)
  const locked = nb.locked === 1
  const key = locked ? readUnlock(tokenOf(req), nb.id, 0) : null
  const pages = locked && !key ? [] : pageRows(nb.id).map((row) => readPage(row, { locked, key }))
  const author = db.prepare('SELECT display_name, username FROM users WHERE id = ?').get(nb.user_id)
  /* 页数 / 附件数 / 录音总时长得单独数：notebooks 行上没有这几列，
     直接 toNotebook(row) 出来的 pageCount 永远是 0 —— 分享页会写成「0 页」。
     加密本也要数（数字本身不泄露内容），所以不走 pages.length。 */
  const counts = db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM notebook_pages p WHERE p.notebook_id = n.id) AS page_count,
              (SELECT COUNT(*) FROM notebook_assets a WHERE a.notebook_id = n.id) AS asset_count,
              (SELECT COALESCE(SUM(a.duration), 0) FROM notebook_assets a WHERE a.notebook_id = n.id AND a.kind = 'audio') AS audio_seconds
         FROM notebooks n WHERE n.id = ?`
    )
    .get(nb.id)
  return {
    status: 200,
    body: {
      notebook: {
        ...toNotebook({
          ...nb,
          author_name: author?.display_name || author?.username,
          page_count: counts?.page_count ?? 0,
          asset_count: counts?.asset_count ?? 0,
          audio_seconds: counts?.audio_seconds ?? 0,
        }),
        title: nb.public_title || nb.title,
      },
      pages,
      assets: assetRows(nb.id).map(toNotebookAsset),
      unlocked: Boolean(key),
      shareCode: nb.share_code,
    },
  }
}

/** POST /api/public/notebooks/:code/unlock { password } */
export function publicUnlock({ params, body }) {
  const nb = notebookByCode(params.code)
  if (nb.locked !== 1) return { status: 200, body: { ok: true, token: null } }
  const key = openLock(asText(body.password), nb.lock_salt, nb.lock_verifier)
  if (!key) throw new HttpError(403, 'BAD_PASSWORD', '密码不对')
  // 公开页的令牌绑定 userId=0：本人在别的设备解锁的令牌不能给访客用
  const info = issueUnlock(nb.id, 0, key)
  return { status: 200, body: { ok: true, ...info } }
}

/* ── 导出 / 导入 ─────────────────────────────────────────────── */

/** 把一本的所有附件读进内存（导出用）。读不到的（文件丢了）直接跳过 */
function loadAssets(notebookId) {
  const assets = {}
  for (const row of assetRows(notebookId)) {
    const file = join(NB_DIR, String(notebookId), row.file)
    if (!existsSync(file)) continue
    assets[row.id] = { row, buffer: readFileSync(file) }
  }
  return assets
}

/**
 * GET /api/notebooks/:id/export?format=html|md|docx|json|zip|print
 * 加密本必须带解锁令牌（前端已解锁时才有）—— 否则导出的会是空页。
 */
export function exportNotebook({ user, params, url, req }) {
  requireVip(user, '导出')
  const nb = ownNotebook(user.id, params.id)
  const locked = nb.locked === 1
  const key = locked ? readUnlock(tokenOf(req), nb.id, user.id) : null
  if (locked && !key) throw new HttpError(403, 'LOCKED', '这本笔记已加密，请先解锁再导出')

  const pages = pageRows(nb.id).map((row) => readPage(row, { locked, key }))
  const out = buildExport({
    notebook: nb,
    pages,
    assets: loadAssets(nb.id),
    format: String(url.searchParams.get('format') || 'html'),
  })
  return {
    status: 200,
    raw: out.buffer,
    contentType: out.contentType,
    headers: {
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(out.filename)}`,
      'Cache-Control': 'no-store',
    },
  }
}

/** 公开分享的导出：凭 code，不需要登录（导出给访客也就等于"下载这个网页"） */
export function publicExport({ params, url, req }) {
  const nb = notebookByCode(params.code)
  const locked = nb.locked === 1
  const key = locked ? readUnlock(tokenOf(req), nb.id, 0) : null
  if (locked && !key) throw new HttpError(403, 'LOCKED', '这本笔记已加密，请先在页面上解锁')
  const pages = pageRows(nb.id).map((row) => readPage(row, { locked, key }))
  const out = buildExport({
    notebook: { ...nb, title: nb.public_title || nb.title },
    pages,
    assets: loadAssets(nb.id),
    format: String(url.searchParams.get('format') || 'html'),
  })
  return {
    status: 200,
    raw: out.buffer,
    contentType: out.contentType,
    headers: {
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(out.filename)}`,
      'Cache-Control': 'no-store',
    },
  }
}

/**
 * POST /api/notebooks/import { data }
 * data 就是导出的 JSON（对象或字符串）。附件写回磁盘，assetId 重新映射。
 */
export function importNotebook({ user, body }) {
  let doc = body.data
  if (typeof doc === 'string') {
    try {
      doc = JSON.parse(doc)
    } catch {
      throw badRequest('这个文件不是有效的 JSON')
    }
  }
  if (!doc || doc.format !== 'monb-notebook' || !Array.isArray(doc.pages)) {
    throw badRequest('这不是本站在笔记本里导出的文件')
  }
  const vip = isVip(user)
  const count = db.prepare('SELECT COUNT(*) AS n FROM notebooks WHERE user_id = ?').get(user.id)?.n ?? 0
  if (!vip && count >= FREE_LIMITS.notebooks) {
    throw new HttpError(403, 'VIP_REQUIRED', `免费账号最多 ${FREE_LIMITS.notebooks} 本笔记本`)
  }

  const ts = nowIso()
  const title = clip(doc.notebook?.title, 120) || '导入的笔记'
  const info = db
    .prepare(
      `INSERT INTO notebooks (user_id, title, description, kind, color, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      user.id,
      title,
      clip(doc.notebook?.description, 2000),
      doc.notebook?.kind === 'audio' && vip ? 'audio' : 'note',
      /^[a-z0-9-]{0,20}$/i.test(String(doc.notebook?.color ?? '')) ? doc.notebook.color : 'sage',
      ts,
      ts
    )
  const nbId = Number(info.lastInsertRowid)

  // 附件：dataUrl → 磁盘文件；key（原 id）→ 新 id
  const map = new Map()
  if (vip) {
    for (const a of Array.isArray(doc.assets) ? doc.assets.slice(0, MAX_ASSETS) : []) {
      const m = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(a.dataUrl ?? ''))
      if (!m) continue
      const mime = m[1].toLowerCase()
      const ext = MIME_EXT[mime]
      if (!ext) continue
      const buffer = Buffer.from(m[2].replace(/\s+/g, ''), 'base64')
      const limit = mime.startsWith('audio') ? MAX_AUDIO_BYTES : MAX_IMAGE_BYTES
      if (!buffer.length || buffer.length > limit) continue
      const file = `${mime.startsWith('audio') ? 'audio' : 'image'}-${randomBytes(8).toString('hex')}.${ext}`
      writeFileSync(join(nbDir(nbId), file), buffer)
      const assetInfo = db
        .prepare(
          `INSERT INTO notebook_assets (notebook_id, user_id, kind, name, mime, size, file, duration, width, height, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          nbId,
          user.id,
          mime.startsWith('audio') ? 'audio' : 'image',
          clip(a.name, 160) || file,
          mime,
          buffer.length,
          file,
          a.duration ?? null,
          a.width ?? null,
          a.height ?? null,
          ts
        )
      map.set(String(a.key ?? ''), Number(assetInfo.lastInsertRowid))
    }
  }

  const pages = doc.pages.slice(0, MAX_PAGES)
  const insertPage = db.prepare(
    `INSERT INTO notebook_pages (notebook_id, title, blocks, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
  pages.forEach((p, i) => {
    /* 先按"附件有没有跟过来"筛，再改 assetId ——
       反过来的话（先改 id 再 filter）新 id 不在 map 的键里，图片/录音块会被自己丢掉。
       这个顺序踩过一次，别再调。 */
    const cleaned = sanitizeBlocks(p?.blocks, { vip })
      .filter((b) => !(b.type === 'image' || b.type === 'audio') || map.has(String(b.assetId)))
      .map((b) =>
        (b.type === 'image' || b.type === 'audio') && map.has(String(b.assetId))
          ? { ...b, assetId: map.get(String(b.assetId)) }
          : b
      )
    insertPage.run(nbId, clip(p?.title, 120), JSON.stringify(cleaned), i, ts, ts)
  })
  if (pages.length === 0) insertPage.run(nbId, '第 1 页', '[]', 0, ts, ts)

  const row = db.prepare('SELECT * FROM notebooks WHERE id = ?').get(nbId)
  return {
    status: 200,
    body: {
      notebook: toNotebook({ ...row, ...countsOf(nbId) }),
      assets: map.size,
      droppedAssets: !vip && Array.isArray(doc.assets) ? doc.assets.length : 0,
    },
  }
}

/** 供别处引用的常量（前端说明文案要用"免费 3 本 / 5 页"） */
export const NOTEBOOK_LIMITS = { ...FREE_LIMITS, pages: MAX_PAGES, assets: MAX_ASSETS, blocks: MAX_BLOCKS_VIP }
