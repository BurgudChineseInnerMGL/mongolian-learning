/**
 * 用户详细资料 + 个人学习记录。
 *   PATCH /api/users/me              改资料（昵称/邮箱/简介/头像/每日任务量）
 *   GET   /api/users/me/stats        个人记录汇总（单词本、词条、打卡天数、连击…）
 *   GET   /api/users/me/records      按天的学习记录列表
 *   PUT   /api/users/me/records/:day 写/改某一天的记录
 */
import { db, mergeSettings, nowIso, toPublicUser, toRecord } from '../db.mjs'
import { badRequest, HttpError } from '../http.mjs'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 头像文件目录：backend/data/avatars（跟着数据库放一起） */
const AVATAR_DIR = fileURLToPath(new URL('../../data/avatars/', import.meta.url))
const AVATAR_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}
/** 上传体积上限。注意 readJson 的请求体上限是 1MB，而 base64 会膨胀约 1.37 倍 ——
 *  所以这里留出余量取 700KB；前端还会先把图片压到 256px，正常只有几十 KB。 */
const MAX_AVATAR_BYTES = 700 * 1024
/** 横幅上限更宽松：前端会先裁成宽幅再压到 1600px 宽，但原始照片允许到 10MB，
 *  由前端在选文件时就拦截（见 MainView 的 onBannerFile）。后端这里再兜底一次。 */
const MAX_BANNER_BYTES = 10 * 1024 * 1024
/** 页面背景同横幅：前端压到 1920px 宽后上传，原始照片允许到 10MB。 */
const MAX_BACKGROUND_BYTES = 10 * 1024 * 1024

const MAX_NAME = 24
const MAX_EMAIL = 120
const MAX_BIO = 300
const MAX_DAILY = 200
/** 头像上传冷却：每分钟只能换一次（服务端强制，前端倒计时只是提示） */
const AVATAR_COOLDOWN_MS = 60_000
/** 允许的题型（背单词计划里的开关，白名单式过滤） */
const MODES = new Set(['card', 'choice', 'spell', 'cloze'])
const MAX_MINUTES = 1440
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

const asText = (v) => (typeof v === 'string' ? v : '')
const isoDay = (d) => d.toISOString().slice(0, 10)

