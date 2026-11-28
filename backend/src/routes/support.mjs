/**
 * 支持专区（P4.12，原「赞助」）
 *
 *   GET    /api/support                 公开：专区文案 + 收款码 + 鸣谢名单
 *   PATCH  /api/support                 站主：改文案 / 换收款码
 *   GET    /api/admin/sponsors          站主：全部鸣谢（含隐藏的，/admin 用）
 *   POST   /api/support/thanks          站主：加一条鸣谢
 *   PATCH  /api/support/thanks/:id      站主：改一条（含隐藏/显示）
 *   DELETE /api/support/thanks/:id      站主：删一条
 *
 * 这里不做支付：收款码是站长自己贴的静态图（微信/支付宝的"收钱码"），
 * 页面上只负责把它摆好并说明钱花在哪。真账在站长自己的收款后台。
 * 好处是不碰任何第三方支付接口，也就不需要证书、回调、对账。
 */
import { db, isAdmin, nowIso, readConfig, toSponsor, writeConfig } from '../db.mjs'
import { badRequest, HttpError } from '../http.mjs'

const asText = (v) => (typeof v === 'string' ? v : '')
const text = (v, max) => asText(v).trim().slice(0, max)

const CONFIG_KEY = 'support'

/**
 * 默认文案：没有配置过（新库）时的页面内容。
 * 语气上避免"求赞助""要钱" —— 这里只说"用得上的话可以支持一下"，
 * 全站不出现价格、付费、开通之类的字眼（那些只有站主在后台看得见）。
 */
const DEFAULT_INFO = {
  intro: '这个站是我一个人在做：词库、蒙文排版、背单词调度、语法库，都自己写。如果你觉得它有用，可以在这里支持一下。',
  note: '支持完全自愿，不影响任何功能 —— 所有内容对所有人都是免费的。',
  /** 收款码：贴图片 URL，或后台直接上传（会存成 data URL） */
  wechatQr: '',
  alipayQr: '',
  /** 如果开了爱发电 / 赞赏码之类的链接，可以填在这里 */
  link: '',
  linkLabel: '去支持页',
  /** 页脚那句感谢 */
  footnote: '谢谢每一个愿意帮我把这个站做得更好的人。',
}

const INFO_FIELDS = ['intro', 'note', 'wechatQr', 'alipayQr', 'link', 'linkLabel', 'footnote']
/** 收款码可能是 data URL（后台上传），限制长度 ≈ 400KB 的图片 */
const MAX_QR_LEN = 600_000
const MAX_TEXT = 600

function readInfo() {
  const raw = readConfig(CONFIG_KEY, null)
  const info = { ...DEFAULT_INFO }
  if (raw && typeof raw === 'object') {
    for (const key of INFO_FIELDS) {
      if (typeof raw[key] === 'string') info[key] = raw[key]
    }
  }
  return info
}

/** 收款码只接受 http(s) 链接或 data:image —— 其他一律清空，免得变成 XSS 载体 */
function cleanImage(value) {
  const v = asText(value).trim()
  if (!v) return ''
  if (v.length > MAX_QR_LEN) throw badRequest('图片太大了，请压缩到 400KB 以内', 'IMAGE_TOO_LARGE')
  if (/^https?:\/\//i.test(v) || /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(v)) return v
  throw badRequest('收款码只能是图片链接或上传的图片', 'BAD_IMAGE')
}

/**
 * GET /api/admin/sponsors —— 站主：**全部**鸣谢（含隐藏的）。
 *
 * 公开的 GET /api/support 只给 visible = 1 的，后台要能看见自己藏起来的那几条，
 * 否则"隐藏"会变成单向操作：藏了以后在界面里再也找不到，只能改库。
 */
export function adminSponsors({ user }) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能看全部鸣谢')
  const rows = db
    .prepare('SELECT * FROM sponsors ORDER BY created_at DESC, id DESC LIMIT 500')
    .all()
  const items = rows.map(toSponsor)
  return {
    status: 200,
    body: { items, hiddenCount: items.filter((s) => !s.visible).length },
  }
}

/** GET /api/support */
export function supportInfo() {
  const thanks = db
    .prepare('SELECT * FROM sponsors WHERE visible = 1 ORDER BY created_at DESC, id DESC LIMIT 200')
    .all()
    .map(toSponsor)
  return { status: 200, body: { info: readInfo(), thanks } }
}

/** PATCH /api/support */
export function updateSupport({ user, body }) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能改支持专区')
  const prev = readInfo()
  const next = { ...prev }

  for (const key of ['intro', 'note', 'footnote']) {
    if (body[key] !== undefined) next[key] = text(body[key], MAX_TEXT)
  }
  if (body.wechatQr !== undefined) next.wechatQr = cleanImage(body.wechatQr)
  if (body.alipayQr !== undefined) next.alipayQr = cleanImage(body.alipayQr)
  if (body.link !== undefined) {
    const link = text(body.link, 500)
    if (link && !/^https?:\/\//i.test(link)) throw badRequest('链接要以 http:// 或 https:// 开头', 'BAD_LINK')
    next.link = link
  }
  if (body.linkLabel !== undefined) next.linkLabel = text(body.linkLabel, 40) || DEFAULT_INFO.linkLabel

  writeConfig(CONFIG_KEY, next)
  return { status: 200, body: { info: next } }
}

/** POST /api/support/thanks */
export function addThanks({ user, body }) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能维护鸣谢名单')
  const name = text(body.name, 40)
  if (!name) throw badRequest('请填写支持者名字', 'EMPTY_NAME')
  const amount = text(body.amount, 20)
  const note = text(body.note, 120)

  const info = db
    .prepare('INSERT INTO sponsors (name, amount, note, visible, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(name, amount || null, note || null, body.visible === false ? 0 : 1, nowIso())

  const row = db.prepare('SELECT * FROM sponsors WHERE id = ?').get(Number(info.lastInsertRowid))
  return { status: 201, body: { item: toSponsor(row) } }
}

/** PATCH /api/support/thanks/:id */
export function updateThanks({ user, params, body }) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能维护鸣谢名单')
  const id = Number(params.id)
  const row = db.prepare('SELECT * FROM sponsors WHERE id = ?').get(id)
  if (!row) throw new HttpError(404, 'NOT_FOUND', '这条鸣谢不存在')

  const sets = []
  const args = []
  if (body.name !== undefined) {
    const name = text(body.name, 40)
    if (!name) throw badRequest('名字不能为空', 'EMPTY_NAME')
    sets.push('name = ?')
    args.push(name)
  }
  if (body.amount !== undefined) {
    sets.push('amount = ?')
    args.push(text(body.amount, 20) || null)
  }
  if (body.note !== undefined) {
    sets.push('note = ?')
    args.push(text(body.note, 120) || null)
  }
  if (typeof body.visible === 'boolean') {
    sets.push('visible = ?')
    args.push(body.visible ? 1 : 0)
  }
  if (sets.length > 0) {
    args.push(id)
    db.prepare(`UPDATE sponsors SET ${sets.join(', ')} WHERE id = ?`).run(...args)
  }
  return { status: 200, body: { item: toSponsor(db.prepare('SELECT * FROM sponsors WHERE id = ?').get(id)) } }
}

/** DELETE /api/support/thanks/:id */
export function deleteThanks({ user, params }) {
  if (!isAdmin(user)) throw new HttpError(403, 'FORBIDDEN', '只有站主能维护鸣谢名单')
  db.prepare('DELETE FROM sponsors WHERE id = ?').run(Number(params.id))
  return { status: 204 }
}
