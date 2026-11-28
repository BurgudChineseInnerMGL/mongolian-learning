/**
 * 后台「日志与存档」（P4.28）
 *
 *   GET  /api/admin/audit/stats                概览数字（总量 / 24h / 链尾）
 *   GET  /api/admin/audit/logs?user&action&ip&from&to&status&limit&offset
 *   GET  /api/admin/audit/verify               跑一遍哈希链，看有没有被改过
 *   GET  /api/admin/audit/submissions?kind&q   投稿存档列表（带最近一次审核）
 *   GET  /api/admin/audit/submissions/:id      投稿原文 + 全部审核记录
 *   GET  /api/admin/audit/export?…             导出 JSONL（自己留档 / 配合核查）
 *   POST /api/admin/audit/purge { months }     清理超过留存期的日志（下限 6 个月）
 *
 * 全部站主可见：日志里有别人的 IP 与操作记录，不给普通管理员看。
 */
import { isAdmin } from '../db.mjs'
import { HttpError, badRequest } from '../http.mjs'
import {
  auditStats,
  exportLogs,
  getSubmission,
  listLogs,
  listSubmissions,
  purgeAudit,
  RETAIN_MONTHS,
  verifyChain,
} from '../audit.mjs'

function requireOwner(user) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能查看日志与存档')
}

function intOr(raw, def, min, max) {
  const n = Number(raw)
  if (!Number.isFinite(n)) return def
  return Math.min(Math.max(Math.floor(n), min), max)
}

function filtersOf(query) {
  return {
    user: query.get('user')?.trim() || undefined,
    action: query.get('action')?.trim() || undefined,
    ip: query.get('ip')?.trim() || undefined,
    from: query.get('from')?.trim() || undefined,
    to: query.get('to')?.trim() || undefined,
    status: query.get('status')?.trim() || undefined,
  }
}

/** GET /api/admin/audit/stats */
export function stats({ user }) {
  requireOwner(user)
  return { status: 200, body: auditStats() }
}

/** GET /api/admin/audit/logs */
export function logs({ user, url }) {
  requireOwner(user)
  const q = url.searchParams
  const limit = intOr(q.get('limit'), 50, 1, 500)
  const offset = intOr(q.get('offset'), 0, 0, 1_000_000)
  const { total, items } = listLogs({ ...filtersOf(q), limit, offset })
  return { status: 200, body: { total, items, limit, offset } }
}

/** GET /api/admin/audit/verify —— 别把几万条一次算崩，默认从头验，可传 fromId 只看最近一段 */
export function verify({ user, url }) {
  requireOwner(user)
  const fromId = Number(url.searchParams.get('fromId')) || undefined
  return { status: 200, body: verifyChain({ fromId }) }
}

/** GET /api/admin/audit/submissions */
export function submissions({ user, url }) {
  requireOwner(user)
  const q = url.searchParams
  const limit = intOr(q.get('limit'), 50, 1, 200)
  const offset = intOr(q.get('offset'), 0, 0, 1_000_000)
  const { total, items } = listSubmissions({
    kind: q.get('kind')?.trim() || undefined,
    q: q.get('q')?.trim() || undefined,
    limit,
    offset,
  })
  return { status: 200, body: { total, items, limit, offset } }
}

/** GET /api/admin/audit/submissions/:id */
export function submission({ user, params }) {
  requireOwner(user)
  const data = getSubmission(params.id)
  if (!data) throw new HttpError(404, 'NOT_FOUND', '这条存档不存在')
  return { status: 200, body: data }
}

/** GET /api/admin/audit/export —— JSONL；文件名带时间，方便留档 */
export function exportJsonl({ user, url }) {
  requireOwner(user)
  const q = url.searchParams
  const max = intOr(q.get('max'), 20000, 1, 50000)
  const rows = exportLogs(filtersOf(q), max)
  const lines = rows.map((r) => JSON.stringify(r)).join('\n')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return {
    status: 200,
    raw: Buffer.from(lines, 'utf8'),
    contentType: `application/x-ndjson; charset=utf-8; name="audit-${stamp}.jsonl"`,
  }
}

/** POST /api/admin/audit/purge —— 明确动作，参数给不够就按 6 个月 */
export function purge({ user, body }) {
  requireOwner(user)
  const months = body?.months === undefined ? RETAIN_MONTHS : Number(body.months)
  if (!Number.isFinite(months)) throw badRequest('months 必须是数字', 'BAD_MONTHS')
  if (months < 6) throw badRequest('留存期不能少于 6 个月（硬要求）', 'RETENTION_TOO_SHORT')
  const result = purgeAudit({ months, operator: user.username, note: String(body?.note ?? '').slice(0, 200) })
  return { status: 200, body: result }
}