/** PATCH /api/users/me */
export function updateMe({ user, body }) {
  const sets = []
  const args = []

  const put = (column, value) => {
    sets.push(`${column} = ?`)
    args.push(value)
  }

  if (body.displayName !== undefined) {
    const name = asText(body.displayName).trim().slice(0, MAX_NAME)
    put('display_name', name || null)
  }
  if (body.email !== undefined) {
    const email = asText(body.email).trim().slice(0, MAX_EMAIL)
    // 空字符串 = 清空；否则必须像个邮箱
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw badRequest('邮箱格式看起来不对', 'INVALID_EMAIL')
    }
    put('email', email || null)
  }
  if (body.bio !== undefined) {
    put('bio', asText(body.bio).slice(0, MAX_BIO) || null)
  }
  if (body.avatar !== undefined) {
    /* 头像冷却：每分钟只能换一次。在**服务端**判，前端倒计时只是提示 ——
       否则刷新页面/直接打接口就能绕过。上传文件走的是同一套规则。 */
    assertAvatarCooldown(user)
    // 只存一个短字符串（emoji、单字、或图片地址都行）
    put('avatar', asText(body.avatar).slice(0, 300) || null)
    put('avatar_updated_at', nowIso())
  }
  /* 自定义页面背景：传 null / '' = 恢复默认渐变底。
     只接受我们自己上传接口发出的地址（前缀 g），避免被塞进外链或任意字符串。 */
  if (body.background !== undefined) {
    const value = asText(body.background).trim().slice(0, 300)
    if (value && !/^\/api\/avatars\/[ubg]\d+-\d+\.(png|jpg|jpeg|webp|gif)$/.test(value)) {
      throw badRequest('background 只能是上传返回的图片地址', 'INVALID_BACKGROUND')
    }
    put('background', value || null)
    put('background_updated_at', nowIso())
  }

  for (const [key, column] of [
    ['dailyNew', 'daily_new'],
    ['dailyReview', 'daily_review'],
    ['reviewLimit', 'review_limit'],
  ]) {
    if (body[key] === undefined) continue
    const value = Number(body[key])
    if (!Number.isInteger(value) || value < 0 || value > MAX_DAILY) {
      throw badRequest(`${key} 需要是 0–${MAX_DAILY} 的整数`, 'INVALID_SETTING')
    }
    put(column, value)
  }

  // 出题顺序：到期优先 / 随机出现
  if (body.orderMode !== undefined) {
    const mode = asText(body.orderMode)
    if (mode !== 'smart' && mode !== 'random') {
      throw badRequest('orderMode 只能是 smart / random', 'INVALID_SETTING')
    }
    put('order_mode', mode)
  }

  // 启用的题型：只收白名单里的；一个都不剩就退回复习卡，避免出现空题型
  if (body.modes !== undefined) {
    const raw = Array.isArray(body.modes) ? body.modes : String(body.modes).split(',')
    const list = raw.map((m) => asText(m)).filter((m) => MODES.has(m))
    put('modes', (list.length ? list : ['card']).join(','))
  }

  // 是否把已掌握的词混进来（重复背诵用）
  if (body.mixMastered !== undefined) {
    put('mix_mastered', body.mixMastered ? 1 : 0)
  }

  /* 本轮答错的词是否自动排回队尾再考一遍（P4.18）。
     默认开；关掉就是"一轮只过一遍"，错词留到结束页再单独练。 */
  if (body.recycleWrong !== undefined) {
    put('recycle_wrong', body.recycleWrong ? 1 : 0)
  }

  // 显示类偏好（界面缩放 / 横幅高度 / 查词偏好）—— 合并进已有的 settings，再整体存回
  if (body.settings !== undefined) {
    const merged = mergeSettings(user.settings, body.settings)
    put('settings', JSON.stringify(merged))
  }

  if (sets.length > 0) {
    args.push(user.id)
    db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...args)
  }

  return { status: 200, body: { user: toPublicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)) } }
}

/** 头像/横幅的冷却检查（同一套规则：每分钟一次） */
function assertUploadCooldown(user, kind) {
  const column = kind === 'banner' ? 'banner_updated_at' : 'avatar_updated_at'
  const last = Date.parse(user[column] ?? '')
  if (!Number.isFinite(last)) return
  const waited = Date.now() - last
  if (waited < AVATAR_COOLDOWN_MS) {
    const left = Math.ceil((AVATAR_COOLDOWN_MS - waited) / 1000)
    const what = kind === 'banner' ? '横幅' : '头像'
    throw new HttpError(429, 'AVATAR_COOLDOWN', `${what}每分钟只能换一次，还需等待 ${left} 秒`)
  }
}

/** 改头像字符串时的冷却（沿用旧名字，语义不变） */
function assertAvatarCooldown(user) {
  assertUploadCooldown(user, 'avatar')
}

/**
 * 上传图片的公共实现（头像 / 个人页横幅 / 页面背景共用）：
 *   kind=avatar     → users.avatar / avatar_updated_at，前缀 u，700KB，有冷却
 *   kind=banner     → users.banner / banner_updated_at，前缀 b，10MB，有冷却
 *   kind=background → users.background / background_updated_at，前缀 g，10MB，无冷却
 */
