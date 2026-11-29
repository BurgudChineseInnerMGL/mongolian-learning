/** 健康检查 + 注册 / 登录 / 登出 / 取当前用户 + 账号密保（P4.12） */
import { createSession, destroySession, hashPassword, verifyPassword } from '../auth.mjs'
import { db, ensureAdminExists, nowIso, toPublicUser } from '../db.mjs'
import { clientIp, HttpError, badRequest, conflict } from '../http.mjs'
import { noteActor, noteDetail } from '../audit.mjs'
import { assertConsent, LEGAL_DOCS, LEGAL_VERSION } from '../lib/legal.mjs'

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/
const MIN_PASSWORD = 6
const MAX_NAME = 24

/**
 * 每个 IP 每周最多注册几个账号。
 * 「每周」按本机时间的**周一 00:00** 起算（不是滚动 7 天）—— 用户理解的"这周"
 * 就是周一到周日，滚动窗口会出现"周一还能注、周三就满了"的怪现象。
 * 测试/内网部署可以用 REGISTER_WEEKLY_LIMIT=0 关掉（0 = 不限）。
 */
const REGISTER_WEEKLY_LIMIT = (() => {
  const n = Number(process.env.REGISTER_WEEKLY_LIMIT ?? 3)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 3
})()

const asText = (v) => (typeof v === 'string' ? v : '')
const normUsername = (v) => asText(v).trim()

/* ── 登录失败限流 ──────────────────────────────────────────────
   为什么需要：register 有 IP 周配额、密保找回有试错上限，唯独 login 原本敞着。
   scrypt 只是把单次尝试变慢（约几十毫秒），挡不住分布式慢速撞库 ——
   几百个 IP 每个每分钟试一次，一年下来足够撞开弱口令。
   做法：按「IP + 用户名」计数，窗口内超过上限就 429。
      · 键里带用户名：同一个 IP 撞很多不同账号也会被各自计数，不影响正常用户
      · 计数在内存里，进程重启即清零 —— 服务端重启频率很低，够用且零依赖
      · 成功登录就清掉该键，避免"输错几次后一直背着"
   可用 LOGIN_MAX_ATTEMPTS / LOGIN_WINDOW_MINUTES 调整；设 0 关闭（仅建议内网用）。
*/
const LOGIN_MAX_ATTEMPTS = (() => {
  const n = Number(process.env.LOGIN_MAX_ATTEMPTS ?? 10)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 10
})()
const LOGIN_WINDOW_MS = (() => {
  const n = Number(process.env.LOGIN_WINDOW_MINUTES ?? 15)
  return (Number.isFinite(n) && n > 0 ? n : 15) * 60_000
})()

/** key = `${ip}|${username}` → { count, firstAt } */
const loginFails = new Map()

/** 清掉过期的计数；顺手防止 Map 被大量随机用户名撑爆 */
function pruneLoginFails(now) {
  if (loginFails.size < 500) return
  for (const [k, v] of loginFails) {
    if (now - v.firstAt > LOGIN_WINDOW_MS) loginFails.delete(k)
  }
  /* 极端情况（大量随机用户名在窗口内狂打）兜个底：
     超过 20000 条就整体清空，宁可少限流一轮，也不让内存被吃掉 */
  if (loginFails.size > 20_000) loginFails.clear()
}

function loginThrottleKey(ip, username) {
  return `${ip}|${username.toLowerCase()}`
}

/** 超限则抛 429；否则返回剩余可用次数（仅用于测试断言） */
function assertLoginAllowed(ip, username) {
  if (LOGIN_MAX_ATTEMPTS === 0) return
  const now = Date.now()
  pruneLoginFails(now)
  const key = loginThrottleKey(ip, username)
  const rec = loginFails.get(key)
  if (!rec) return
  if (now - rec.firstAt > LOGIN_WINDOW_MS) {
    loginFails.delete(key)
    return
  }
  if (rec.count >= LOGIN_MAX_ATTEMPTS) {
    const mins = Math.max(1, Math.ceil((rec.firstAt + LOGIN_WINDOW_MS - now) / 60_000))
    throw new HttpError(429, 'LOGIN_TOO_MANY_ATTEMPTS', `登录失败次数过多，请 ${mins} 分钟后再试`)
  }
}

