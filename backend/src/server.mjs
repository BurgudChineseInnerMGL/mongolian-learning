/**
 * HTTP(S) 服务入口：零依赖（node:http / node:https）。
 * 启动：cd backend && npm start   （或 node src/server.mjs）
 * 默认监听 127.0.0.1:8787 —— 和前端 vite.config.ts 里的 /api 代理目标一致。
 * TLS：backend/tls/ 下有 cert.pem + key.pem（start 脚本会自动生成自签名证书）时
 *      自动走 HTTPS，默认端口改为 8443；也可用 TLS_CERT / TLS_KEY 指定别的证书。
 *
 * 路由是手写的小表：method + 正则 + handler，需要登录的标 auth: true。
 */
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { X509Certificate } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bearerToken, HttpError, readJson, sendJson, sendNoContent, sendRaw } from './http.mjs'
import { DB_PATH, ensureAdminExists, OWNER_USERNAME, seedCopySlots, seedGrammar, seedI18n } from './db.mjs'
import { ocrSummary } from './routes/ocr.mjs'
import { attachLiveServer } from './live.mjs'
import { purgeExpiredSessions, purgeOldRegisterIps, userFromToken } from './auth.mjs'
import { routes } from './routes/index.mjs'
import { DIST_DIR, serveStatic } from './static.mjs'
import { actionOf, auditSummary, logRequest, runWithAuditContext } from './audit.mjs'
import { clientIp } from './http.mjs'

/* TLS：默认从仓库根的 `.local/tls/` 读证书（该目录已在 .gitignore 里，私钥永不入库）；
   start 脚本生成的自签名证书也写在这里。两个文件都在才启用 HTTPS，缺一个就回退 HTTP。 */
const here = dirname(fileURLToPath(import.meta.url))
const TLS_CERT = process.env.TLS_CERT ?? join(here, '../../.local/tls/cert.pem')
const TLS_KEY = process.env.TLS_KEY ?? join(here, '../../.local/tls/key.pem')
const TLS_ENABLED = existsSync(TLS_CERT) && existsSync(TLS_KEY)

/* 启动时就把证书解析一遍：文件损坏 / 格式不对（比如放成了 DER 或只有私钥）
   现在报错，比等到浏览器连不上再回头查要省事得多。顺便记下域名和到期时间。 */
let TLS_CERT_INFO = null
if (TLS_ENABLED) {
  try {
    const x = new X509Certificate(readFileSync(TLS_CERT))
    TLS_CERT_INFO = {
      subject: x.subject.replace(/\n/g, ' '),
      issuer: x.issuer.replace(/\n/g, ' '),
      validTo: new Date(x.validTo).toISOString().slice(0, 10),
      selfSigned: x.subject === x.issuer,
    }
  } catch (err) {
    console.error(`[X] 证书无法解析：${TLS_CERT}`)
    console.error(`    ${err.message}`)
    console.error('    确认放的是 PEM 格式的证书链（-----BEGIN CERTIFICATE----- 开头），不是 .pfx / .der。')
    process.exit(1)
  }
}

/* HTTPS 惯例端口用 8443（443 需要管理员权限，留给反代），HTTP 仍是 8787 */
const PORT = Number(process.env.PORT ?? (TLS_ENABLED ? 8443 : 8787))
const HOST = process.env.HOST ?? '127.0.0.1'

/**
 * 允许跨域：前端正常走 vite 代理是同源、用不到；
 * 但如果你把打包好的 dist 放到别的端口打开，没有这个就会被浏览器拦掉。
 * 我们用的是 Authorization 头（不是 Cookie），所以 Allow-Origin: * 是安全的。
 */
function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  }
}

