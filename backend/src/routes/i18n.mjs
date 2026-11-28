/**
 * 界面文案的三语对照（P4.13）。
 *
 *   GET   /api/i18n                       公开：整个文案表 + 版本指纹（前端缓存用）
 *   GET   /api/admin/i18n                 站主：分页 / 搜索 / 按区域与完成度筛 + 覆盖率
 *   PATCH /api/admin/i18n                 站主：改一条的英文/蒙文
 *   POST  /api/admin/i18n/reset           站主：把一条退回内置种子
 *
 * 为什么主键是中文原文：见 db.mjs 里 i18n_messages 的注释。
 * 这里只做"读全表 / 改一行"，不做 key 管理 —— 原文就是 key，前端写什么就能翻什么。
 */
import { db, i18nVersion, isAdmin, listI18nMessages, nowIso } from '../db.mjs'
import { I18N_SEED } from '../data/i18nSeed.mjs'
import { HttpError, badRequest } from '../http.mjs'

const MAX_SRC = 300
const MAX_TEXT = 600
const PAGE_MAX = 200

function requireAdmin(user) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能改界面文案')
}

/** 公开表：{ "保存": { en, mn } }，空译文不占位（前端自然退回中文） */
export function messages() {
  const rows = db.prepare('SELECT src, en, mn FROM i18n_messages ORDER BY src').all()
  const out = {}
  for (const r of rows) {
    const en = (r.en ?? '').trim()
    const mn = (r.mn ?? '').trim()
    if (!en && !mn) continue
    out[r.src] = { en, mn }
  }
  return { status: 200, body: { version: i18nVersion(), messages: out } }
}

/** 后台列表：统计永远按全表算，列表按筛选条件算 */
export function listForAdmin({ url, user }) {
  requireAdmin(user)

  const q = (url.searchParams.get('q') ?? '').trim()
  const area = (url.searchParams.get('area') ?? '').trim()
  const state = url.searchParams.get('state') ?? 'all' // all | missing | untranslated | done
  const limit = Math.min(PAGE_MAX, Math.max(1, Number(url.searchParams.get('limit') ?? 100)))
  const offset = Math.max(0, Number(url.searchParams.get('offset') ?? 0))

  const where = []
  const params = []
  if (q) {
    where.push('(src LIKE ? OR en LIKE ? OR mn LIKE ?)')
    const like = `%${q.replace(/[%_]/g, (m) => `\\${m}`)}%`
    params.push(like, like, like)
  }
  if (area && area !== 'all') {
    where.push('area = ?')
    params.push(area)
  }
  /* missing   = 至少缺一种译文
     untranslated = 蒙文还没写（这个项目里蒙文才是"要补的那一栏"）
     done      = 英蒙都齐 */
  if (state === 'missing') where.push("(TRIM(en) = '' OR TRIM(mn) = '')")
  else if (state === 'untranslated') where.push("TRIM(mn) = ''")
  else if (state === 'done') where.push("TRIM(en) <> '' AND TRIM(mn) <> ''")

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = db.prepare(`SELECT COUNT(*) AS n FROM i18n_messages ${clause}`).get(...params)?.n ?? 0

  const rows = db
    .prepare(
      `SELECT src, en, mn, area, edited, updated_at FROM i18n_messages
       ${clause} ORDER BY area, src LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset)

  const stats = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN TRIM(en) <> '' THEN 1 ELSE 0 END) AS en,
              SUM(CASE WHEN TRIM(mn) <> '' THEN 1 ELSE 0 END) AS mn,
              SUM(CASE WHEN TRIM(en) <> '' AND TRIM(mn) <> '' THEN 1 ELSE 0 END) AS both
         FROM i18n_messages`
    )
    .get()

  const areas = db
    .prepare(
      `SELECT area, COUNT(*) AS total,
              SUM(CASE WHEN TRIM(en) = '' OR TRIM(mn) = '' THEN 1 ELSE 0 END) AS missing
         FROM i18n_messages GROUP BY area ORDER BY area`
    )
    .all()

  return {
    status: 200,
    body: {
      version: i18nVersion(),
      items: rows.map((r) => ({
        src: r.src,
        en: r.en ?? '',
        mn: r.mn ?? '',
        area: r.area ?? 'common',
        edited: r.edited === 1,
        updatedAt: r.updated_at,
      })),
      total,
      limit,
      offset,
      stats: {
        total: Number(stats?.total ?? 0),
        en: Number(stats?.en ?? 0),
        mn: Number(stats?.mn ?? 0),
        both: Number(stats?.both ?? 0),
      },
      areas: areas.map((a) => ({
        area: a.area ?? 'common',
        total: Number(a.total ?? 0),
        missing: Number(a.missing ?? 0),
      })),
    },
  }
}

/** 改一条。只允许改译文，不允许改原文（原文是主键，改它等于换一条） */
export function update({ body, user }) {
  requireAdmin(user)

  const src = typeof body.src === 'string' ? body.src.trim() : ''
  if (!src) throw badRequest('缺少原文（src）')
  if (src.length > MAX_SRC) throw badRequest('原文过长')

  const row = db.prepare('SELECT src, en, mn FROM i18n_messages WHERE src = ?').get(src)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '没有这条文案')

  /* undefined = 这次不动这一栏；空串 = 明确清空（退回中文原文） */
  const en = body.en === undefined ? row.en ?? '' : String(body.en).slice(0, MAX_TEXT)
  const mn = body.mn === undefined ? row.mn ?? '' : String(body.mn).slice(0, MAX_TEXT)

  db.prepare(
    `UPDATE i18n_messages SET en = ?, mn = ?, edited = 1, updated_at = ? WHERE src = ?`
  ).run(en, mn, nowIso(), src)

  return { status: 200, body: { src, en, mn, edited: true, version: i18nVersion() } }
}

/** 退回内置种子：把 edited 清掉，再按当前种子文件还原这一条 */
export function reset({ body, user }) {
  requireAdmin(user)

  const src = typeof body.src === 'string' ? body.src.trim() : ''
  if (!src) throw badRequest('缺少原文（src）')

  const row = db.prepare('SELECT src FROM i18n_messages WHERE src = ?').get(src)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '没有这条文案')

  /* 直接查种子文件，而不是再跑一遍 seedI18n()：那个只在"种子版本变了"时才刷，
     版本没变的时候调它等于什么也没做（这里以前就踩过）。 */
  const seed = I18N_SEED.find((r) => r.src === src)
  const en = seed?.en ?? ''
  const mn = seed?.mn ?? ''
  const area = seed?.area ?? 'common'

  db.prepare(
    `UPDATE i18n_messages SET en = ?, mn = ?, area = ?, edited = 0, updated_at = ? WHERE src = ?`
  ).run(en, mn, area, nowIso(), src)

  return { status: 200, body: { src, en, mn, area, edited: false, version: i18nVersion() } }
}

/** 一次性导出（站主备份/迁移用）—— 返回的是可直接粘回 i18nSeed.mjs 的形状 */
export function exportSeed({ user }) {
  requireAdmin(user)
  return { status: 200, body: { rows: listI18nMessages() } }
}