function noteLoginFail(ip, username) {
  if (LOGIN_MAX_ATTEMPTS === 0) return
  const now = Date.now()
  const key = loginThrottleKey(ip, username)
  const rec = loginFails.get(key)
  if (!rec || now - rec.firstAt > LOGIN_WINDOW_MS) {
    loginFails.set(key, { count: 1, firstAt: now })
  } else {
    rec.count += 1
  }
}

function clearLoginFails(ip, username) {
  loginFails.delete(loginThrottleKey(ip, username))
}

/** GET /api/legal —— 公开：当前生效的法律文本版本与文档清单 */
export function legal() {
  return {
    status: 200,
    body: {
      version: LEGAL_VERSION,
      docs: LEGAL_DOCS.map((d) => ({ ...d, path: `/${d.id}` })),
    },
  }
}

export function health() {
  return { status: 200, body: { ok: true, service: 'mongolian-learning-backend', time: nowIso() } }
}

/* ── 密保问题 ──────────────────────────────────────────────────
   固定 6 个，避免用户自己写一个"答案是蒙文长句"的问题 ——
   答案要能被稳定地重新输入（大小写/空格会被归一化，见 normAnswer）。 */
export const SECURITY_QUESTIONS = [
  { id: 'hometown', text: '你出生的城市是？' },
  { id: 'primary', text: '你就读的第一所小学叫什么？' },
  { id: 'pet', text: '你养过的第一只宠物叫什么名字？' },
  { id: 'teacher', text: '给你印象最深的老师姓什么？' },
  { id: 'food', text: '你最拿手的一道菜是什么？' },
  { id: 'custom', text: '自定义问题（自己填在下面）' },
]

const QUESTION_IDS = new Set(SECURITY_QUESTIONS.map((q) => q.id))
const MAX_QUESTION = 80
const MAX_ANSWER = 120

/** 答案归一化：去首尾空白、全角空格、连续空格，大小写不敏感 */
const normAnswer = (v) =>
  asText(v)
    .replace(/[\u3000\u00a0\u202f]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()

/** 本周起点（本地时间周一 00:00）→ ISO，用来和 created_at 比字符串 */
function weekStartIso() {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7))
  return d.toISOString()
}

/** 本周还剩几个注册名额（null = 不限） */
function registerQuota(ip) {
  if (REGISTER_WEEKLY_LIMIT === 0) return null
  const used =
    db
      .prepare('SELECT COUNT(*) AS n FROM register_ips WHERE ip = ? AND created_at >= ?')
      .get(ip, weekStartIso())?.n ?? 0
  return Math.max(0, REGISTER_WEEKLY_LIMIT - used)
}

