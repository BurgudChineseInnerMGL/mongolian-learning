/**
 * 背单词：取今天要复习的队列 + 提交一次复习结果 + 计时 + 错词本。
 *
 *   GET  /api/study/queue?limit=20&scope=weak   今天要背的词（scope=weak 只出错词）
 *   POST /api/study/review           {entryId, grade, seconds?} —— grade: again | good | easy
 *   POST /api/study/time             {seconds}   只累计时长（中途关掉弹窗时补报）
 *   GET  /api/study/weak             错词清单（错得多的 / 最近错的排前面）
 *   POST /api/study/weak/book        生成（或增量更新）「错词本」
 *   POST /api/study/weak/:id/clear   把一个词移出错词本
 *
 * 调度是 SM-2 的简化版：
 *   again → 1 天后重来，reps 归零，ease 降 0.2（最低 1.3）
 *   good  → 间隔 1 天 → 3 天 → 上次间隔 × ease
 *   easy  → 同 good 但 ease +0.15（最高 3.2），间隔再乘 1.3
 *
 * 错词本的进出规则（wordbook_entries.weak）：
 *   答 again  → 进本，同时记下 wrong_at
 *   答 easy   → 立刻出本
 *   答 good   → 连对 2 次（reps ≥ 2）才出本
 *   连续答对次数直接复用 reps —— 它本来就是「again 归零、答对 +1」，
 *   正好是我们要的口径，不必再加一列。
 */
import { db, nowIso, today, toEntry, toRecord, parseExtras, isVip, parseSrs } from '../db.mjs'
import { nextSchedule } from '../lib/srs.mjs'
import { badRequest, HttpError } from '../http.mjs'
import { MAX_BOOKS, MAX_ENTRIES } from './wordbooks.mjs'

const DAY = 86400_000
const GRADES = new Set(['again', 'good', 'easy'])
/** 单次上报的时长上限（30 分钟）—— 防"弹窗挂了一夜"这种离谱值 */
const MAX_SECONDS_PER_CALL = 30 * 60
/** 一天最多自动累计 6 小时，再多就不是学习时长了 */
const MAX_AUTO_SECONDS_PER_DAY = 6 * 3600

const iso = (ms) => new Date(ms).toISOString()

/** 取词条并确认属于当前用户 */
function ownEntry(userId, entryId) {
  const row = db
    .prepare(
      `SELECT e.*, b.name AS book_name
         FROM wordbook_entries e
         JOIN wordbooks b ON b.id = e.wordbook_id
        WHERE e.id = ? AND b.user_id = ?`
    )
    .get(Number(entryId), userId)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '词条不存在')
  return row
}

/* ── 计时 ────────────────────────────────────────────────────────
   seconds 是精确值，minutes 是展示口径：每满 60 秒才进 1 分钟。
   比较 floor(before/60) 与 floor(after/60) 的差值再加到 minutes，
   这样"59 秒 + 59 秒"会正确变成 1 分钟，而不是永远 0。 */
function addSeconds(userId, rawSeconds) {
  const seconds = Math.floor(Number(rawSeconds) || 0)
  if (seconds <= 0) return null
  const day = today()
  const row = db
    .prepare('SELECT minutes, seconds FROM study_records WHERE user_id = ? AND day = ?')
    .get(userId, day)
  const before = row?.seconds ?? 0
  const room = Math.max(0, Math.min(seconds, MAX_AUTO_SECONDS_PER_DAY - before))
  if (room <= 0) return null

  const after = before + room
  const deltaMin = Math.floor(after / 60) - Math.floor(before / 60)
  const ts = nowIso()
  db.prepare(
    `INSERT INTO study_records (user_id, day, new_count, review_count, minutes, seconds, note, created_at, updated_at)
     VALUES (?, ?, 0, 0, ?, ?, NULL, ?, ?)
     ON CONFLICT(user_id, day) DO UPDATE SET
       minutes    = minutes + ?,
       seconds    = seconds + ?,
       updated_at = excluded.updated_at`
  ).run(userId, day, deltaMin, after, ts, ts, deltaMin, room)

  return db.prepare('SELECT * FROM study_records WHERE user_id = ? AND day = ?').get(userId, day)
}

