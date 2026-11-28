/**
 * 会员 + 精细记忆曲线（P4.20）
 *
 *   GET    /api/vip                      会员状态 / 权益 / 我的流水
 *   POST   /api/vip/redeem               兑换码开通
 *   GET    /api/study/srs                曲线参数（含默认值 / 预设 / 曲线预览）
 *   PUT    /api/study/srs                改曲线（会员）
 *   DELETE /api/study/srs                恢复默认（会员）
 *
 *   GET    /api/admin/vip/codes          站主：看兑换码
 *   POST   /api/admin/vip/codes          站主：生成兑换码
 *   POST   /api/admin/vip/codes/disable  站主：作废一个码
 *   POST   /api/admin/vip/grant          站主：直接给某个用户加会员
 *
 * 为什么不做在线支付：这个站本来就是一个人在维护，接支付要证书、回调、对账、
 * 退款，出事还得有人盯。改成"赞助后发码"——钱走站长自己的收款码（见 support.mjs），
 * 到账后发一个兑换码，技术上是零风险、零维护。
 */
import { randomBytes } from 'node:crypto'
import { db, isAdmin, isVip, nowIso, parseSrs, toPublicUser, vipDaysLeft } from '../db.mjs'
import { badRequest, HttpError } from '../http.mjs'
import { DEFAULTS, PRESETS, SRS_FIELDS, normalizeSrs, projectIntervals, sanitizeSrs } from '../lib/srs.mjs'

const DAY = 86400_000
/** 充值码字符集：去掉 0/O/1/I 这些抄下来会认错的 */
const CODE_ALPHA = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const CODE_LEN = 12

/** 会员权益：前端「会员」面板直接渲染这份，不另写一套文案 */
export const PERKS = [
  {
    id: 'srs',
    title: '精细记忆曲线',
    free: '固定节奏（1 / 3 / ×2.5）',
    vip: '11 个参数全部可调，4 套预设，改完立刻看到曲线形状',
  },
  {
    id: 'notebook',
    title: '高级笔记本',
    free: '纯文本笔记，最多 3 本',
    vip: '不限本数 · 录音本 · 有声笔记 · 图片 · 手写笔迹',
  },
  {
    id: 'pen',
    title: '手写与压感',
    free: '—',
    vip: 'Apple Pencil / 手写笔压感、橡皮、撤销',
  },
  {
    id: 'lock',
    title: '私密加密',
    free: '—',
    vip: '单本密码加密（AES-256-GCM），忘记密码自己也打不开',
  },
  {
    id: 'export',
    title: '导出',
    free: '—',
    vip: 'PDF（打印）/ Word / Markdown / HTML / JSON 备份',
  },
  {
    id: 'share',
    title: '分享',
    free: '—',
    vip: '分享码 / 公开审核 / 加密分享',
  },
]

/** 非会员的限制（前后端共用一套数字，改这里就够） */
export const FREE_LIMITS = { notebooks: 3, blocksPerPage: 30, pages: 5 }

function requireAdmin(user) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能管理会员')
}

/** 会员功能的统一闸门：报 403 + 一个前端认识的 code */
export function requireVip(user, feature = '会员功能') {
  if (isVip(user)) return
  throw new HttpError(403, 'VIP_REQUIRED', `${feature}是会员功能`)
}

const rawUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id)

function vipPayload(row) {
  const active = isVip(row)
  return {
    active,
    until: active ? row.vip_until : null,
    daysLeft: vipDaysLeft(row),
    source: active ? (row.vip_source ?? '') : '',
    perks: PERKS,
    limits: FREE_LIMITS,
  }
}

/** GET /api/vip */
export function status({ user }) {
  const logs = db
    .prepare(
      `SELECT days, action, code, note, created_at FROM vip_logs
        WHERE user_id = ? ORDER BY id DESC LIMIT 20`
    )
    .all(user.id)
    .map((r) => ({
      days: r.days,
      action: r.action,
      code: r.code ?? '',
      note: r.note ?? '',
      at: r.created_at,
    }))
  return { status: 200, body: { ...vipPayload(user), logs } }
}

/** 生成兑换码：12 位，显示时按 4-4-4 分组 */
function makeCode() {
  const bytes = randomBytes(CODE_LEN)
  let out = ''
  for (let i = 0; i < CODE_LEN; i++) out += CODE_ALPHA[bytes[i] % CODE_ALPHA.length]
  return out
}

const formatCode = (code) => String(code).replace(/(.{4})(?=.)/g, '$1-')