/**
 * 安全响应头。默认值偏严，CSP 的白名单按这个站真实用到的东西列：
 *   · 视频嵌入 → frame-src 放开 B 站 / 优酷 / 腾讯 / Vimeo / YouTube
 *   · 头像和自定义背景是 data URL / blob → img-src 要含 data: blob:
 *   · 录音回放走 blob: → media-src 同理
 *   · Vue 的 :style 绑定和 --page-bg-image 是行内样式 → style-src 必须带 'unsafe-inline'
 *   · 实时评论走同源 WebSocket → connect-src 带 ws: wss:（iOS 的 WKWebView 不认 'self' 覆盖 ws）
 *
 * 没上 'unsafe-eval'：构建产物里没有 eval，加了只会白送攻击面。
 * HSTS 只在确实走 HTTPS 时才发 —— 在 localhost 的开发环境发它，浏览器会记住并强制跳转，
 * 之后用 http 调试就再也进不去。代理部署时靠 x-forwarded-proto 判断。
 */
function securityHeaders(req) {
  const h = {
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "media-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self' ws: wss:",
      "frame-src 'self' https://player.bilibili.com https://player.youku.com https://v.qq.com https://player.vimeo.com https://www.youtube.com https://www.youtube-nocookie.com",
      "worker-src 'self' blob:",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    /* 不能写 same-origin：OCR 面板要打开 ocr.onon.cn 的弹窗，
       靠 window.opener.postMessage 把令牌取回来；same-origin 会切断 opener，功能直接废。
       allow-popups 仍然把本站与外站 opener 隔开，只是放行"自己开出去的弹窗"。 */
    'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  }
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim()
  const isHttps = Boolean(req.socket?.encrypted) || proto === 'https'
  if (isHttps) h['Strict-Transport-Security'] = 'max-age=15552000; includeSubDomains'
  return h
}

const handler = async (req, res) => {
  const started = Date.now()

  /* 解析请求地址。这里**必须**兜住异常：
     裸 HTTP/1.0 请求、端口扫描器随手发的 `GET /.env`、代理转发时把 Host 头清空的请求，
     都会让 `new URL(req.url, 'http://')` 抛 ERR_INVALID_URL。
     以前这行在 try 外面，一个畸形请求就能把整个进程带下去 ——
     线上就这么被打崩过一次（server.log 里能看到 `input: '/', base: 'http://'`）。 */
  const hostHeader = String(req.headers.host ?? '').trim()
  let url
  try {
    url = new URL(req.url || '/', `http://${hostHeader || 'localhost'}`)
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Bad Request')
    return
  }

  /* 审计上下文：只记接口请求（静态资源不进库，否则一天几万条全是 js/css）。
     真正落库在 finally —— 那时候 status 才确定，失败请求也要留痕。 */
  const audit = {
    action: actionOf(req.method, url.pathname),
    method: req.method,
    path: url.pathname,
    query: url.search || '',
    ip: clientIp(req),
    port: req.socket?.localPort ?? null,
    host: req.headers.host ?? null,
    client: req.headers['user-agent'] ?? null,
    /* 静态资源默认不进库（一天几万条 js/css 会把日志淹掉）；
       真要连页面访问一起记，设 AUDIT_LOG_STATIC=1 */
    skip: !url.pathname.startsWith('/api/') && !/^(1|true|yes)$/i.test(String(process.env.AUDIT_LOG_STATIC ?? '')),
  }

  for (const [k, v] of Object.entries(corsHeaders())) res.setHeader(k, v)
  for (const [k, v] of Object.entries(securityHeaders(req))) res.setHeader(k, v)

  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    let matched = null
    for (const r of routes) {
      if (r.method !== req.method) continue
      const m = r.pattern.exec(url.pathname)
      if (m) {
        matched = { route: r, params: m.groups ?? {} }
        break
      }
    }
    if (!matched) {
      // 不是接口就走静态托管（打包好的前端）；都没有才是 404
      const stat = serveStatic(url.pathname)
      if (stat) {
        // 缓存策略由 static.mjs 决定（index.html 不缓存 / 带哈希的资源长缓存），
        // 必须显式传进去 —— sendRaw 自己的默认值会盖掉 setHeader 设过的同名头
        sendRaw(res, stat.status, stat.raw, stat.contentType, stat.headers)
        return
      }
      throw new HttpError(404, 'NOT_FOUND', `没有这个接口：${req.method} ${url.pathname}`)
    }
    const { route, params } = matched

    const token = bearerToken(req)
    /* auth: true      必须登录，没登录 401
       auth: 'optional' 有 token 就认出是谁（用于"已收藏/我的"这类标记），没登录也放行 —— 公共词本读接口用 */
    const userRow = route.auth ? userFromToken(token) : null
    if (route.auth === true && !userRow) {
      throw new HttpError(401, 'UNAUTHORIZED', '登录已过期，请重新登录')
    }
    audit.user = userRow

    const body = route.body ? await readJson(req, route.bodyLimit) : {}
    /* 路由内部要记 IP/端口/UA（投稿存档、审核记录）时不用层层传 req，
       从 audit.mjs 的 AsyncLocalStorage 里取即可 */
    const result =
      (await runWithAuditContext(audit, () =>
        route.handler({ req, url, body, token, user: userRow, params })
      )) ?? { status: 200 }

    if (result.status === 204) sendNoContent(res)
    else if (result.raw) sendRaw(res, result.status ?? 200, result.raw, result.contentType ?? 'application/octet-stream')
    else sendJson(res, result.status ?? 200, result.body)
  } catch (err) {
    const status = err instanceof HttpError ? err.status : Number(err?.status ?? 500)
    const code = err instanceof HttpError ? err.code : String(err?.code ?? 'INTERNAL')
    const message = status >= 500 ? '服务器内部错误' : (err?.message ?? '请求失败')
    if (status >= 500) console.error('[500]', err)
    audit.detail = { ...(audit.detail ?? {}), error: code }
    sendJson(res, status, { error: { code, message } })
  } finally {
    const ms = Date.now() - started
    console.log(`${req.method} ${url.pathname} → ${res.statusCode} (${ms}ms)`)
    /* 审计：失败不影响响应（logRequest 内部自己吞异常） */
    logRequest(audit, res.statusCode, ms)
  }
}