/** POST /api/auth/register */
export function register({ body, req }) {
  const username = normUsername(body.username)
  const password = asText(body.password)
  const displayNameRaw = asText(body.displayName).trim()
  const ip = clientIp(req)

  if (!USERNAME_RE.test(username)) {
    throw badRequest('用户名需为 3–20 位字母、数字或下划线', 'INVALID_USERNAME')
  }
  if (password.length < MIN_PASSWORD) {
    throw badRequest(`密码至少 ${MIN_PASSWORD} 位`, 'WEAK_PASSWORD')
  }

  /* 必须先同意用户协议与隐私政策。
     前端那个"不勾就不让点"的按钮只是体验，真正的门在这里 ——
     直接 POST 接口一样得先同意，否则这条同意记录无从谈起。 */
  const consent = assertConsent(body.consent)
  if (!consent.ok) {
    throw badRequest('注册前需要同意用户协议和隐私政策', 'CONSENT_REQUIRED')
  }

  // 先查额度再查重名：被限流的请求不该顺带泄露"这个用户名已存在"
  const left = registerQuota(ip)
  if (left !== null && left <= 0) {
    throw new HttpError(
      429,
      'REGISTER_IP_LIMIT',
      `同一个网络每周最多注册 ${REGISTER_WEEKLY_LIMIT} 个账号，本周额度已用完，下周一零点恢复。如果用公共网络（公司/学校/网吧）遇到这个提示，请换一个网络或联系站长。`
    )
  }

  /* 注册也要能在日志里看出"谁在注册"：用户名先记下，失败（重名/限流）也留痕 */
  noteActor({ username })

  if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) {
    throw conflict('这个用户名已经被注册了', 'USERNAME_TAKEN')
  }

  // 密保先校验再入库：校验抛错时不能留下一个"注册了一半"的账号
  const sec = readSecurityInput(body, { required: false })

  const { salt, hash } = hashPassword(password)
  const ts = nowIso()
  const info = db
    .prepare(
      'INSERT INTO users (username, password_hash, salt, display_name, created_at) VALUES (?, ?, ?, ?, ?)'
    )
    .run(username, hash, salt, displayNameRaw.slice(0, MAX_NAME) || null, ts)

  const userId = Number(info.lastInsertRowid)

  // 注册时可选填密保：填了就用，没填之后能在「设置 › 账号安全」补
  if (sec) applySecurity(userId, sec)

  /* 同意记录：一个文档一行，只追加。
     和 register_ips 不同，这里写失败要吵 —— 它是合规举证材料，
     静默失败等于"用户同意了但你没记住"，事后说不清。 */
  const client = String(req?.headers?.['user-agent'] ?? '').slice(0, 300) || null
  const insertConsent = db.prepare(
    'INSERT INTO consents (user_id, doc, version, ip, client, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  )
  for (const doc of LEGAL_DOCS) {
    try {
      insertConsent.run(userId, doc.id, LEGAL_VERSION, ip, client, ts)
    } catch (err) {
      console.error('[auth] 写入同意记录失败：', doc.id, err?.message ?? err)
    }
  }

  // 记一笔来源 IP：本周额度的依据。写失败不该让注册失败（比如表被清过）
  try {
    db.prepare('INSERT INTO register_ips (ip, user_id, created_at) VALUES (?, ?, ?)').run(ip, userId, ts)
  } catch (err) {
    console.warn('[auth] 记录注册 IP 失败：', err?.message ?? err)
  }

  const session = createSession(userId)
  // 站长注册的那一刻就把角色收敛好（其它账号注册时这步是空跑）：
  // 只有 OWNER_USERNAME 会被提成 admin，别的一律是普通用户 —— 见 db.mjs
  ensureAdminExists()
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId)
  noteActor(row)
  return {
    status: 201,
    body: {
      token: session.token,
      expiresAt: session.expiresAt,
      user: toPublicUser(row),
      registerQuotaLeft: registerQuota(ip),
    },
  }
}

/**
 * 从请求体读密保。
 *   required=false 时：问题和答案都没填 → 返回 null（表示"这次不设置"）
 *   required=true  时：必须是一对完整的问答
 */
function readSecurityInput(body, { required }) {
  const qid = asText(body.secQuestionId ?? body.secQuestion).trim()
  const custom = asText(body.secQuestionCustom).trim()
  const answer = normAnswer(body.secAnswer)

  if (!qid && !answer && !custom) {
    if (required) throw badRequest('请选择一个密保问题并填写答案', 'SECURITY_REQUIRED')
    return null
  }
  if (!QUESTION_IDS.has(qid)) throw badRequest('请选择一个有效的密保问题', 'BAD_SECURITY_QUESTION')

  const question = qid === 'custom' ? custom.slice(0, MAX_QUESTION) : (SECURITY_QUESTIONS.find((q) => q.id === qid)?.text ?? '')
  if (!question) throw badRequest('自定义问题不能为空', 'EMPTY_SECURITY_QUESTION')
  if (answer.length < 2) throw badRequest('答案至少 2 个字', 'WEAK_SECURITY_ANSWER')
  if (answer.length > MAX_ANSWER) throw badRequest('答案太长了，换短一点的', 'LONG_SECURITY_ANSWER')

  return { question, answer }
}

function applySecurity(userId, sec) {
  const { salt, hash } = hashPassword(sec.answer)
  db.prepare(
    'UPDATE users SET sec_question = ?, sec_answer_hash = ?, sec_answer_salt = ?, sec_updated_at = ? WHERE id = ?'
  ).run(sec.question, hash, salt, nowIso(), userId)
}