function uploadImage(user, body, kind) {
  const dataUrl = asText(body.dataUrl)
  const matched = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
  if (!matched) throw badRequest('只支持 png / jpeg / webp / gif 图片', 'INVALID_IMAGE')

  const buffer = Buffer.from(matched[2] ?? '', 'base64')
  if (buffer.length === 0) throw badRequest('图片内容为空', 'INVALID_IMAGE')
  const maxBytes =
    kind === 'banner' ? MAX_BANNER_BYTES : kind === 'background' ? MAX_BACKGROUND_BYTES : MAX_AVATAR_BYTES
  if (buffer.length > maxBytes) {
    const limit = kind === 'avatar' ? '700KB' : '10MB'
    throw badRequest(`图片太大（上限 ${limit}）`, 'IMAGE_TOO_LARGE')
  }

  // 背景是装饰、不占身份展示位，不做冷却；头像/横幅沿用每分钟一次
  if (kind !== 'background') assertUploadCooldown(user, kind)

  const ext = matched[1] === 'jpeg' ? 'jpg' : matched[1]
  const prefix = kind === 'banner' ? 'b' : kind === 'background' ? 'g' : 'u'
  const name = `${prefix}${user.id}-${Date.now()}.${ext}`
  mkdirSync(AVATAR_DIR, { recursive: true })
  writeFileSync(join(AVATAR_DIR, name), buffer)

  const column = kind === 'banner' ? 'banner' : kind === 'background' ? 'background' : 'avatar'
  const stampColumn = `${column}_updated_at`
  const value = `/api/avatars/${name}`
  db.prepare(`UPDATE users SET ${column} = ?, ${stampColumn} = ? WHERE id = ?`).run(
    value,
    nowIso(),
    user.id
  )
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)
  return { status: 200, body: { user: toPublicUser(row), url: value } }
}

/** POST /api/users/me/avatar */
export function uploadAvatar({ user, body }) {
  return uploadImage(user, body, 'avatar')
}

/** POST /api/users/me/banner —— 个人页横幅 */
export function uploadBanner({ user, body }) {
  return uploadImage(user, body, 'banner')
}

/** POST /api/users/me/background —— 整屏页面背景（自己换的那张） */
export function uploadBackground({ user, body }) {
  return uploadImage(user, body, 'background')
}

/** GET /api/avatars/:name —— 返回头像图片原始字节（不走 JSON） */
export function getAvatar({ url }) {
  const name = decodeURIComponent(String(url.pathname).split('/').pop() ?? '')
  // 只认我们自己生成的文件名：彻底杜绝 ../ 之类的路径穿越（u=头像 b=横幅 g=页面背景）
  if (!/^[ubg]\d+-\d+\.(png|jpg|jpeg|webp|gif)$/.test(name)) {
    throw new HttpError(404, 'NOT_FOUND', '没有这张头像')
  }
  const file = join(AVATAR_DIR, name)
  if (!existsSync(file)) throw new HttpError(404, 'NOT_FOUND', '没有这张头像')
  const ext = name.split('.').pop() ?? 'png'
  return { status: 200, raw: readFileSync(file), contentType: AVATAR_MIME[ext] ?? 'application/octet-stream' }
}

/** 连击天数：从今天（今天没记就从昨天）往前数连续有记录的天数 */function computeStreak(days) {
  if (days.length === 0) return 0
  const set = new Set(days)
  const cursor = new Date()
  if (!set.has(isoDay(cursor))) cursor.setUTCDate(cursor.getUTCDate() - 1)
  let streak = 0
  while (set.has(isoDay(cursor))) {
    streak += 1
    cursor.setUTCDate(cursor.getUTCDate() - 1)
  }
  return streak
}

