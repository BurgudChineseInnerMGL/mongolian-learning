/**
 * 页面文案自定义 + 导出 + 投稿（P4.29）
 *
 *   GET  /api/copy/slots                公开：页面大字（首屏问候/祝福、进入按钮）
 *   GET  /api/copy/catalog              公开：可编辑的全部文案（按区域分组的小字 + 大字）
 *   POST /api/copy/submissions          登录：交一份改好的蒙文（投稿）
 *   GET  /api/copy/submissions/mine     登录：我交过的稿与审核结果
 *   GET  /api/admin/copy/submissions    站主：待审/已审列表
 *   POST /api/admin/copy/submissions/:id/decide  站主：通过（写入线上文案）/ 驳回
 *
 * 两种文案分开存、但在这里合成一个"可编辑清单"给前端：
 *   · i18n_messages —— 界面小字，key 是中文原文（保存 → ᠬᠠᠳᠠᠭᠠᠯᠠᠬᠤ）
 *   · copy_slots    —— 页面上的整段大字（首屏粒子文字），本来就是蒙文
 * 前端只认 `kind + key`：kind='i18n' 时 key 是中文原文，kind='slot' 时 key 是位置名。
 *
 * 投稿一律**先落 copy_submissions**，通过后才写线上表。被驳回的稿子永远只留在
 * 投稿表里 —— 和词本投稿同一条规矩，审核前不能影响任何人看到的页面。
 */
import {
  db,
  i18nVersion,
  isAdmin,
  listCopySlots,
  nowIso,
  toCopySubmission,
} from '../db.mjs'
import { badRequest, HttpError } from '../http.mjs'
import { normalizeMnSpaces } from '../lib/mnText.mjs'

const MAX_ITEMS = 300
const MAX_TEXT = 600
const MAX_KEY = 300
const MAX_NOTE = 500
/** 每人每天最多交几份：够认真改一轮，也挡得住刷屏 */
const DAILY_LIMIT = 5

const asText = (v) => (typeof v === 'string' ? v : '')

/** 投稿记录 + 作者名（账号注销后 user_id 变 NULL，稿子仍然可读） */
const SELECT_WITH_AUTHOR = `
  SELECT c.*, u.username AS username
    FROM copy_submissions c
    LEFT JOIN users u ON u.id = c.user_id
`

/* ── 公开读 ──────────────────────────────────────────────────── */

/** GET /api/copy/slots —— 首屏只需要这几条，别为它拉整张 i18n 表 */
export function slots() {
  return {
    status: 200,
    body: { version: i18nVersion(), slots: listCopySlots() },
  }
}

/**
 * GET /api/copy/catalog —— 校对台的数据源。
 * 返回一条条"可改的东西"，每条带：kind / key / area / zh（怎么称呼它）/ mn（当前蒙文）/ en。
 * 小字数量在 500 条量级、每条约 100 字节，整包几十 KB，一次拉完比翻页好：
 * 译者要的是"按区域通读一遍"，翻页会打断。
 */
export function catalog() {
  const i18nRows = db
    .prepare('SELECT src, en, mn, area FROM i18n_messages ORDER BY area, src')
    .all()

  const items = []
  const areaCount = new Map()
  const bump = (area) => areaCount.set(area, (areaCount.get(area) ?? 0) + 1)

  for (const s of listCopySlots()) {
    items.push({
      kind: 'slot',
      key: s.slot,
      area: s.area,
      zh: s.label || s.slot,
      mn: s.mn,
      en: '',
      slot: s.slot,
    })
    bump(s.area)
  }

  for (const r of i18nRows) {
    const area = r.area ?? 'common'
    /* 原文和译文都空的行没有意义（种子不会产生，老库可能有），跳过 */
    if (!r.src) continue
    items.push({
      kind: 'i18n',
      key: r.src,
      area,
      zh: r.src,
      mn: r.mn ?? '',
      en: r.en ?? '',
    })
    bump(area)
  }

  return {
    status: 200,
    body: {
      version: i18nVersion(),
      items,
      areas: [...areaCount.entries()]
        .map(([area, total]) => ({ area, total }))
        .sort((a, b) => a.area.localeCompare(b.area)),
      limits: { maxItems: MAX_ITEMS, maxText: MAX_TEXT, daily: DAILY_LIMIT },
    },
  }
}