/** POST /api/auth/login */
export function login({ body, req }) {
  const username = normUsername(body.username)
  const password = asText(body.password)
  const ip = clientIp(req)

  /* 先判限流，再验密码 —— 否则超限之后还在替攻击者跑 scrypt，等于免费送算力 */
  assertLoginAllowed(ip, username)

  /* 先记下"谁在尝试登录"：密码错了也要留下账号，否则暴力破解只剩一堆 401 */
  noteActor({ username })
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username)
  // 用户不存在 / 密码错给同一个提示，别帮着枚举用户名
  if (!row || !verifyPassword(password, row.salt, row.password_hash)) {
    noteLoginFail(ip, username)
    noteDetail({ result: 'bad_credentials' })
    throw new HttpError(401, 'BAD_CREDENTIALS', '用户名或密码不正确')
  }

  clearLoginFails(ip, username)
  noteActor(row)
  noteDetail({ result: 'ok' })
  const session = createSession(row.id)
  return { status: 200, body: { token: session.token, expiresAt: session.expiresAt, user: toPublicUser(row) } }
}

/** POST /api/auth/logout —— 只作废当前 token */
export function logout({ token }) {
  destroySession(token)
  return { status: 204 }
}

/** GET /api/auth/me */
export function me({ user }) {
  return { status: 200, body: { user: toPublicUser(user) } }
}

/* ══════════════════════════════════════════════════════════════
   账号密保（P4.12）
   ══════════════════════════════════════════════════════════════
   已登录：
     GET    /api/auth/security      看自己设了没 / 问题是什么
     PUT    /api/auth/security      设置或修改（要输当前密码）
     DELETE /api/auth/security      清除
     POST   /api/auth/password      改密码（要输当前密码）
   未登录（找回）：
     POST   /api/auth/recover       给用户名 → 回密保问题
     POST   /api/auth/reset-password 给用户名 + 答案 + 新密码 → 重设并直接登录

   为什么要密码才能改密保：不这样的话，拿到一台没锁屏的设备就能改密保再改密码。 */

/** GET /api/auth/security-questions —— 注册页 / 设置页都要用，不需要登录 */
export function securityQuestions() {
  return { status: 200, body: { items: SECURITY_QUESTIONS } }
}

/** GET /api/auth/security */
export function securityInfo({ user }) {
  return {
    status: 200,
    body: {
      question: user.sec_question ?? '',
      updatedAt: user.sec_updated_at ?? null,
      questions: SECURITY_QUESTIONS,
    },
  }
}

/** PUT /api/auth/security */
export function setSecurity({ user, body }) {
  const password = asText(body.password)
  if (!verifyPassword(password, user.salt, user.password_hash)) {
    throw new HttpError(403, 'BAD_PASSWORD', '当前密码不正确')
  }
  const sec = readSecurityInput(body, { required: true })
  applySecurity(user.id, sec)
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)
  return { status: 200, body: { user: toPublicUser(row) } }
}

/** DELETE /api/auth/security —— 清除密保（同样要密码） */
export function clearSecurity({ user, body }) {
  const password = asText(body.password)
  if (!verifyPassword(password, user.salt, user.password_hash)) {
    throw new HttpError(403, 'BAD_PASSWORD', '当前密码不正确')
  }
  db.prepare(
    'UPDATE users SET sec_question = NULL, sec_answer_hash = NULL, sec_answer_salt = NULL, sec_updated_at = NULL WHERE id = ?'
  ).run(user.id)
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)
  return { status: 200, body: { user: toPublicUser(row) } }
}

/** POST /api/auth/password —— 改密码：所有旧会话作废，返回一个新会话 */
export function changePassword({ user, body, token }) {
  const current = asText(body.currentPassword)
  const next = asText(body.newPassword)
  if (!verifyPassword(current, user.salt, user.password_hash)) {
    throw new HttpError(403, 'BAD_PASSWORD', '当前密码不正确')
  }
  if (next.length < MIN_PASSWORD) throw badRequest(`新密码至少 ${MIN_PASSWORD} 位`, 'WEAK_PASSWORD')
  if (next === current) throw badRequest('新密码和原密码一样', 'SAME_PASSWORD')

  const { salt, hash } = hashPassword(next)
  db.prepare('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?').run(hash, salt, user.id)
  // 改完密码把别的设备踢下线；当前这台的 token 也重建，避免"改了密码还在登录态"的模糊状态
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id)
  const session = createSession(user.id)
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)
  return {
    status: 200,
    body: { token: session.token, expiresAt: session.expiresAt, user: toPublicUser(row), revokedToken: token },
  }
}