/** GET /api/users/me/stats */
export function stats({ user }) {
  const one = (sql, ...params) => db.prepare(sql).get(...params)

  const books = one('SELECT COUNT(*) AS n FROM wordbooks WHERE user_id = ?', user.id)?.n ?? 0
  const entries = one(
    `SELECT COUNT(*) AS n FROM wordbook_entries e
       JOIN wordbooks b ON b.id = e.wordbook_id
      WHERE b.user_id = ?`,
    user.id
  )?.n ?? 0
  const notes = one(
    `SELECT COUNT(*) AS n FROM wordbook_entries e
       JOIN wordbooks b ON b.id = e.wordbook_id
      WHERE b.user_id = ? AND TRIM(COALESCE(e.note, '')) <> ''`,
    user.id
  )?.n ?? 0

  const totals = one(
    `SELECT COUNT(*) AS days,
            COALESCE(SUM(new_count), 0)    AS newCount,
            COALESCE(SUM(review_count), 0) AS reviewCount,
            COALESCE(SUM(minutes), 0)      AS minutes,
            COALESCE(SUM(seconds), 0)      AS seconds
       FROM study_records WHERE user_id = ?`,
    user.id
  ) ?? { days: 0, newCount: 0, reviewCount: 0, minutes: 0, seconds: 0 }

  /* 错词本里还有几个词（P4.18）—— 学习面板要显示这个数字，
     顺手放在 stats 里，省得前端为了一个红点多打一次接口 */
  const weakCount = one(
    `SELECT COUNT(*) AS n FROM wordbook_entries e
       JOIN wordbooks b ON b.id = e.wordbook_id
      WHERE b.user_id = ? AND e.weak = 1`,
    user.id
  )?.n ?? 0

  const days = db
    .prepare('SELECT day FROM study_records WHERE user_id = ? ORDER BY day DESC LIMIT 400')
    .all(user.id)
    .map((r) => r.day)

  const recent = db
    .prepare('SELECT * FROM study_records WHERE user_id = ? ORDER BY day DESC LIMIT 14')
    .all(user.id)
    .map(toRecord)

  const todayKey = isoDay(new Date())
  const todayRecord = recent.find((r) => r.day === todayKey) ?? null

  return {
    status: 200,
    body: {
      stats: {
        books,
        entries,
        notes,
        studyDays: totals.days ?? 0,
        totalNew: totals.newCount ?? 0,
        totalReview: totals.reviewCount ?? 0,
        totalMinutes: totals.minutes ?? 0,
        /* 自动计时的精确秒数（背诵弹窗累计）。界面显示"3 小时 20 分"时用它，
           别用 totalMinutes 反推 —— 手动填过的分钟数不含在其中 */
        totalSeconds: totals.seconds ?? 0,
        weakCount,
        streak: computeStreak(days),
        today: todayRecord,
        dailyNew: user.daily_new,
        dailyReview: user.daily_review,
      },
      recent,
    },
  }
}

/** GET /api/users/me/records?limit=30 */
export function listRecords({ user, url }) {
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 30, 1), 180)
  const items = db
    .prepare('SELECT * FROM study_records WHERE user_id = ? ORDER BY day DESC LIMIT ?')
    .all(user.id, limit)
    .map(toRecord)
  return { status: 200, body: { items } }
}

/** PUT /api/users/me/records/:day —— 同一天再写就是覆盖 */
export function upsertRecord({ user, params, body }) {
  const day = String(params.day ?? '')
  if (!DAY_RE.test(day)) throw badRequest('日期格式应为 YYYY-MM-DD', 'INVALID_DAY')
  // 光看位数不够：2026-13-99 也符合 \d{4}-\d{2}-\d{2}。
  // 解析后再原样回写，能同时挡掉非法月份/天（含 2026-02-31 这种会被自动进位的）。
  const parsed = new Date(`${day}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) {
    throw badRequest('这个日期不存在', 'INVALID_DAY')
  }

  const num = (key, max) => {
    if (body[key] === undefined) return 0
    const v = Number(body[key])
    if (!Number.isInteger(v) || v < 0 || v > max) {
      throw badRequest(`${key} 需要是 0–${max} 的整数`, 'INVALID_RECORD')
    }
    return v
  }

  const newCount = num('newCount', 9999)
  const reviewCount = num('reviewCount', 9999)
  const minutes = num('minutes', MAX_MINUTES)
  const note = asText(body.note).slice(0, 500)

  /* 手填记录时把 seconds 也对齐成 minutes × 60：
     否则自动计时那边还在按旧的秒数边界进位，会多进或少进一分钟。 */
  db.prepare(
    `INSERT INTO study_records (user_id, day, new_count, review_count, minutes, seconds, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, day) DO UPDATE SET
       new_count = excluded.new_count,
       review_count = excluded.review_count,
       minutes = excluded.minutes,
       seconds = excluded.seconds,
       note = excluded.note,
       updated_at = excluded.updated_at`
  ).run(user.id, day, newCount, reviewCount, minutes, minutes * 60, note || null, nowIso(), nowIso())

  const row = db.prepare('SELECT * FROM study_records WHERE user_id = ? AND day = ?').get(user.id, day)
  return { status: 200, body: { record: toRecord(row) } }
}