/* ── 投稿 ────────────────────────────────────────────────────── */

/** 按 kind+key 取出"当前线上值"，顺便拿到区域与展示名 */
function currentOf(kind, key) {
  if (kind === 'slot') {
    const row = db.prepare('SELECT slot, area, label, mn FROM copy_slots WHERE slot = ?').get(key)
    return row ? { area: row.area ?? 'home', zh: row.label || row.slot, mn: row.mn ?? '' } : null
  }
  const row = db.prepare('SELECT src, area, mn FROM i18n_messages WHERE src = ?').get(key)
  return row ? { area: row.area ?? 'common', zh: row.src, mn: row.mn ?? '' } : null
}

/** POST /api/copy/submissions */
export function createSubmission({ user, body }) {
  const raw = Array.isArray(body.items) ? body.items : []
  if (!raw.length) throw badRequest('没有要提交的改动', 'EMPTY_ITEMS')
  if (raw.length > MAX_ITEMS) throw badRequest(`一次最多提交 ${MAX_ITEMS} 条`, 'TOO_MANY_ITEMS')

  const note = asText(body.note).trim().slice(0, MAX_NOTE)

  /* 快照：把"改之前 / 改之后"都存下来。审核页看到的是提交那一刻的画面，
     之后线上文案再怎么变，这份稿子的对照关系不会被改掉。 */
  const items = []
  const seen = new Set()
  let unknown = 0

  for (const it of raw) {
    const kind = it?.kind === 'slot' ? 'slot' : it?.kind === 'i18n' ? 'i18n' : ''
    if (!kind) continue
    const key = asText(it.key).trim()
    if (!key || key.length > MAX_KEY) continue

    const uniq = `${kind}:${key}`
    if (seen.has(uniq)) continue
    seen.add(uniq)

    const cur = currentOf(kind, key)
    if (!cur) {
      unknown += 1
      continue
    }

    /* 存库前统一词界：普通空格 → U+202F。
       译者多半是在别的编辑器里写好粘过来的，不归一化的话线上排版会稀疏、断词也不对。 */
    const to = normalizeMnSpaces(asText(it.mn)).trim().slice(0, MAX_TEXT)
    if (!to) continue
    if (to === cur.mn) continue // 没改的不占位置

    items.push({ kind, key, area: cur.area, zh: cur.zh, from: cur.mn, to })
  }

  if (!items.length) {
    throw badRequest(
      unknown ? '这些文案已经不存在了，刷新一下再改' : '没有实际改动（和现在线上的一样）',
      'NO_CHANGES'
    )
  }

  const dayStart = new Date()
  dayStart.setHours(0, 0, 0, 0)
  const today =
    db
      .prepare('SELECT COUNT(*) AS n FROM copy_submissions WHERE user_id = ? AND created_at >= ?')
      .get(user.id, dayStart.toISOString())?.n ?? 0
  if (today >= DAILY_LIMIT) {
    throw new HttpError(429, 'COPY_DAILY_LIMIT', `一天最多投稿 ${DAILY_LIMIT} 次，明天再来吧`)
  }

  const ts = nowIso()
  const info = db
    .prepare(
      `INSERT INTO copy_submissions (user_id, note, items, count, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?)`
    )
    .run(user.id, note, JSON.stringify(items), items.length, ts, ts)

  const row = db.prepare(`${SELECT_WITH_AUTHOR} WHERE c.id = ?`).get(Number(info.lastInsertRowid))
  return { status: 201, body: { item: toCopySubmission(row) } }
}