/** 用户输入的码：去掉空格/横线、转大写 —— 手抄的码不该因为多打一个横线就失败 */
export const normalizeCode = (input) => String(input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

/**
 * POST /api/vip/redeem { code }
 *
 * 一个码可以是多次的（max_uses），但**同一个用户对同一个码只能兑一次** ——
 * 否则发一个 max_uses=10 的码到群里，一个人连点十次就把十次全占了。
 * 这条规则用 vip_logs 查（没有单独的"已兑换"表，流水就是事实记录）。
 */
export function redeem({ user, body }) {
  const code = normalizeCode(body.code)
  if (code.length < 6) throw badRequest('兑换码不对，检查一下是不是少打了几位', 'BAD_CODE')

  const row = db.prepare('SELECT * FROM vip_codes WHERE code = ?').get(code)
  if (!row) throw new HttpError(404, 'CODE_NOT_FOUND', '没有这个兑换码')
  if (row.disabled === 1) throw badRequest('这个兑换码已经作废了', 'CODE_DISABLED')
  if (row.expires_at && Date.parse(row.expires_at) < Date.now()) {
    throw badRequest('这个兑换码过期了', 'CODE_EXPIRED')
  }
  // 先查"你自己是不是已经兑过"：max_uses=1 的码用第二次时，
  // 报"你已经兑换过"比报"用完了"更像人话（后者会让人以为是别人的锅）
  const used = db
    .prepare("SELECT 1 FROM vip_logs WHERE user_id = ? AND code = ? AND action = 'redeem'")
    .get(user.id, code)
  if (used) throw badRequest('你已经兑换过这个码了', 'CODE_ALREADY_USED')
  if (row.used_count >= row.max_uses) {
    throw badRequest('这个兑换码已经用完了', 'CODE_EXHAUSTED')
  }

  const now = Date.now()
  // 还在会员期内续费就往后接，不从今天重新算 —— 否则提前续费等于把剩下的天数烧掉
  const base = isVip(user) ? Date.parse(user.vip_until) : now
  const until = new Date(base + row.days * DAY).toISOString()
  const ts = nowIso()

  db.exec('BEGIN')
  try {
    db.prepare('UPDATE users SET vip_until = ?, vip_source = ? WHERE id = ?').run(
      until,
      `code:${formatCode(code)}`,
      user.id
    )
    db.prepare('UPDATE vip_codes SET used_count = used_count + 1 WHERE code = ?').run(code)
    db.prepare(
      `INSERT INTO vip_logs (user_id, code, days, action, note, created_at)
       VALUES (?, ?, ?, 'redeem', ?, ?)`
    ).run(user.id, code, row.days, row.note ?? '', ts)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  const fresh = rawUser(user.id)
  return {
    status: 200,
    body: { ...vipPayload(fresh), user: toPublicUser(fresh), addedDays: row.days },
  }
}

/* ── 记忆曲线 ────────────────────────────────────────────────────
   GET 对所有人开放（非会员也能看到参数表与曲线预览，才知道会员值不值），
   只是 params 回的是默认值，并且 isVip=false 时前端把滑杆锁住。 */
function srsPayload(user) {
  const custom = isVip(user) ? parseSrs(user.srs) : null
  const params = normalizeSrs(custom)
  return {
    isVip: isVip(user),
    custom: Boolean(custom),
    params,
    defaults: DEFAULTS,
    fields: SRS_FIELDS,
    presets: PRESETS,
    project: projectIntervals(params),
  }
}

/** GET /api/study/srs */
export function getSrs({ user }) {
  return { status: 200, body: srsPayload(user) }
}

/**
 * PUT /api/study/srs { params } 或 { preset: 'gentle' }
 * 直接整份替换，不做局部合并 —— 局部合并会让"恢复某一项"变得不可能，
 * 前端每次提交的都是完整表单，本来就有全部字段。
 */
export function putSrs({ user, body }) {
  requireVip(user, '自定义记忆曲线')
  let params = null
  if (body.preset) {
    const hit = PRESETS.find((p) => p.id === body.preset)
    if (!hit) throw badRequest('没有这套预设', 'BAD_PRESET')
    params = hit.params
  } else {
    params = sanitizeSrs(body.params)
  }
  if (!params) throw badRequest('曲线参数不对', 'BAD_SRS')

  db.prepare('UPDATE users SET srs = ? WHERE id = ?').run(JSON.stringify(params), user.id)
  const fresh = rawUser(user.id)
  return { status: 200, body: { ...srsPayload(fresh), user: toPublicUser(fresh) } }
}

/** DELETE /api/study/srs —— 恢复默认 */
export function resetSrs({ user }) {
  requireVip(user, '自定义记忆曲线')
  db.prepare('UPDATE users SET srs = NULL WHERE id = ?').run(user.id)
  const fresh = rawUser(user.id)
  return { status: 200, body: { ...srsPayload(fresh), user: toPublicUser(fresh) } }
}

/* ── 站主：发码 / 送会员 ─────────────────────────────────────── */

const asInt = (v, def) => {
  const n = Math.floor(Number(v))
  return Number.isFinite(n) ? n : def
}

/** GET /api/admin/vip/codes */
export function listCodes({ user }) {
  requireAdmin(user)
  const rows = db
    .prepare(
      `SELECT c.*, (SELECT COUNT(*) FROM vip_logs l WHERE l.code = c.code AND l.action='redeem') AS redeems
         FROM vip_codes c ORDER BY c.created_at DESC LIMIT 200`
    )
    .all()
    .map((r) => ({
      code: r.code,
      display: formatCode(r.code),
      days: r.days,
      maxUses: r.max_uses,
      usedCount: r.used_count,
      redeems: r.redeems,
      note: r.note ?? '',
      disabled: r.disabled === 1,
      createdAt: r.created_at,
      expiresAt: r.expires_at ?? null,
    }))
  const vips = db
    .prepare('SELECT COUNT(*) AS n FROM users WHERE vip_until IS NOT NULL AND vip_until > ?')
    .get(nowIso())?.n ?? 0
  return { status: 200, body: { codes: rows, activeVips: vips } }
}

/** POST /api/admin/vip/codes { days, count, maxUses, expiresAt, note } */
export function createCodes({ user, body }) {
  requireAdmin(user)
  const days = Math.min(3650, Math.max(1, asInt(body.days, 30)))
  const count = Math.min(200, Math.max(1, asInt(body.count, 1)))
  const maxUses = Math.min(1000, Math.max(1, asInt(body.maxUses, 1)))
  const note = String(body.note ?? '').slice(0, 200) || null
  let expiresAt = null
  if (body.expiresAt) {
    const t = Date.parse(body.expiresAt)
    if (Number.isFinite(t)) expiresAt = new Date(t).toISOString()
  }

  const ts = nowIso()
  const created = []
  const insert = db.prepare(
    `INSERT INTO vip_codes (code, days, max_uses, note, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
  db.exec('BEGIN')
  try {
    for (let i = 0; i < count; i++) {
      // 撞码概率极低（32^12），但撞上了就重抽 —— 主键冲突会让整批回滚
      let code = makeCode()
      let guard = 0
      while (db.prepare('SELECT 1 FROM vip_codes WHERE code = ?').get(code)) {
        code = makeCode()
        if (++guard > 10) throw new HttpError(500, 'CODE_GEN_FAILED', '生成兑换码失败')
      }
      insert.run(code, days, maxUses, note, user.id, ts, expiresAt)
      created.push(formatCode(code))
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return { status: 200, body: { codes: created, days, maxUses } }
}

/** POST /api/admin/vip/codes/disable { code } */
export function disableCode({ user, body }) {
  requireAdmin(user)
  const code = normalizeCode(body.code)
  const info = db.prepare('UPDATE vip_codes SET disabled = 1 WHERE code = ?').run(code)
  if (info.changes === 0) throw new HttpError(404, 'NOT_FOUND', '没有这个兑换码')
  return { status: 200, body: { ok: true } }
}

/** POST /api/admin/vip/grant { username | userId, days, note } */
export function grant({ user, body }) {
  requireAdmin(user)
  const days = Math.min(3650, Math.max(1, asInt(body.days, 30)))
  const target = body.userId
    ? db.prepare('SELECT * FROM users WHERE id = ?').get(Number(body.userId))
    : db.prepare('SELECT * FROM users WHERE username = ?').get(String(body.username ?? '').trim())
  if (!target) throw new HttpError(404, 'NOT_FOUND', '没有这个用户')

  const base = isVip(target) ? Date.parse(target.vip_until) : Date.now()
  const until = new Date(base + days * DAY).toISOString()
  const ts = nowIso()
  db.prepare('UPDATE users SET vip_until = ?, vip_source = ? WHERE id = ?').run(
    until,
    `grant:${user.username}`,
    target.id
  )
  db.prepare(
    `INSERT INTO vip_logs (user_id, code, days, action, note, created_at)
     VALUES (?, NULL, ?, 'grant', ?, ?)`
  ).run(target.id, days, String(body.note ?? '').slice(0, 200) || `站主 ${user.username} 赠送`, ts)

  return { status: 200, body: { user: toPublicUser(rawUser(target.id)) } }
}

/* ── 站主：会员名册 / 收回 ───────────────────────────────────── */

const DAY_MS = 86_400_000

/** LIKE 的转义：用户输入里的 % _ 要当普通字符，不能当通配符 */
const likePattern = (q) => `%${String(q).replace(/[%_]/g, (c) => `\\${c}`)}%`

/**
 * GET /api/admin/vip/users?q=&state=active|expired|free&limit=
 *
 * 会员面板只显示"有几个会员"，这里才是名册：谁、到哪天、还剩几天、从哪来的。
 * state 的三种口径互斥，直接对应界面上那三个筛选按钮。
 */
export function listVipUsers({ user, url }) {
  requireAdmin(user)
  const q = String(url.searchParams.get('q') ?? '').trim()
  const state = String(url.searchParams.get('state') ?? '')
  const limit = Math.min(500, Math.max(1, asInt(url.searchParams.get('limit'), 200)))
  const now = nowIso()

  const where = []
  const params = []
  if (q) {
    where.push(`(u.username LIKE ? ESCAPE '\\' OR COALESCE(u.display_name, '') LIKE ? ESCAPE '\\')`)
    params.push(likePattern(q), likePattern(q))
  }
  if (state === 'active') {
    where.push('u.vip_until IS NOT NULL AND u.vip_until > ?')
    params.push(now)
  } else if (state === 'expired') {
    where.push('u.vip_until IS NOT NULL AND u.vip_until <= ?')
    params.push(now)
  } else if (state === 'free') {
    where.push('u.vip_until IS NULL')
  }

  const rows = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.avatar, u.vip_until, u.vip_source, u.created_at,
              (SELECT COUNT(*) FROM vip_logs l WHERE l.user_id = u.id) AS log_count
         FROM users u
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY (u.vip_until IS NULL), u.vip_until DESC, u.id DESC
        LIMIT ?`
    )
    .all(...params, limit)

  const one = (sql, ...args) => Number(db.prepare(sql).get(...args)?.n ?? 0)
  const soon = new Date(Date.now() + 7 * DAY_MS).toISOString()
  const stats = {
    active: one('SELECT COUNT(*) AS n FROM users WHERE vip_until IS NOT NULL AND vip_until > ?', now),
    expiring: one(
      'SELECT COUNT(*) AS n FROM users WHERE vip_until IS NOT NULL AND vip_until > ? AND vip_until <= ?',
      now,
      soon
    ),
    expired: one('SELECT COUNT(*) AS n FROM users WHERE vip_until IS NOT NULL AND vip_until <= ?', now),
    free: one('SELECT COUNT(*) AS n FROM users WHERE vip_until IS NULL'),
    /* 还能用的码（没作废、没用完）与它们剩余次数之和 —— 后台一眼看出"手上还有几张牌" */
    activeCodes: one('SELECT COUNT(*) AS n FROM vip_codes WHERE disabled = 0 AND used_count < max_uses'),
    unusedCodeUses: one(
      'SELECT COALESCE(SUM(max_uses - used_count), 0) AS n FROM vip_codes WHERE disabled = 0 AND used_count < max_uses'
    ),
  }

  return {
    status: 200,
    body: {
      items: rows.map((r) => {
        const active = Boolean(r.vip_until) && Date.parse(r.vip_until) > Date.now()
        return {
          id: r.id,
          username: r.username,
          displayName: r.display_name || r.username,
          avatar: r.avatar ?? '',
          active,
          vipUntil: r.vip_until ?? null,
          daysLeft: active ? vipDaysLeft(r) : 0,
          source: active ? (r.vip_source ?? '') : '',
          logCount: Number(r.log_count ?? 0),
          createdAt: r.created_at,
        }
      }),
      stats,
    },
  }
}

/**
 * POST /api/admin/vip/revoke { userId, note? } —— 收回会员（清空到期时间）。
 *
 * 为什么不是"减几天"：vip_until 是唯一事实，减天数要处理"已经过期"的边界，
 * 直接清空更干脆；流水里记 -N 天，能看出收回了多少。
 */
export function revoke({ user, body }) {
  requireAdmin(user)
  const id = Number(body.userId)
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'NOT_FOUND', '没有这个用户')
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id)
  if (!target) throw new HttpError(404, 'NOT_FOUND', '没有这个用户')
  if (!target.vip_until) throw badRequest('这个账号本来就不是会员', 'NOT_VIP')

  const removed = vipDaysLeft(target)
  const ts = nowIso()
  db.prepare('UPDATE users SET vip_until = NULL, vip_source = NULL WHERE id = ?').run(id)
  db.prepare(
    `INSERT INTO vip_logs (user_id, code, days, action, note, created_at)
     VALUES (?, NULL, ?, 'revoke', ?, ?)`
  ).run(id, -Math.max(0, removed), String(body.note ?? '').slice(0, 200) || `站主 ${user.username} 收回`, ts)

  return { status: 200, body: { user: toPublicUser(rawUser(id)), removedDays: removed } }
}