/* 有证书就走 HTTPS，没有就回退 HTTP —— 请求处理逻辑完全一样 */
const server = TLS_ENABLED
  ? createHttpsServer({ cert: readFileSync(TLS_CERT), key: readFileSync(TLS_KEY) }, handler)
  : createHttpServer(handler)

/* 直播弹幕 / 在线人数走同一台 HTTPS 服务器上的 WebSocket 升级，
   不需要再开一个端口（也就不用给计划任务和防火墙多配一条规则）。 */
attachLiveServer(server)

/* ── 兜底：别让单个请求带走整个进程 ──────────────────────────
   单进程部署，没有守护进程，一次未捕获异常就是全站停摆
   （计划任务虽然有"失败重启"，但重试次数用完就彻底不动了）。
   · unhandledRejection：路由里漏掉的 await 异常 —— 记日志，继续服务；
   · uncaughtException：进程状态已经不可信 —— 记日志后主动退出，
     让计划任务干净地重启一个（比带病继续跑安全）。 */
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason)
})
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException] 进程退出，等待计划任务重启：', err)
  setTimeout(() => process.exit(1), 100).unref()
})

const purged = purgeExpiredSessions()
// 注册 IP 只为「每周配额」留痕，超过保留期（默认 90 天）就清掉
const purgedIps = purgeOldRegisterIps()
// 站长（公开词本审核人）：**只认一个用户名**，由 OWNER_USERNAME 指定，仓库不写默认值；
// 其余 admin 一律降回普通用户 —— 见 db.mjs 的 ensureAdminExists()
const owner = ensureAdminExists()
// 内置语法库：只在第一次启动 / 库里被清空时灌入（站主改过的内容不会被重启覆盖）
const grammarSeeded = seedGrammar()
// 界面文案：只补缺 + 按种子版本刷新（站主在后台改过的行不动）
const i18nSeeded = seedI18n()
// 页面大字（首屏问候/祝福、进入按钮）：同样只补缺，投稿通过的不会被默认值盖回去
const copySeeded = seedCopySlots()

