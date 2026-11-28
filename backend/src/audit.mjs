/**
 * 审计与存档（P4.28）
 *
 * 目标很朴素：出了事能查清楚 —— 谁在什么时候、从哪个 IP、访问了哪个地址和端口、
 * 用什么客户端、做了什么；投稿交上来的是什么原文、谁怎么审的。
 * 且**留存不少于 6 个月**，不能随手改掉删掉。
 *
 * 三条设计约束：
 *   1. 写日志绝不影响业务：任何异常都吞掉并打到 stderr，不往调用方抛。
 *   2. 日志本身不可改：表上有触发器（db.mjs），UPDATE 直接 ABORT；
 *      DELETE 只留给 purgeAudit()，且它要先把 audit_meta.purge 置 1。
 *   3. 能自证没被改：每条带 prev_hash + hash，串成哈希链。
 *      有人拿着 sqlite 客户端绕过触发器直接改文件，verifyChain() 也会指出来。
 *
 * 请求上下文用 AsyncLocalStorage 传递 —— 路由处理器不用层层接 req，
 * 直接调 archiveSubmission() 就能拿到 IP / 端口 / UA。
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { db } from './db.mjs'

/** 最短留存期（月）。环境变量只能往上调，调不到 6 以下。 */
export const MIN_RETAIN_MONTHS = 6
export const RETAIN_MONTHS = Math.max(MIN_RETAIN_MONTHS, Number(process.env.AUDIT_RETAIN_MONTHS) || MIN_RETAIN_MONTHS)

/** 链的起点：第一条日志的 prev_hash */
const GENESIS = '0'.repeat(64)

const als = new AsyncLocalStorage()

/* ══════════════════════════════════════════════════════════════
   请求上下文
   ══════════════════════════════════════════════════════════════ */

/** 在给定上下文里执行（server.mjs 用它包住 handler） */
export function runWithAuditContext(ctx, fn) {
  return als.run(ctx, fn)
}

export function auditContext() {
  return als.getStore() ?? null
}

/** 路由里补记"操作者"（登录接口在鉴权成功/失败时都能记上用户名，但不记密码） */
export function noteActor(actor) {
  const ctx = als.getStore()
  if (!ctx || !actor) return
  if (actor.id != null) ctx.actor = { id: actor.id, username: actor.username ?? null }
  else if (actor.username) ctx.actor = { id: null, username: String(actor.username) }
}

/** 路由里补记附件信息（会合并进 detail，最后存成 JSON） */
export function noteDetail(patch) {
  const ctx = als.getStore()
  if (!ctx || !patch) return
  ctx.detail = { ...(ctx.detail ?? {}), ...patch }
}

/**
 * 操作类型：把 /api/wordbooks/12/publish 收成 post.wordbook.publish。
 * 数字段（id）和分享码这类随机段都丢掉 —— 否则同一类操作会被拆成上千种。
 */
export function actionOf(method, pathname) {
  const segs = String(pathname)
    .replace(/^\/api\/?/, '')
    .split('/')
    .filter(Boolean)
  const kept = []
  for (const seg of segs) {
    if (/^\d+$/.test(seg)) continue
    // 分享码 / 十六进制 id：长度不短、且不是普通英文单词
    if (/^[A-Za-z0-9_-]{6,}$/.test(seg) && !/^[a-z]+$/.test(seg)) continue
    kept.push(seg)
  }
  const base = kept.join('.') || 'root'
  return `${String(method ?? 'get').toLowerCase()}.${base}`
}

/* ══════════════════════════════════════════════════════════════
   哈希链
   ══════════════════════════════════════════════════════════════ */

/** 参与哈希的字段顺序固定，别随手改 —— 改了等于全网历史都对不上 */
function canonical(row) {
  return JSON.stringify([
    row.ts,
    row.user_id ?? null,
    row.username ?? null,
    row.action,
    row.method,
    row.path,
    row.query ?? null,
    row.status,
    row.ip,
    row.port ?? null,
    row.host ?? null,
    row.client ?? null,
    row.detail ?? null,
    row.ms ?? null,
  ])
}

