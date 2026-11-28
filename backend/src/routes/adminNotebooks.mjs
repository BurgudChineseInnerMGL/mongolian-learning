/**
 * 后台：笔记本管理（P4.26 补）
 *
 *   GET    /api/admin/notebooks?q=&kind=&locked=&visibility=&limit=   全站笔记本名册
 *   GET    /api/admin/notebooks/:id                                   一本的元信息（页/附件/作者）
 *   POST   /api/admin/notebooks/:id/unpublish                         撤下公开（改回 private）
 *   DELETE /api/admin/notebooks/:id                                   强制删除（连附件目录）
 *
 * 三条边界，故意留在这儿：
 *   1. **加密本的正文谁都读不到**，包括站长 —— 服务端没存密码/密钥，
 *      详情里只给页数、附件数、加密标记，block 一律不给（想读得让作者给密码）。
 *   2. 删除是物理删（base 表 + 页 + 附件 + 磁盘目录），没有回收站。前端必须二次确认。
 *   3. 不做"批量删"：一本一本点，误操作最多毁一本。
 */
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { db, isAdmin, nowIso, parseBlocks, toNotebook, toNotebookAsset } from '../db.mjs'
import { HttpError } from '../http.mjs'
import { dropNotebookUnlocks } from '../lib/notebookCrypto.mjs'
import { NB_DIR } from './notebooks.mjs'

function requireAdmin(user) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能管理笔记本')
}

const likePattern = (q) => `%${String(q).replace(/[%_]/g, (c) => `\\${c}`)}%`

/** 统计列拼在每行后面：页数 / 附件数 / 录音总时长 / 附件总字节 */
const COUNT_COLS = `
  (SELECT COUNT(*) FROM notebook_pages p WHERE p.notebook_id = n.id) AS page_count,
  (SELECT COUNT(*) FROM notebook_assets a WHERE a.notebook_id = n.id) AS asset_count,
  (SELECT COALESCE(SUM(a.duration), 0) FROM notebook_assets a
    WHERE a.notebook_id = n.id AND a.kind = 'audio') AS audio_seconds,
  (SELECT COALESCE(SUM(a.size), 0) FROM notebook_assets a WHERE a.notebook_id = n.id) AS asset_bytes`

/** GET /api/admin/notebooks */
export function listNotebooks({ user, url }) {
  requireAdmin(user)
  const q = String(url.searchParams.get('q') ?? '').trim()
  const kind = String(url.searchParams.get('kind') ?? '')
  const locked = String(url.searchParams.get('locked') ?? '')
  const visibility = String(url.searchParams.get('visibility') ?? '')
  const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 200))

  const where = []
  const params = []
  if (q) {
    where.push(`(n.title LIKE ? ESCAPE '\\'
                 OR COALESCE(n.public_title, '') LIKE ? ESCAPE '\\'
                 OR COALESCE(u.username, '') LIKE ? ESCAPE '\\'
                 OR COALESCE(u.display_name, '') LIKE ? ESCAPE '\\')`)
    const p = likePattern(q)
    params.push(p, p, p, p)
  }
  if (kind === 'note' || kind === 'audio') {
    where.push('n.kind = ?')
    params.push(kind)
  }
  if (locked === '1' || locked === '0') {
    where.push('n.locked = ?')
    params.push(Number(locked))
  }
  if (['private', 'unlisted', 'public'].includes(visibility)) {
    where.push('n.visibility = ?')
    params.push(visibility)
  }

  const rows = db
    .prepare(
      `SELECT n.*, u.username AS author_username, u.display_name AS author_name, u.avatar AS author_avatar,
              ${COUNT_COLS}
         FROM notebooks n LEFT JOIN users u ON u.id = n.user_id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY n.updated_at DESC
        LIMIT ?`
    )
    .all(...params, limit)

  const one = (sql) => Number(db.prepare(sql).get()?.n ?? 0)
  const stats = {
    total: one('SELECT COUNT(*) AS n FROM notebooks'),
    locked: one('SELECT COUNT(*) AS n FROM notebooks WHERE locked = 1'),
    shared: one("SELECT COUNT(*) AS n FROM notebooks WHERE visibility <> 'private'"),
    audio: one("SELECT COUNT(*) AS n FROM notebooks WHERE kind = 'audio'"),
    pages: one('SELECT COUNT(*) AS n FROM notebook_pages'),
    assets: one('SELECT COUNT(*) AS n FROM notebook_assets'),
    bytes: one('SELECT COALESCE(SUM(size), 0) AS n FROM notebook_assets'),
  }

  return {
    status: 200,
    body: {
      items: rows.map((r) => ({
        notebook: toNotebook(r),
        author: {
          id: r.user_id,
          username: r.author_username ?? '',
          displayName: r.author_name || r.author_username || '已注销用户',
          avatar: r.author_avatar ?? '',
        },
        bytes: Number(r.asset_bytes ?? 0),
      })),
      stats,
    },
  }
}