server.listen(PORT, HOST, () => {
  const scheme = TLS_ENABLED ? 'https' : 'http'
  console.log('──────────────────────────────────────────────')
  console.log('  背单词后端已启动（零依赖：node:http(s) + node:sqlite）')
  console.log(`  地址   ${scheme}://${HOST}:${PORT}${TLS_ENABLED ? '（TLS）' : ''}`)
  if (TLS_CERT_INFO) {
    console.log(
      `  证书   ${TLS_CERT_INFO.subject}（${TLS_CERT_INFO.selfSigned ? '自签名' : 'CA 签发'}，到期 ${TLS_CERT_INFO.validTo}）`
    )
  }
  console.log(`  数据库 ${DB_PATH}`)
  if (i18nSeeded.inserted > 0) console.log(`  界面文案 ${i18nSeeded.inserted} 条已入库`)
  console.log(`  清理过期会话 ${purged} 条`)
  if (purgedIps > 0) console.log(`  清理过期注册 IP ${purgedIps} 条`)
  console.log(
    `  站长          ${
      owner.owner
        ? `${owner.owner.username}（唯一）`
        : OWNER_USERNAME
          ? `${OWNER_USERNAME} 尚未注册，暂无人能进后台`
          : '未配置（设置 OWNER_USERNAME 后重启，用该账号注册即可成为站长）'
    }`
  )
  console.log(`  语法库        ${grammarSeeded > 0 ? `新灌入 ${grammarSeeded} 条内置条目` : '已就绪'}`)
  /* 图片识字：模型随仓库走，部署后这一行能直接看出识别功能是否可用 */
  const ocr = ocrSummary()
  console.log(`  图片识字      ${ocr.langs.length ? ocr.langs.join(' / ') : `缺少语言模型（${ocr.dir}）`}`)
  /* 审计：启动就报一次总量与留存策略，部署后一眼能确认这套东西在跑 */
  const auditInfo = auditSummary()
  console.log(
    `  审计日志      ${auditInfo.total} 条 / 投稿存档 ${auditInfo.submissions} 份（留存不少于 ${auditInfo.retentionMonths} 个月，只追加）`
  )
  console.log('  健康检查 GET /api/health')
  console.log('──────────────────────────────────────────────')
})

/* ── 80 端口只做跳转 ──────────────────────────────────────────
   有人在浏览器里直接敲 example.com（不写 https://），浏览器会先走 http。
   没有这一层，页面直接"无法访问"，用户以为站点挂了。
   只在已经启用 TLS 时开；端口被占或没权限（非管理员/非 root）就打印一行提示，
   主服务不受影响。要关掉设 HTTP_REDIRECT_PORT=0。 */
const REDIRECT_PORT = Number(process.env.HTTP_REDIRECT_PORT ?? (TLS_ENABLED ? 80 : 0))
if (TLS_ENABLED && REDIRECT_PORT > 0 && REDIRECT_PORT !== PORT) {
  const portSuffix = PORT === 443 ? '' : `:${PORT}`
  const redirector = createHttpServer((req, res) => {
    /* Host 里可能带端口，去掉后重新拼 —— 否则会跳成 https://域名:80。
       没有 Host（畸形请求）时退回 localhost：HOST 是监听地址（0.0.0.0），拿它拼 URL 没意义。 */
    const host = String(req.headers.host ?? '').trim().replace(/:\d+$/, '')
    res.writeHead(301, {
      Location: `https://${host || 'localhost'}${portSuffix}${req.url || '/'}`,
      'Content-Length': 0,
    })
    res.end()
  })
  redirector.on('error', (err) => {
    console.log(`  [!] ${REDIRECT_PORT} 端口跳转没起来（${err.code}）—— 不影响 https 访问，只是手输 http:// 打不开`)
  })
  redirector.listen(REDIRECT_PORT, HOST, () => {
    console.log(`  HTTP ${HOST}:${REDIRECT_PORT} → https://…${portSuffix}（301 跳转）`)
  })
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log(`\n收到 ${sig}，正在关闭…`)
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 1500).unref()
  })
}