function linkHash(prevHash, row) {
  return createHash('sha256').update(prevHash).update('\n').update(canonical(row)).digest('hex')
}

function lastHash() {
  const row = db.prepare('SELECT hash FROM audit_logs ORDER BY id DESC LIMIT 1').get()
  return row?.hash ?? GENESIS
}

const INSERT_SQL = `
  INSERT INTO audit_logs
    (ts, user_id, username, action, method, path, query, status, ip, port, host, client, detail, ms, prev_hash, hash)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`

/** 追加一条日志（内部用；路由一般不用直接调）。失败返回 null，不抛。 */
export function appendAudit(entry) {
  try {
    const row = {
      ts: entry.ts ?? new Date().toISOString(),
      user_id: entry.user_id ?? null,
      username: entry.username ?? null,
      action: entry.action,
      method: entry.method,
      path: entry.path,
      query: entry.query ?? null,
      status: Number(entry.status ?? 0),
      ip: entry.ip ?? 'unknown',
      port: entry.port ?? null,
      host: entry.host ?? null,
      client: entry.client ?? null,
      detail: entry.detail ?? null,
      ms: entry.ms ?? null,
    }
    const prev = lastHash()
    const hash = linkHash(prev, row)
    const info = db
      .prepare(INSERT_SQL)
      .run(
        row.ts,
        row.user_id,
        row.username,
        row.action,
        row.method,
        row.path,
        row.query,
        row.status,
        row.ip,
        row.port,
        row.host,
        row.client,
        row.detail,
        row.ms,
        prev,
        hash
      )
    return { id: Number(info.lastInsertRowid), hash }
  } catch (err) {
    // 审计写失败不能把用户请求带崩；但一定要留下痕迹
    console.error('[audit] 写审计日志失败', err)
    return null
  }
}

/**
 * 请求结束时落一条。ctx 由 server.mjs 建好（含 IP / 端口 / UA / 操作类型），
 * actor 优先用路由里 noteActor 记的（登录失败时也能记账号），否则用已登录用户。
 */
export function logRequest(ctx, status, ms) {
  if (!ctx || ctx.skip) return
  const actor = ctx.actor ?? (ctx.user ? { id: ctx.user.id, username: ctx.user.username } : {})
  appendAudit({
    action: ctx.action,
    method: ctx.method,
    path: ctx.path,
    query: ctx.query || null,
    status,
    ip: ctx.ip,
    port: ctx.port,
    host: ctx.host,
    client: ctx.client,
    detail: ctx.detail ? JSON.stringify(ctx.detail) : null,
    ms,
    user_id: actor.id ?? null,
    username: actor.username ?? null,
  })
}

/**
 * 校验哈希链。默认从头验到最新（几万条也就几十毫秒）；
 * 只想看最近一段时传 fromId。
 */
export function verifyChain({ fromId, limit = 200000 } = {}) {
  const startId = Number.isInteger(fromId) && fromId > 0 ? fromId : null
  const prevRow = startId
    ? db.prepare('SELECT hash FROM audit_logs WHERE id < ? ORDER BY id DESC LIMIT 1').get(startId)
    : null
  const rows = startId
    ? db.prepare('SELECT * FROM audit_logs WHERE id >= ? ORDER BY id ASC LIMIT ?').all(startId, limit)
    : db.prepare('SELECT * FROM audit_logs ORDER BY id ASC LIMIT ?').all(limit)

  /* 留存清理会删掉最早的若干条，但它们的 hash 还压在新链头那一行的 prev_hash 里。
     这些断点是"已知且有意为之"的，记在 audit_purges.prev_tail 里 —— 只有链头那一行
     可以拿它做例外，中间的断链一律算被改过。 */
  const boundaries = new Set(
    db.prepare('SELECT prev_tail FROM audit_purges WHERE prev_tail IS NOT NULL').all().map((r) => r.prev_tail)
  )

  let prev = prevRow?.hash ?? GENESIS
  let broken = null
  let headBoundary = false
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    const expect = linkHash(prev, row)
    if (row.prev_hash !== prev) {
      const isHead = i === 0 && (startId ? false : true)
      if (isHead && boundaries.has(row.prev_hash)) {
        // 链头：前面那段已被留存清理删掉，接着往下验
        headBoundary = true
        prev = row.prev_hash
      } else {
        broken = { id: row.id, ts: row.ts, expected: expect, stored: row.hash, prevExpected: prev }
        break
      }
    }
    if (row.hash !== linkHash(prev, row)) {
      broken = { id: row.id, ts: row.ts, expected: linkHash(prev, row), stored: row.hash, prevExpected: prev }
      break
    }
    prev = row.hash
  }

  const total = db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n
  return {
    ok: !broken,
    checked: broken ? rows.findIndex((r) => r.id === broken.id) + 1 : rows.length,
    total,
    broken,
    headBoundary,
    tailHash: broken ? null : prev,
    retentionMonths: RETAIN_MONTHS,
  }
}