/** GET /api/copy/submissions/mine */
export function mySubmissions({ user }) {
  const rows = db
    .prepare(`${SELECT_WITH_AUTHOR} WHERE c.user_id = ? ORDER BY c.created_at DESC LIMIT 50`)
    .all(user.id)
  return { status: 200, body: { items: rows.map(toCopySubmission), dailyLimit: DAILY_LIMIT } }
}

/* ── 站主审核 ────────────────────────────────────────────────── */

/** GET /api/admin/copy/submissions?status=&limit= */
export function listSubmissions({ user, url }) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能看全部投稿')

  const status = asText(url.searchParams.get('status')).trim()
  const where = []
  const args = []
  if (status && ['pending', 'approved', 'rejected'].includes(status)) {
    where.push('c.status = ?')
    args.push(status)
  }

  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 100, 1), 300)
  const rows = db
    .prepare(
      `${SELECT_WITH_AUTHOR}
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY CASE c.status WHEN 'pending' THEN 0 ELSE 1 END, c.created_at DESC
        LIMIT ?`
    )
    .all(...args, limit)

  const counts = { pending: 0, approved: 0, rejected: 0 }
  for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM copy_submissions GROUP BY status').all()) {
    if (counts[r.status] !== undefined) counts[r.status] = Number(r.n)
  }

  return { status: 200, body: { items: rows.map(toCopySubmission), counts } }
}

/**
 * POST /api/admin/copy/submissions/:id/decide
 *   { action: 'approve' | 'reject', note? }
 *
 * 通过 = 整份稿子按条目写进线上表（蒙文列 + edited=1），一步事务，要么全写要么全不写。
 * 不做"挑几条通过"：一份稿子通常就是一轮校对，拆开审反而容易出现
 * "一半新一半旧"的口径，事后没人说得清线上是哪个版本。
 */
export function decideSubmission({ user, params, body }) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能审稿')

  const id = Number(params.id)
  const row = db.prepare('SELECT * FROM copy_submissions WHERE id = ?').get(id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '这份投稿不存在')

  const action = asText(body.action).trim()
  if (action !== 'approve' && action !== 'reject') throw badRequest('动作只能是 approve / reject', 'BAD_ACTION')
  if (row.status !== 'pending') throw new HttpError(409, 'ALREADY_REVIEWED', '这份投稿已经审过了')

  const note = asText(body.note).trim().slice(0, MAX_NOTE)
  const ts = nowIso()
  const item = toCopySubmission(row)

  if (action === 'reject') {
    db.prepare(
      `UPDATE copy_submissions
          SET status = 'rejected', reviewer_id = ?, review_note = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?`
    ).run(user.id, note || '未通过', ts, ts, id)
    return { status: 200, body: { item: toCopySubmission(db.prepare('SELECT * FROM copy_submissions WHERE id = ?').get(id)) } }
  }

  const writeI18n = db.prepare(
    'UPDATE i18n_messages SET mn = ?, edited = 1, updated_at = ? WHERE src = ?'
  )
  const writeSlot = db.prepare('UPDATE copy_slots SET mn = ?, edited = 1, updated_at = ? WHERE slot = ?')

  let applied = 0
  let missing = 0

  db.exec('BEGIN')
  try {
    for (const it of item.items) {
      if (!it || typeof it.to !== 'string') continue
      const changes =
        it.kind === 'slot'
          ? writeSlot.run(it.to, ts, it.key).changes
          : writeI18n.run(it.to, ts, it.key).changes
      if (changes > 0) applied += 1
      else missing += 1
    }
    db.prepare(
      `UPDATE copy_submissions
          SET status = 'approved', reviewer_id = ?, review_note = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?`
    ).run(user.id, note || '已采纳', ts, ts, id)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  return {
    status: 200,
    body: {
      item: toCopySubmission(db.prepare('SELECT * FROM copy_submissions WHERE id = ?').get(id)),
      applied,
      missing,
      version: i18nVersion(),
    },
  }
}