/** GET /api/admin/notebooks/:id —— 元信息；加密正文一律不给 */
export function notebookDetail({ user, params }) {
  requireAdmin(user)
  const id = Number(params.id)
  const nb = Number.isInteger(id) ? db.prepare('SELECT * FROM notebooks WHERE id = ?').get(id) : null
  if (!nb) throw new HttpError(404, 'NOT_FOUND', '没有这本笔记本')

  const author = db.prepare('SELECT id, username, display_name, avatar FROM users WHERE id = ?').get(nb.user_id)
  /* 加密是**整本**的属性（notebooks.locked），不是每页单独标 ——
     锁上时每一页的 title/blocks 都已经换成了密文信封。 */
  const encrypted = nb.locked === 1
  const pages = db
    .prepare('SELECT * FROM notebook_pages WHERE notebook_id = ? ORDER BY sort_order, id')
    .all(nb.id)
    .map((p) => ({
      id: p.id,
      /* 加密的页连标题都在密文里 —— 这里只能是空串，不能假装读到了 */
      title: encrypted ? '' : (p.title ?? ''),
      encrypted,
      blockCount: encrypted ? null : parseBlocks(p.blocks).length,
      updatedAt: p.updated_at,
    }))
  const assets = db
    .prepare('SELECT * FROM notebook_assets WHERE notebook_id = ? ORDER BY id')
    .all(nb.id)
    .map(toNotebookAsset)

  const counts = db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM notebook_pages WHERE notebook_id = ?) AS page_count,
              (SELECT COUNT(*) FROM notebook_assets WHERE notebook_id = ?) AS asset_count,
              (SELECT COALESCE(SUM(duration), 0) FROM notebook_assets
                WHERE notebook_id = ? AND kind = 'audio') AS audio_seconds`
    )
    .get(nb.id, nb.id, nb.id)

  return {
    status: 200,
    body: {
      notebook: toNotebook({ ...nb, ...counts }),
      author: {
        id: author?.id ?? nb.user_id,
        username: author?.username ?? '',
        displayName: author?.display_name || author?.username || '已注销用户',
        avatar: author?.avatar ?? '',
      },
      pages,
      assets,
    },
  }
}

/** POST /api/admin/notebooks/:id/unpublish —— 撤下公开 / 让分享码立刻失效 */
export function unpublish({ user, params }) {
  requireAdmin(user)
  const id = Number(params.id)
  const nb = Number.isInteger(id) ? db.prepare('SELECT * FROM notebooks WHERE id = ?').get(id) : null
  if (!nb) throw new HttpError(404, 'NOT_FOUND', '没有这本笔记本')

  /* share_code 留着：万一以后作者再公开，还是同一个链接。
     私有本的码在 notebookByCode() 里已经被挡掉了，不会漏。 */
  db.prepare("UPDATE notebooks SET visibility = 'private', updated_at = ? WHERE id = ?").run(nowIso(), nb.id)
  const row = db.prepare('SELECT * FROM notebooks WHERE id = ?').get(nb.id)
  return { status: 200, body: { notebook: toNotebook(row) } }
}

/** DELETE /api/admin/notebooks/:id —— 物理删除（页与附件靠外键级联，磁盘目录手动删） */
export function deleteNotebook({ user, params }) {
  requireAdmin(user)
  const id = Number(params.id)
  const nb = Number.isInteger(id) ? db.prepare('SELECT id FROM notebooks WHERE id = ?').get(id) : null
  if (!nb) throw new HttpError(404, 'NOT_FOUND', '没有这本笔记本')

  db.prepare('DELETE FROM notebooks WHERE id = ?').run(nb.id)
  // 内存里的解锁令牌也要一起清：不然 id 被复用时会串到别人的本子上
  dropNotebookUnlocks(nb.id)
  const dir = join(NB_DIR, String(nb.id))
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  return { status: 200, body: { ok: true, id: nb.id } }
}