/* ══════════════════════════════════════════════════════════════
   查询 / 统计
   ══════════════════════════════════════════════════════════════ */

function likePattern(q) {
  return `%${String(q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`
}

/** 日志检索：账号 / 操作类型 / IP / 时间段 / 状态码，全按时间倒序 */
export function listLogs({ user, action, ip, from, to, status, limit = 50, offset = 0 } = {}) {
  const where = []
  const args = []
  if (user) {
    where.push('(username LIKE ? ESCAPE \'\\\' OR CAST(user_id AS TEXT) = ?)')
    args.push(likePattern(user), String(user))
  }
  if (action) {
    where.push('action LIKE ? ESCAPE \'\\\'')
    args.push(likePattern(action))
  }
  if (ip) {
    where.push('ip LIKE ? ESCAPE \'\\\'')
    args.push(likePattern(ip))
  }
  if (from) {
    where.push('ts >= ?')
    args.push(String(from))
  }
  if (to) {
    where.push('ts <= ?')
    args.push(String(to))
  }
  if (status) {
    where.push('status = ?')
    args.push(Number(status))
  }
  const cond = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = db.prepare(`SELECT COUNT(*) AS n FROM audit_logs ${cond}`).get(...args).n
  const items = db
    .prepare(
      `SELECT id, ts, user_id, username, action, method, path, query, status, ip, port, host, client, detail, ms
         FROM audit_logs ${cond}
        ORDER BY id DESC
        LIMIT ? OFFSET ?`
    )
    .all(...args, Math.min(Math.max(1, limit), 500), Math.max(0, offset))
  return { total, items }
}

/** 概览：总量、最早一条、最近 24 小时、活跃账号、最常见的操作 */
export function auditStats() {
  const one = (sql, ...a) => db.prepare(sql).get(...a)
  const total = one('SELECT COUNT(*) AS n FROM audit_logs').n
  const oldest = one('SELECT ts, id FROM audit_logs ORDER BY id ASC LIMIT 1')
  const newest = one('SELECT ts, id FROM audit_logs ORDER BY id DESC LIMIT 1')
  const since = new Date(Date.now() - 864e5).toISOString()
  const day = one('SELECT COUNT(*) AS n FROM audit_logs WHERE ts >= ?', since).n
  const users = one('SELECT COUNT(DISTINCT username) AS n FROM audit_logs WHERE ts >= ? AND username IS NOT NULL', since).n
  const actions = db
    .prepare('SELECT action, COUNT(*) AS n FROM audit_logs GROUP BY action ORDER BY n DESC LIMIT 8')
    .all()
  const subs = one('SELECT COUNT(*) AS n FROM submission_archives').n
  const reviews = one('SELECT COUNT(*) AS n FROM submission_reviews').n
  const lastPurge = one('SELECT * FROM audit_purges ORDER BY id DESC LIMIT 1')
  return {
    total,
    last24h: day,
    activeUsers24h: users,
    oldest: oldest?.ts ?? null,
    newest: newest?.ts ?? null,
    topActions: actions,
    submissions: subs,
    reviews,
    lastPurge: lastPurge ?? null,
    retentionMonths: RETAIN_MONTHS,
  }
}