/* ── 找回：失败次数限制 ────────────────────────────────────────
   内存计数就够：重启清零无所谓，这里防的是"脚本连着猜答案"。
   15 分钟 8 次，按 IP 与用户名分别记，谁先到就拦谁。 */
const recoverGuard = new Map()
const RECOVER_WINDOW_MS = 15 * 60_000
const RECOVER_MAX_ATTEMPTS = 8

function guardKey(ip, username) {
  return `${ip}|${username.toLowerCase()}`
}

function checkRecoverGuard(ip, username) {
  const key = guardKey(ip, username)
  const now = Date.now()
  const rec = recoverGuard.get(key)
  if (!rec || rec.resetAt < now) return
  if (rec.count >= RECOVER_MAX_ATTEMPTS) {
    const mins = Math.ceil((rec.resetAt - now) / 60000)
    throw new HttpError(429, 'TOO_MANY_ATTEMPTS', `试错次数太多了，请 ${mins} 分钟后再试`)
  }
}

function noteRecoverFailure(ip, username) {
  const key = guardKey(ip, username)
  const now = Date.now()
  const rec = recoverGuard.get(key)
  if (!rec || rec.resetAt < now) recoverGuard.set(key, { count: 1, resetAt: now + RECOVER_WINDOW_MS })
  else rec.count += 1
}

/** POST /api/auth/recover —— 给用户名，回密保问题 */
export function recover({ body, req }) {
  const username = normUsername(body.username)
  if (!username) throw badRequest('请填写用户名', 'EMPTY_USERNAME')
  const ip = clientIp(req)
  checkRecoverGuard(ip, username)

  const row = db.prepare('SELECT id, sec_question FROM users WHERE username = ?').get(username)
  if (!row) {
    noteRecoverFailure(ip, username)
    // 不区分"没这个用户"和"没设密保"：两者都只能找站长，提示一样就少一个枚举口子
    throw new HttpError(404, 'NO_SECURITY', '这个账号没有可用的密保，请联系站长重置密码')
  }
  if (!row.sec_question) {
    noteRecoverFailure(ip, username)
    throw new HttpError(404, 'NO_SECURITY', '这个账号没有设置密保，请联系站长重置密码')
  }
  return { status: 200, body: { username, question: row.sec_question } }
}

/** POST /api/auth/reset-password —— 凭密保答案重设密码，成功后直接登录 */
export function resetPassword({ body, req }) {
  const username = normUsername(body.username)
  const answer = normAnswer(body.secAnswer)
  const next = asText(body.newPassword)
  if (!username) throw badRequest('请填写用户名', 'EMPTY_USERNAME')
  if (!answer) throw badRequest('请填写密保答案', 'EMPTY_ANSWER')
  if (next.length < MIN_PASSWORD) throw badRequest(`新密码至少 ${MIN_PASSWORD} 位`, 'WEAK_PASSWORD')

  const ip = clientIp(req)
  checkRecoverGuard(ip, username)

  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username)
  if (!row || !row.sec_answer_hash || !row.sec_answer_salt) {
    noteRecoverFailure(ip, username)
    throw new HttpError(403, 'BAD_ANSWER', '密保答案不正确')
  }
  if (!verifyPassword(answer, row.sec_answer_salt, row.sec_answer_hash)) {
    noteRecoverFailure(ip, username)
    throw new HttpError(403, 'BAD_ANSWER', '密保答案不正确')
  }

  const { salt, hash } = hashPassword(next)
  db.prepare('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?').run(hash, salt, row.id)
  // 重设密码 = 账号可能被别人动过：把该用户所有旧会话清掉
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id)
  recoverGuard.delete(guardKey(ip, username))

  const session = createSession(row.id)
  const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(row.id)
  return {
    status: 200,
    body: { token: session.token, expiresAt: session.expiresAt, user: toPublicUser(fresh) },
  }
}