function weakTotalOf(userId) {
  return (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM wordbook_entries e
           JOIN wordbooks b ON b.id = e.wordbook_id
          WHERE b.user_id = ? AND e.weak = 1`
      )
      .get(userId)?.n ?? 0
  )
}

/** 释义干扰项池：从本用户所有词条里抽（同题的答案由前端比对） */
function meaningPool(userId) {
  return db
    .prepare(
      `SELECT DISTINCT e.meaning AS m FROM wordbook_entries e
         JOIN wordbooks b ON b.id = e.wordbook_id
        WHERE b.user_id = ? AND TRIM(COALESCE(e.meaning, '')) <> ''`
    )
    .all(userId)
    .map((r) => String(r.m).trim())
}

const shuffle = (arr) => {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/**
 * 例句填空的空位。
 *
 * 用蒙古文省略号（U+1801）而不是 ＿＿＿：它在蒙文码位区间里，
 * 竖排渲染时不会把前后的词切成两截（换成下划线会把 MnText 的 run 打断，
 * 一句话被拆成好几列横竖混排）。三个一组，长度固定，不泄露词长。
 */
const BLANK = '\u1801\u1801\u1801'

const escapeRe = (ch) => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * "同一个词"的匹配正则：
 *   · 词里的空白 → 可有可无的任意空白（例句里可能是 NNBSP、普通空格、或紧贴）
 *   · 连写符（FVS/MVS/ZWJ/ZWNJ）→ 可有可无（只影响字形，不影响字母）
 *   · 前后不许再紧邻蒙文字母 —— 否则 ᠠᠵᠢᠯ 会把 ᠠᠵᠢᠯᠴᠢ 里的前半截挖掉
 */
function wordRegex(word) {
  const body = [...word]
    .map((ch) => {
      if (/[\s\u202F\u00A0]/.test(ch)) return '[\\s\\u202F\\u00A0]*'
      if (/[\u180B-\u180E\u200C\u200D]/.test(ch)) return '[\\u180B-\\u180E\\u200C\\u200D]?'
      return escapeRe(ch)
    })
    .join('')
  return `(?<![\\u1800-\\u18AF])${body}(?![\\u1800-\\u18AF])`
}

/** 句子里这个词的原样写法（保留例句自己的空格/连写符） */
function matchWord(text, source) {
  const m = String(text ?? '').match(new RegExp(source, 'u'))
  return m ? m[0] : ''
}

/**
 * 挑一句当填空题。
 *
 * 以前是 `note.includes(text)` 直接拿整段笔记替换 —— 两个问题：
 *   ① 笔记里通常根本没有这个蒙文词（导入时写的是「西里尔：xxx / 来源：…」），
 *      所以填空题几乎永远出不来；
 *   ② note 是整段，挖空后是一大段文字，读不下去。
 * 现在优先用**例句**（extras.examples[].mn），其次才是笔记里有这个词的那些行；
 * 同一类里取最短的，题干越短越像一道题。
 */
function pickCloze(row) {
  const word = String(row.text ?? '').trim()
  if (!word) return { cloze: '', clozeAnswer: '' }
  const source = wordRegex(word)
  const cands = []

  const push = (text, from) => {
    const t = String(text ?? '').trim()
    if (!t || t.length > 160) return
    const hit = matchWord(t, source)
    if (hit) cands.push({ text: t, surface: hit, from })
  }

  for (const ex of parseExtras(row.extras).examples) push(ex?.mn, 'example')
  // 笔记里也可能有用户自己写的例句；「西里尔：」「来源：」这类元信息不算
  for (const line of String(row.note ?? '').split(/[\n\r]+/)) {
    if (/^(西里尔|来源)\s*[:：]/.test(line.trim())) continue
    push(line, 'note')
  }

  if (cands.length === 0) return { cloze: '', clozeAnswer: '' }
  cands.sort((a, b) =>
    a.from === b.from ? a.text.length - b.text.length : a.from === 'example' ? -1 : 1
  )
  const best = cands[0]
  // 同一句里出现两次就一起挖掉 —— 只挖第一个，第二个会把答案直接写给用户看
  const cloze = best.text.replace(new RegExp(source, 'gu'), BLANK)
  return { cloze, clozeAnswer: best.surface }
}

/** 词条 + 干扰项 + 填空题干 */
function decorate(row, pool) {
  const answer = String(row.meaning ?? '').trim()
  const others = shuffle(pool.filter((m) => m !== answer)).slice(0, 3)
  return {
    ...toEntry(row),
    options: answer ? shuffle([answer, ...others]) : [],
    ...pickCloze(row),
  }
}

/**
 * GET /api/study/queue —— 按计划发词：已学过的按记忆曲线排序 + 新词按每日上限
 *   scope=weak：只出错词，不受每日额度限制（专项练习），仍正常累加今日记录
 */
export function queue({ user, url }) {
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 200)
  const scope = url.searchParams.get('scope') === 'weak' ? 'weak' : 'all'
  const day = today()

  const dailyNew = user.daily_new ?? 10
  const dailyReview = user.daily_review ?? 20
  /** 出题顺序：smart 按记忆曲线排（最该复习的在前）| random 随机出现 */
  const orderMode = user.order_mode === 'random' ? 'random' : 'smart'
  /** 是否把已掌握的词混进来（重复背诵） */
  const mixMastered = Boolean(user.mix_mastered)

  const pool = meaningPool(user.id)
  const weakTotal = weakTotalOf(user.id)

  /* ── 专项：错词 ─────────────────────────────────────────────────
     不走"每日额度"——这是用户主动点的补课；但每次提交照样算复习，
     所以今日记录 / 连续打卡不会漏。 */
  if (scope === 'weak') {
    const rows =
      weakTotal > 0
        ? db
            .prepare(
              `SELECT e.*, b.name AS book_name
                 FROM wordbook_entries e JOIN wordbooks b ON b.id = e.wordbook_id
                WHERE b.user_id = ? AND e.weak = 1
                ORDER BY e.lapses DESC, COALESCE(e.wrong_at, '') DESC
                LIMIT ?`
            )
            .all(user.id, limit)
        : []
    return {
      status: 200,
      body: {
        items: rows.map((r) => decorate(r, pool)),
        remaining: weakTotal,
        plan: { scope: 'weak', weakTotal, dailyNew, dailyReview },
      },
    }
  }

  // 今天已经背了多少（真实复习行为写进 study_records 的）
  const done = db
    .prepare('SELECT new_count, review_count FROM study_records WHERE user_id = ? AND day = ?')
    .get(user.id, day)
  const doneNew = done?.new_count ?? 0
  const doneReview = done?.review_count ?? 0

  const countOf = (sql, ...params) => db.prepare(sql).get(...params)?.n ?? 0

  /* 已学过的词 —— **不按"到期"过滤**。
     背多少由计划（每日复习）决定，不由"到没到期"决定；
     记忆曲线只用来**排序**：due_at 最早的最该复习，排前面。 */
  const learnedTotal = countOf(
    `SELECT COUNT(*) AS n FROM wordbook_entries e JOIN wordbooks b ON b.id = e.wordbook_id
      WHERE b.user_id = ? AND e.last_reviewed_at IS NOT NULL`,
    user.id
  )

  /** 没背过的新词池 */
  const newTotal = countOf(
    `SELECT COUNT(*) AS n FROM wordbook_entries e JOIN wordbooks b ON b.id = e.wordbook_id
      WHERE b.user_id = ? AND e.last_reviewed_at IS NULL`,
    user.id
  )

  // 新词今天还能放几个：不能超过每日上限，且不能超过"今天还没背的额度"
  const newAllowance = Math.max(0, Math.min(dailyNew - doneNew, newTotal))

  // 旧词今天还能放几个：由「每日复习」决定（limit 是单次请求的天花板）
  const reviewRoom = Math.max(0, Math.min(dailyReview - doneReview, limit))

  const due =
    reviewRoom > 0
      ? db
          .prepare(
            `SELECT e.*, b.name AS book_name
               FROM wordbook_entries e JOIN wordbooks b ON b.id = e.wordbook_id
              WHERE b.user_id = ? AND e.last_reviewed_at IS NOT NULL
              ORDER BY COALESCE(e.due_at, ''), e.last_reviewed_at
              LIMIT ?`
          )
          .all(user.id, reviewRoom)
      : []

  const room = Math.max(0, limit - due.length)
  const fresh =
    room > 0 && newAllowance > 0
      ? db
          .prepare(
            `SELECT e.*, b.name AS book_name
               FROM wordbook_entries e JOIN wordbooks b ON b.id = e.wordbook_id
              WHERE b.user_id = ? AND e.last_reviewed_at IS NULL
              ORDER BY e.updated_at DESC
              LIMIT ?`
          )
          .all(user.id, Math.min(room, newAllowance))
      : []

  /* 已掌握的词（间隔 ≥ 21 天）：只在"重复背诵"打开时按 1/5 以内掺进来，
     用来做随机混编、避免只刷到期词。 */
  let mastered = []
  const masteredRoom = Math.max(
    0,
    Math.min(Math.floor(limit / 5), limit - due.length - fresh.length)
  )
  if (mixMastered && masteredRoom > 0) {
    mastered = db
      .prepare(
        `SELECT e.*, b.name AS book_name
           FROM wordbook_entries e JOIN wordbooks b ON b.id = e.wordbook_id
          WHERE b.user_id = ? AND e.last_reviewed_at IS NOT NULL
            AND COALESCE(e.interval_days, 0) >= 21
          ORDER BY RANDOM()
          LIMIT ?`
      )
      .all(user.id, masteredRoom)
  }

  /** 出题顺序：smart = 按记忆曲线（最该复习的在前）；random = 整队洗牌 */
  const merged = [...due, ...fresh, ...mastered]
  const ordered = orderMode === 'random' ? shuffle(merged) : merged

  return {
    status: 200,
    body: {
      items: ordered.map((r) => decorate(r, pool)),
      remaining: learnedTotal + Math.min(newAllowance, room),
      plan: {
        // 供界面显示「今日新词 3 / 25」这类进度
        scope: 'all',
        dailyNew,
        dailyReview,
        doneNew,
        doneReview,
        newAllowance,
        learnedTotal,
        dueTotal: learnedTotal, // 兼容旧字段名
        newTotal,
        // 计划本身（界面里可改）
        orderMode,
        mixMastered,
        masteredCount: mastered.length,
        weakTotal,
      },
    },
  }
}

/** 算下一次间隔（天）—— 参数从会员的「精细曲线」里取，非会员走默认值。
 *  公式在 lib/srs.mjs：DEFAULTS 下与老版本逐位相同，所以老用户升级后节奏不变。
 *  注意：非会员即便库里留着 srs（会员过期了），也不该继续生效 —— */
function schedule(row, grade, user) {
  const custom = isVip(user) ? parseSrs(user.srs) : null
  return nextSchedule(row, grade, custom)
}

/** 错词标记的下一个状态（规则见文件头） */
function nextWeakState(row, grade, repsAfter) {
  const wasWeak = row.weak === 1
  if (grade === 'again') return { weak: 1, wrongAt: nowIso() }
  if (grade === 'easy') return { weak: 0, wrongAt: row.wrong_at ?? null }
  // good：连对 2 次才出本；没进过本的词保持不在本里
  if (repsAfter >= 2) return { weak: 0, wrongAt: row.wrong_at ?? null }
  return { weak: wasWeak ? 1 : 0, wrongAt: row.wrong_at ?? null }
}

/** POST /api/study/review */
export function review({ user, body }) {
  const grade = String(body.grade ?? '')
  if (!GRADES.has(grade)) throw badRequest('grade 只能是 again / good / easy', 'INVALID_GRADE')

  const row = ownEntry(user.id, body.entryId)
  const next = schedule(row, grade, user)
  const weak = nextWeakState(row, grade, next.reps)
  const ts = nowIso()

  db.prepare(
    `UPDATE wordbook_entries
        SET reps = ?, lapses = ?, ease = ?, interval_days = ?, due_at = ?,
            last_reviewed_at = ?, updated_at = ?, weak = ?, wrong_at = ?
      WHERE id = ?`
  ).run(
    next.reps,
    next.lapses,
    next.ease,
    next.intervalDays,
    next.dueAt,
    ts,
    ts,
    weak.weak,
    weak.wrongAt,
    row.id
  )

  // 累加今天的记录：第一次复习算新词，之后算复习
  const day = today()
  const isNew = (row.last_reviewed_at ?? null) === null
  db.prepare(
    `INSERT INTO study_records (user_id, day, new_count, review_count, minutes, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, 0, NULL, ?, ?)
     ON CONFLICT(user_id, day) DO UPDATE SET
       new_count    = new_count + excluded.new_count,
       review_count = review_count + excluded.review_count,
       updated_at   = excluded.updated_at`
  ).run(user.id, day, isNew ? 1 : 0, isNew ? 0 : 1, ts, ts)

  // 这张卡花了多少秒（前端按「卡片出现 → 点下一张」计，单张上限 30 分钟）
  const withTime = addSeconds(user.id, Math.min(Number(body.seconds) || 0, MAX_SECONDS_PER_CALL))

  const updated = ownEntry(user.id, row.id)
  const record =
    withTime ??
    db.prepare('SELECT * FROM study_records WHERE user_id = ? AND day = ?').get(user.id, day)

  return {
    status: 200,
    body: {
      entry: toEntry(updated),
      nextDueAt: next.dueAt,
      intervalDays: next.intervalDays,
      weak: weak.weak === 1,
      weakTotal: weakTotalOf(user.id),
      today: toRecord(record),
    },
  }
}

/** POST /api/study/time —— 只报时长（一张卡都没提交就关掉弹窗时用） */
export function addTime({ user, body }) {
  const seconds = Math.min(Math.floor(Number(body?.seconds) || 0), MAX_SECONDS_PER_CALL)
  if (seconds <= 0) throw badRequest('seconds 需要是正整数', 'INVALID_SECONDS')
  const record = addSeconds(user.id, seconds)
  return {
    status: 200,
    body: { added: seconds, today: record ? toRecord(record) : null },
  }
}

/**
 * GET /api/study/weak —— 错词清单
 *   ?limit=200  ?minLapses=1  ?book=3（只看某本词库）
 * 排序：错得多的在前，同样多的按最近出错时间倒序。
 */
export function weakList({ user, url }) {
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 200, 1), 500)
  const minLapses = Math.max(1, Math.min(Number(url.searchParams.get('minLapses')) || 1, 50))
  const bookId = Number(url.searchParams.get('book')) || 0

  const rows = db
    .prepare(
      `SELECT e.*, b.name AS book_name
         FROM wordbook_entries e JOIN wordbooks b ON b.id = e.wordbook_id
        WHERE b.user_id = ? AND e.weak = 1 AND e.lapses >= ?
          ${bookId ? 'AND e.wordbook_id = ?' : ''}
        ORDER BY e.lapses DESC, COALESCE(e.wrong_at, '') DESC, e.updated_at DESC
        LIMIT ?`
    )
    .all(...(bookId ? [user.id, minLapses, bookId, limit] : [user.id, minLapses, limit]))

  const byBook = db
    .prepare(
      `SELECT b.id, b.name, COUNT(*) AS n
         FROM wordbook_entries e JOIN wordbooks b ON b.id = e.wordbook_id
        WHERE b.user_id = ? AND e.weak = 1
        GROUP BY b.id ORDER BY n DESC`
    )
    .all(user.id)

  return {
    status: 200,
    body: {
      items: rows.map((r) => ({ ...toEntry(r), wordbookName: r.book_name })),
      total: weakTotalOf(user.id),
      byBook,
    },
  }
}

const normText = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

/**
 * POST /api/study/weak/book —— 生成 / 增量更新「错词本」
 *
 * 幂等：认准 wordbooks.source = 'weak' 那一本，重复点只补新错的词，
 * 不会越点越多本；已在本里的词按**词形**去重。
 *
 * 拷贝的是内容（词形/读音/释义/笔记/标签/变形例句），**不拷记忆状态** ——
 * 错词本里的副本是独立的新词条，背它不会打乱原词库的复习进度。
 */
export function buildWeakBook({ user }) {
  const source = db
    .prepare("SELECT * FROM wordbooks WHERE user_id = ? AND source = 'weak' ORDER BY id LIMIT 1")
    .get(user.id)

  const weakRows = db
    .prepare(
      `SELECT e.* FROM wordbook_entries e JOIN wordbooks b ON b.id = e.wordbook_id
        WHERE b.user_id = ? AND e.weak = 1
        ORDER BY e.lapses DESC, COALESCE(e.wrong_at, '') DESC`
    )
    .all(user.id)

  if (weakRows.length === 0) throw badRequest('现在没有错词，错词本是空的', 'NO_WEAK_WORDS')

  let book = source
  if (!book) {
    const bookCount =
      db.prepare('SELECT COUNT(*) AS n FROM wordbooks WHERE user_id = ?').get(user.id)?.n ?? 0
    if (bookCount >= MAX_BOOKS) {
      throw badRequest(`最多 ${MAX_BOOKS} 个单词本，先删一本再生成错词本`, 'TOO_MANY_BOOKS')
    }
    const ts = nowIso()
    const info = db
      .prepare(
        `INSERT INTO wordbooks (user_id, name, description, source, created_at, updated_at)
         VALUES (?, ?, ?, 'weak', ?, ?)`
      )
      .run(
        user.id,
        '错词本',
        '按「背单词」里答错的词自动生成；答对两次后会自动从清单里消失，这里留一份底稿。',
        ts,
        ts
      )
    book = db.prepare('SELECT * FROM wordbooks WHERE id = ?').get(Number(info.lastInsertRowid))
  }

  const existingCount =
    db.prepare('SELECT COUNT(*) AS n FROM wordbook_entries WHERE wordbook_id = ?').get(book.id)?.n ?? 0
  const existing = new Set(
    db
      .prepare('SELECT text FROM wordbook_entries WHERE wordbook_id = ?')
      .all(book.id)
      .map((r) => normText(r.text))
  )

  let added = 0
  let full = false
  const ts = nowIso()
  const insert = db.prepare(
    `INSERT INTO wordbook_entries (wordbook_id, text, phonetic, meaning, note, tags, extras, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  for (const row of weakRows) {
    const key = normText(row.text)
    if (!key || existing.has(key)) continue
    if (existingCount + added >= MAX_ENTRIES) {
      full = true
      break
    }
    insert.run(
      book.id,
      row.text,
      row.phonetic ?? null,
      row.meaning ?? null,
      row.note ?? null,
      row.tags ?? null,
      row.extras ?? null,
      ts,
      ts
    )
    existing.add(key)
    added += 1
  }

  if (added > 0) {
    db.prepare('UPDATE wordbooks SET updated_at = ? WHERE id = ?').run(ts, book.id)
  }

  return {
    status: 200,
    body: {
      bookId: book.id,
      bookName: book.name,
      created: !source,
      added,
      total: existingCount + added,
      weakTotal: weakRows.length,
      full,
    },
  }
}

/** POST /api/study/weak/:id/clear —— 手动把一个词移出错词本（不动记忆曲线） */
export function clearWeak({ user, params }) {
  const row = ownEntry(user.id, params.id)
  if (row.weak !== 1) return { status: 200, body: { cleared: false, weakTotal: weakTotalOf(user.id) } }
  db.prepare('UPDATE wordbook_entries SET weak = 0 WHERE id = ?').run(row.id)
  return { status: 200, body: { cleared: true, weakTotal: weakTotalOf(user.id) } }
}