/** 导出用：按筛选条件取最多 N 条（JSONL 一行一条，便于外部归档/取证） */
export function exportLogs(filters = {}, max = 20000) {
  const cap = Math.min(Math.max(1, max), 50000)
  const all = []
  let offset = 0
  while (all.length < cap) {
    const page = listLogs({ ...filters, limit: 500, offset }).items
    if (page.length === 0) break
    all.push(...page)
    offset += page.length
  }
  return all.slice(0, cap)
}

/* ══════════════════════════════════════════════════════════════
   投稿存档
   ══════════════════════════════════════════════════════════════ */

/**
 * 记一条投稿快照（提交审核时调用）。
 * 同一份内容重复提交（比如作者只是又点了一次"提交"）不重复存 —— 按 payload 哈希去重。
 */
export function archiveSubmission({ kind, refId, user, title, payload }) {
  try {
    const ctx = auditContext() ?? {}
    const json = JSON.stringify(payload ?? {})
    const hash = createHash('sha256').update(json).digest('hex')
    const prev = db
      .prepare('SELECT payload_hash FROM submission_archives WHERE kind = ? AND ref_id IS ? ORDER BY id DESC LIMIT 1')
      .get(kind, refId ?? null)
    if (prev?.payload_hash === hash) return { id: null, deduped: true }

    const info = db
      .prepare(
        `INSERT INTO submission_archives
           (kind, ref_id, user_id, username, title, ip, port, host, client, submitted_at, payload, payload_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        kind,
        refId ?? null,
        user?.id ?? ctx.actor?.id ?? null,
        user?.username ?? ctx.actor?.username ?? null,
        title ?? null,
        ctx.ip ?? null,
        ctx.port ?? null,
        ctx.host ?? null,
        ctx.client ?? null,
        new Date().toISOString(),
        json,
        hash
      )
    return { id: Number(info.lastInsertRowid), hash }
  } catch (err) {
    console.error('[audit] 写投稿存档失败', err)
    return null
  }
}

/** 记一条审核动作（通过 / 拒绝 / 下架），挂到最近一次投稿快照上 */
export function archiveReview({ kind, refId, reviewer, decision, note }) {
  try {
    const ctx = auditContext() ?? {}
    const sub = db
      .prepare('SELECT id FROM submission_archives WHERE kind = ? AND ref_id IS ? ORDER BY id DESC LIMIT 1')
      .get(kind, refId ?? null)
    const info = db
      .prepare(
        `INSERT INTO submission_reviews
           (submission_id, kind, ref_id, reviewer_id, reviewer, decision, note, ip, port, host, client, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sub?.id ?? null,
        kind,
        refId ?? null,
        reviewer?.id ?? null,
        reviewer?.username ?? null,
        decision,
        note ? String(note).slice(0, 500) : null,
        ctx.ip ?? null,
        ctx.port ?? null,
        ctx.host ?? null,
        ctx.client ?? null,
        new Date().toISOString()
      )
    return { id: Number(info.lastInsertRowid) }
  } catch (err) {
    console.error('[audit] 写审核记录失败', err)
    return null
  }
}

/** 投稿存档列表：带最近一次审核结果（状态是算出来的，不靠改行） */
export function listSubmissions({ kind, q, limit = 50, offset = 0 } = {}) {
  const where = []
  const args = []
  if (kind) {
    where.push('a.kind = ?')
    args.push(String(kind))
  }
  if (q) {
    where.push("(a.title LIKE ? ESCAPE '\\' OR a.username LIKE ? ESCAPE '\\')")
    args.push(likePattern(q), likePattern(q))
  }
  const cond = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = db.prepare(`SELECT COUNT(*) AS n FROM submission_archives a ${cond}`).get(...args).n
  const items = db
    .prepare(
      `SELECT a.id, a.kind, a.ref_id, a.user_id, a.username, a.title, a.ip, a.port, a.host, a.client,
              a.submitted_at, a.payload_hash, length(a.payload) AS payload_size,
              r.decision, r.note AS review_note, r.reviewer, r.decided_at
         FROM submission_archives a
         LEFT JOIN submission_reviews r
           ON r.id = (SELECT id FROM submission_reviews WHERE submission_id = a.id ORDER BY id DESC LIMIT 1)
         ${cond}
        ORDER BY a.id DESC
        LIMIT ? OFFSET ?`
    )
    .all(...args, Math.min(Math.max(1, limit), 200), Math.max(0, offset))
  return { total, items }
}

/** 单条投稿的全文 + 全部审核记录 */
export function getSubmission(id) {
  const row = db.prepare('SELECT * FROM submission_archives WHERE id = ?').get(Number(id))
  if (!row) return null
  const reviews = db
    .prepare('SELECT * FROM submission_reviews WHERE submission_id = ? ORDER BY id ASC')
    .all(row.id)
  let payload = null
  try {
    payload = JSON.parse(row.payload)
  } catch {
    payload = null
  }
  // 顺手校验原文哈希：对不上说明库文件被人动过
  const expected = createHash('sha256').update(row.payload).digest('hex')
  return {
    archive: {
      id: row.id,
      kind: row.kind,
      refId: row.ref_id,
      userId: row.user_id,
      username: row.username,
      title: row.title,
      ip: row.ip,
      port: row.port,
      host: row.host,
      client: row.client,
      submittedAt: row.submitted_at,
      payloadHash: row.payload_hash,
      intact: expected === row.payload_hash,
    },
    payload,
    reviews: reviews.map((r) => ({
      id: r.id,
      decision: r.decision,
      note: r.note,
      reviewer: r.reviewer,
      reviewerId: r.reviewer_id,
      ip: r.ip,
      port: r.port,
      client: r.client,
      decidedAt: r.decided_at,
    })),
  }
}

/* ══════════════════════════════════════════════════════════════
   留存清理
   ══════════════════════════════════════════════════════════════ */

/**
 * 清理超过留存期的审计日志。
 *
 * 只删 audit_logs，**不动投稿存档**（留得越久越安全，删了反而没法自证）；
 * 保留期下限写死 6 个月，传更小的值会被抬回 6 —— 这条是硬要求，不给配置开口子。
 * 删之前先把链尾 hash 记下来，删完再记一次，形成可核对的断点。
 */
export function purgeAudit({ months = RETAIN_MONTHS, operator = 'system', note = '' } = {}) {
  const m = Math.max(MIN_RETAIN_MONTHS, Number(months) || RETAIN_MONTHS)
  const cutoff = new Date(Date.now() - m * 30.44 * 864e5).toISOString()
  /* 被删掉的那一段的最后一条 hash：清理后新链头的 prev_hash 就等于它，
     留在这里，verifyChain() 才知道那个断点是清理造成的，不是被人改的 */
  const prevTail = db.prepare('SELECT hash FROM audit_logs WHERE ts < ? ORDER BY id DESC LIMIT 1').get(cutoff)?.hash ?? null
  let deleted = 0
  db.prepare(
    "INSERT INTO audit_meta (key, value) VALUES ('purge', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
  ).run()
  try {
    deleted = Number(db.prepare('DELETE FROM audit_logs WHERE ts < ?').run(cutoff).changes ?? 0)
  } finally {
    db.prepare("UPDATE audit_meta SET value = '0' WHERE key = 'purge'").run()
  }
  const newTail = lastHash()
  db.prepare(
    'INSERT INTO audit_purges (ts, target, deleted, cutoff, prev_tail, new_tail, operator, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(new Date().toISOString(), 'audit_logs', deleted, cutoff, prevTail, newTail, String(operator ?? 'system'), note || null)
  return { deleted, cutoff, months: m, prevTail, newTail }
}

/** 启动时打印一行，方便一眼确认留存策略生效 */
export function auditSummary() {
  const n = db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n
  const subs = db.prepare('SELECT COUNT(*) AS n FROM submission_archives').get().n
  return { total: n, submissions: subs, retentionMonths: RETAIN_MONTHS }
}
